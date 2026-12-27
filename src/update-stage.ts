// The safe half of a hub update (updates.ts). The new version is built in a folder of its own and
// started once on a copy of the hub's data before the running hub is touched. When the hub is then
// switched to it, the start of the new version first copies both databases as the hub left them
// when it stopped. If the switch fails, the previous version comes back on the data as it is. The
// databases are put back from that copy (both or neither) only when the previous version says it
// cannot run on data in the shape the new one left, and the new one never opened its port
// (switch-fence.ts): until then only its start steps wrote, and the copy is what they undo.

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dropPasses, hubAnswers, PARTIAL, snapshot, wholeDatabase } from './backup.ts'
import { folderOwner, stillRuns, thisProcess } from './folder-owner.ts'
import { holdRestorer, outsideWriters, portOpened, readWord, recordSeen, seenSwitch, writeDurably } from './switch-fence.ts'
import { hubPaths, type HubPaths } from './config.ts'
import { removeWhole } from './whole-file.ts'

const DATABASES = ['hub.db', 'twin.db']

// The shape of the data this version writes, kept in hub.db (SQLite's user_version). Raised by a
// change after which an earlier version cannot run on the data. A version refuses to start on a
// shape newer than its own, and says so in refused-start.json: the one sign the updater takes
// that the databases must be put back for the previous version to run.
export const DATA_SHAPE = 1

// Where a new version is built and tried: inside the hub's own folder (never in a backup).
export const stageRoot = (paths: HubPaths) => path.join(paths.root, 'updates')

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })

/** On Windows, in the trial start below: what brings the hub back should the updater end with it (platform.ts taskAgain). */
export async function leaveHelper(paths: HubPaths): Promise<void> {
  const updates = path.dirname(path.resolve(paths.root))
  if (process.platform !== 'win32' || !path.basename(paths.root).startsWith('rehearse-') || path.basename(updates) !== 'updates') return
  const real = hubPaths(path.dirname(updates))
  const { serviceName } = await import('./setup.ts')
  const { taskAgain } = await import('./platform.ts')
  const file = path.join(updates, 'start-again.vbs')
  fs.writeFileSync(file, taskAgain(serviceName(real), process.ppid, path.join(real.root, 'update.json')))
  // In the folder it starts in, nothing can be removed until it ends.
  spawn('wscript.exe', [file], { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref()
}

// Starts the built version in `tree` on a copy of the databases in `data` (a backup folder), on
// another loopback port, and waits until it answers. It reaches nothing outside: no private
// listener, no public address, no pushes, no schedules, no Kimaki folders. Throws with the end of
// its log when it does not start within `seconds` (and the time its copy may take, below).
// The trial start is asked what the real one will be asked: to copy the databases before it opens
// them. A version that starts without having made that copy, whole, is not switched to: the
// switch would have nothing to go back to.
export async function rehearse(paths: HubPaths, tree: string, data: string, seconds = 60, more: Record<string, string> = {}): Promise<void> {
  fs.mkdirSync(stageRoot(paths), { recursive: true, mode: 0o700 })
  const dir = fs.mkdtempSync(path.join(stageRoot(paths), 'rehearse-'))
  fs.chmodSync(dir, 0o700)
  let child: ReturnType<typeof spawn> | null = null
  try {
    for (const file of [...DATABASES, 'admin-token', 'signing-key']) fs.copyFileSync(path.join(data, file), path.join(dir, file))
    const port = await freePort()
    const config = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8')) as Record<string, unknown>
    delete config['privateListener']
    config['publicUrl'] = null
    config['port'] = port
    config['updates'] = 'off'
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config), { mode: 0o600 })
    const { openSqlite } = await import('./sqlite.ts')
    const db = openSqlite(`file:${path.join(dir, 'hub.db')}`)
    try {
      for (const table of ['push_subscriptions', 'owed_alerts', 'schedules']) {
        const exists = await db.execute(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='${table}'`)
        if (exists.rows.length) await db.execute(`DELETE FROM ${table}`)
      }
    } finally {
      db.close()
    }
    const trial = hubPaths(dir)
    const copy = path.join(dir, 'backups', 'pre-switch-trial')
    copyOnStart(trial, copy, 'rehearsal')
    const log = fs.openSync(path.join(dir, 'log'), 'w')
    child = spawn(process.execPath, [path.join(tree, 'dist/hub.mjs'), 'start'], {
      cwd: tree,
      stdio: ['ignore', log, log],
      windowsHide: true,
      env: { ...process.env, VOCORUM_DIR: dir, VOCORUM_KIMAKI_DIRS: path.join(dir, 'none'), VOCORUM_SYSTEMCTL: process.platform === 'win32' ? 'false' : '/bin/false', VOCORUM_UI_BUNDLES: '', VOCORUM_REHEARSAL: '1', ...more },
    })
    fs.closeSync(log)
    let exited = false
    child.once('exit', () => (exited = true))
    const token = fs.readFileSync(path.join(dir, 'admin-token'), 'utf8').trim()
    const limit = seconds + startAllowance(trial) - 30
    const until = performance.now() + limit * 1000
    let answers = false
    while (performance.now() < until && !exited && !answers) {
      await new Promise((r) => setTimeout(r, 500))
      answers = await fetch(`http://127.0.0.1:${port}/admin/stats`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) }).then(
        (r) => r.ok,
        () => false,
      )
    }
    const tail = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').slice(-5).join('\n')
    if (!answers) throw new Error(`The new version did not start on a copy of the hub's data${exited ? '' : ` within ${limit} s`}.${tail ? `\n${tail}` : ''}`)
    if (!pairOf(trial, copy)) throw new Error(`The new version started on a copy of the hub's data without first copying the databases, as an update asks it to. The hub is not switched to it.${tail ? `\n${tail}` : ''}`)
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise((r) => {
        const t = setTimeout(() => (child!.kill('SIGKILL'), r(null)), 6000)
        child!.once('exit', () => (clearTimeout(t), r(null)))
      })
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// --- what an update leaves for the next start
//
// The updater cannot copy or replace the databases under a running hub, so it leaves word in the
// hub's folder, and the next start (cli.ts `start`, before anything opens them) does it:
//   copy-on-start.json     a new version is about to start: first copy both databases, so there
//                          is a copy of the hub as it stopped, with all it ever took in;
//   restore-on-start.json  the previous version, put back, refused the data in the shape the new
//                          one left, which never opened its port: put both databases back from
//                          that copy. Only for the updater that asked, while that very process
//                          waits, for its switch, and on the databases as it saw them.

const SIDES = ['', '-wal', '-shm', '-journal']
const PAIR = 'pair.json'
type Copy = { to: string; by: number; started?: string | null; switch?: string; at: number }
type Restore = { from: string; at: number; by?: number; started?: string | null; switch?: string; live?: Record<string, string | null>; swap?: string }
type Refusal = { shape: number; knows: number; at: number }
const copyMarker = (paths: HubPaths) => path.join(paths.root, 'copy-on-start.json')
const restoreMarker = (paths: HubPaths) => path.join(paths.root, 'restore-on-start.json')
// The request once the start that puts the databases back took it: the updater can no longer
// withdraw it, and it names the swap while one is under way.
const claimedMarker = (paths: HubPaths) => path.join(paths.root, 'restore-claimed.json')
const refusalFile = (paths: HubPaths) => path.join(paths.root, 'refused-start.json')
// Only a folder in this hub's backups is copied to or put back from.
const ours = (paths: HubPaths, dir: unknown): dir is string => typeof dir === 'string' && path.resolve(dir).startsWith(path.resolve(paths.root, 'backups') + path.sep)

// Whole or not at all, and on the disk before it has its name: a start acts on what it says.
const leave = writeDurably
const left = readWord

function sha256(file: string) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const chunk = Buffer.alloc(1024 * 1024)
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) hash.update(chunk.subarray(0, read))
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

// The checksums of a copy of the two databases, when the folder is one of this hub's and holds
// both whole; null otherwise. They bind the two together: a restore takes this pair or nothing.
export function pairOf(paths: HubPaths, dir: unknown): Record<string, string> | null {
  if (!ours(paths, dir)) return null
  const pair = left<Record<string, unknown>>(path.join(dir, PAIR))
  if (!pair || pair === 'unreadable') return null
  return DATABASES.every((name) => typeof pair[name] === 'string' && wholeDatabase(path.join(dir, name))) ? (pair as Record<string, string>) : null
}

// Both databases as SQLite copies them, into `dir`, which has its name only once it holds both
// and their checksums. For a hub that is stopped: the copy then has all the hub ever took in.
export async function copyPair(paths: HubPaths, dir: string): Promise<void> {
  const { openSqlite } = await import('./sqlite.ts')
  const work = `${dir}${PARTIAL}`
  for (const stale of [work, dir]) fs.rmSync(stale, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true, mode: 0o700 })
  try {
    const pair: Record<string, string> = {}
    for (const name of DATABASES) {
      const from = path.join(paths.root, name)
      // Opening a database that is not there makes an empty one, and that would be the copy.
      if (!fs.statSync(from, { throwIfNoEntry: false })?.size) throw new Error(`${from} is missing or empty`)
      await snapshot(openSqlite, from, path.join(work, name))
      fs.chmodSync(path.join(work, name), 0o600)
      if (!wholeDatabase(path.join(work, name))) throw new Error(`the copy of ${name} is not whole`)
      pair[name] = sha256(path.join(work, name))
    }
    leave(path.join(work, PAIR), pair)
    fs.renameSync(work, dir)
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true })
    throw error
  }
}

// The copy of the newest switch stays until the next one: earlier ones go, and what a copy that
// was cut off left. Called with a copy that is whole.
export function dropEarlierCopies(paths: HubPaths, newest: string) {
  const dir = path.join(paths.root, 'backups')
  for (const name of fs.readdirSync(dir)) if (name.startsWith('pre-switch-') && name !== path.basename(newest)) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
}

// How many seconds a start may take when it first copies the databases (one pass over both) or
// puts them back (three: the copy, its checksum, SQLite's check). Counted slowly, 10 MB a second,
// on top of the 30 s of a plain start, so that a large hub on a slow disk is not taken for one
// that failed to start.
export function startAllowance(paths: HubPaths, passes = 1) {
  const bytes = DATABASES.reduce((sum, name) => sum + (fs.statSync(path.join(paths.root, name), { throwIfNoEntry: false })?.size ?? 0), 0)
  return 30 + Math.ceil((passes * bytes) / (10 * 1024 * 1024))
}

// The updater, right before it restarts the hub on a new version for switch `id`: the start
// records the switch, then copies the databases to `to` before it opens them.
export function copyOnStart(paths: HubPaths, to: string, id: string) {
  const me = thisProcess()
  leave(copyMarker(paths), { to, by: me.pid, started: me.started, switch: id, at: Date.now() } satisfies Copy)
}

export function copyNotWanted(paths: HubPaths) {
  fs.rmSync(copyMarker(paths), { force: true })
}

// The databases as they are on the disk, with their logs: a restore is for these and no other.
function fingerprint(paths: HubPaths): Record<string, string | null> {
  const files = DATABASES.flatMap((name) => ['', '-wal', '-journal'].map((side) => `${name}${side}`))
  return Object.fromEntries(files.map((file) => [file, fs.existsSync(path.join(paths.root, file)) ? sha256(path.join(paths.root, file)) : null]))
}

// Why the databases of switch `id` may hold something the copy does not, or null when they cannot:
// the new version recorded this switch before it touched anything, and no hub opened its port since.
function mayHaveTakenIn(paths: HubPaths, id: string): string | null {
  if (seenSwitch(paths) !== id) return 'the new version did not record this switch before it started, so whether it opened its port cannot be known'
  if (portOpened(paths)) return 'the new version opened its port, and may have taken messages in'
  return null
}

// The updater, when the previous version refused the data in the shape the new one left: the next
// start puts the databases back from `from`, a copy made by copyPair, if the hub still has them as
// they are now. Throws, asking nothing, when the new version may have taken anything in
// (mayHaveTakenIn), or when anything has the folder or answers on its port.
// What it asks is for this updater process and switch alone: a start after the updater is gone,
// for another switch, or after the databases changed, does not put anything back (beforeStart),
// and the updater takes it back when its restart is over (restoreNotWanted).
export async function restoreOnStart(paths: HubPaths, from: string, id: string) {
  const owner = folderOwner(paths)
  if (owner) throw new Error(`a process has the hub's folder (pid ${owner.pid}), and may be writing`)
  if (await hubAnswers(paths)) throw new Error('a hub answers on its port, and may be taking messages in')
  const why = mayHaveTakenIn(paths, id)
  if (why) throw new Error(why)
  if (fs.existsSync(claimedMarker(paths))) throw new Error('a restore was taken up and not finished; the next start undoes it first')
  if (!pairOf(paths, from)) throw new Error(`${from} is not a whole copy of this hub's two databases`)
  const me = thisProcess()
  copyNotWanted(paths)
  leave(restoreMarker(paths), { from, at: Date.now(), by: me.pid, started: me.started, switch: id, live: fingerprint(paths) } satisfies Restore)
}

// The updater, once the restart that was to put the databases back is over, whether or not it
// did: a request no start has taken up is withdrawn.
export function restoreNotWanted(paths: HubPaths) {
  if (left<Restore>(restoreMarker(paths)) !== 'unreadable') fs.rmSync(restoreMarker(paths), { force: true })
}

// What the last start that refused the data said: the shape it found and the one it knows.
export function startRefused(paths: HubPaths): Refusal | null {
  const word = left<Refusal>(refusalFile(paths))
  return word && word !== 'unreadable' && typeof word.shape === 'number' && typeof word.knows === 'number' && word.shape > word.knows ? word : null
}

export function forgetRefusal(paths: HubPaths) {
  fs.rmSync(refusalFile(paths), { force: true })
}

// The last thing a start does before the hub opens the databases: it refuses a shape newer than
// its own, and leaves the reason for the updater; it raises an older one to its own.
function checkShape(paths: HubPaths) {
  const file = path.join(paths.root, 'hub.db')
  if (!fs.statSync(file, { throwIfNoEntry: false })?.size) return
  const read = new DatabaseSync(file, { readOnly: true })
  let shape: number
  try {
    shape = Number((read.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  } finally {
    read.close()
  }
  if (shape > DATA_SHAPE) {
    leave(refusalFile(paths), { shape, knows: DATA_SHAPE, at: Date.now() } satisfies Refusal)
    throw new Error(`hub.db was written by a newer version of the hub (data shape ${shape}; this version knows up to ${DATA_SHAPE}). It does not start on it. Start the version that wrote it, or put back a backup made before that version ran.`)
  }
  if (fs.existsSync(refusalFile(paths))) forgetRefusal(paths)
  if (shape < DATA_SHAPE) {
    const db = new DatabaseSync(file)
    try {
      db.exec(`PRAGMA busy_timeout = 20000; PRAGMA user_version = ${DATA_SHAPE}`)
    } finally {
      db.close()
    }
  }
}

// Called by `start` before it opens the databases. Returns what it did, in lines for the log.
// Throws when the hub must not start: a copy that was asked for could not be made (the version
// that starts has then not touched the data, and the updater goes back), the databases are not
// a pair that belongs together, or they are in a shape newer than this version's (checkShape).
export async function beforeStart(paths: HubPaths): Promise<string[]> {
  const done = await leftForStart(paths)
  checkShape(paths)
  return done
}

async function leftForStart(paths: HubPaths): Promise<string[]> {
  const copy = left<Copy>(copyMarker(paths))
  const restore = left<Restore>(restoreMarker(paths))
  const claimed = left<Restore>(claimedMarker(paths))
  if (!copy && !restore && !claimed) return []
  // What is half done cannot be known without it, and the hub must not start on half of a pair.
  for (const [file, word] of [[restoreMarker(paths), restore], [claimedMarker(paths), claimed]] as const) if (word === 'unreadable') throw new Error(`${file} cannot be read. An update was putting the databases back. Look at hub.db and twin.db and at the *.restoring and *.failed-<time> files beside them before you remove it.`)
  // Nothing is copied as "the hub when it stopped", or replaced, beside a hub that still writes:
  // one that has the folder (the start that calls this has it itself), or answers on its port.
  const owner = folderOwner(paths)
  if ((owner && !owner.self) || (await hubAnswers(paths))) throw new Error(`A hub already runs from ${paths.root}: its databases are neither copied nor put back beside it.`)
  const done: string[] = []
  if (claimed) done.push(undoClaimed(paths, claimed as Restore))
  if (restore) done.push(putBack(paths, restore as Restore))
  if (copy) {
    // A copy is for the updater that asked: it goes back to it if this version fails. When that
    // updater is gone nobody would, and a start must not wait on a copy nobody uses.
    if (copy !== 'unreadable' && !restore && ours(paths, copy.to) && stillRuns({ pid: copy.by, started: copy.started ?? null })) {
      // First, before anything is written: this start knows the switch, and says when it opens
      // its port. Then no vocorum command may have the databases open to write.
      if (typeof copy.switch === 'string') {
        recordSeen(paths, copy.switch, { pid: copy.by, started: copy.started ?? null })
        const writers = outsideWriters(paths)
        if (writers.length) throw new Error(`A vocorum command (pid ${writers.join(', ')}) has the hub's databases open: this version does not start beside it. The update goes back.`)
      }
      await copyPair(paths, copy.to)
      done.push(`databases copied to ${copy.to} before this version opens them`)
    }
    copyNotWanted(paths)
  }
  return done
}

// A name for what a swap moves aside that nothing has: each going back keeps its own, for a
// person to carry over what the failed version took in.
function freeStamp(root: string) {
  const now = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 18)
  for (let n = 0; ; n++) {
    const stamp = n ? `${now}-${n}` : now
    if (!DATABASES.some((name) => SIDES.some((side) => fs.existsSync(path.join(root, `${name}${side}.failed-${stamp}`))))) return stamp
  }
}

// The times at which databases were moved aside for a copy to take their place, oldest first.
export function setAside(paths: HubPaths): string[] {
  return fs.readdirSync(paths.root).flatMap((name) => /^hub\.db\.failed-(\d{8}T\d{9}(?:-\d+)?)$/.exec(name)?.[1] ?? []).sort()
}

function passesCheck(file: string) {
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return (db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined)?.['quick_check'] === 'ok'
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

// Puts both databases back from a copy: all of it or none. Only while the updater that asked
// waits for this start, and only onto the databases as they were when it asked. The copies are
// made beside the databases and checked first (the two the copy was made with, and sound). Then
// this start keeps every vocorum command from writing (holdRestorer), reads the databases a last
// time, and only then takes the request (a rename: once the updater withdrew it, it cannot be
// taken). Only then are the databases the hub had moved aside, with their side files, as
// <name>.failed-<time>, and the copies put in their place. If a step fails, what the hub had is
// put back and this throws. From the first move on the taken request names the swap: a start that
// finds it undoes that swap (undoClaimed), so a crash at any point leaves nothing mixed.
function putBack(paths: HubPaths, asked: Restore): string {
  const live = (name: string, side = '') => path.join(paths.root, `${name}${side}`)
  const coming = (name: string) => `${live(name)}.restoring`
  const clear = () => {
    for (const name of DATABASES) fs.rmSync(coming(name), { force: true })
  }
  let taken = false
  // This attempt is over and the databases are as the hub had them: the request ends with it, so
  // that the starts that follow do not copy and check gigabytes again each time.
  const refuse = (why: string): never => {
    clear()
    fs.rmSync(taken ? claimedMarker(paths) : restoreMarker(paths), { force: true })
    throw new Error(`The databases were not put back from ${String(asked.from)}: ${why}. They are as the hub had them.`)
  }
  // Asked by an updater process that has finished or died, for another switch, or of an earlier
  // kind: a start after it must not put back a copy older than what the hub has taken in since.
  const over = () => {
    if (typeof asked.switch !== 'string' || !asked.live || typeof asked.started !== 'string' || !stillRuns({ pid: asked.by, started: asked.started })) return 'the update that asked for it is over'
    if (seenSwitch(paths) !== asked.switch) return 'it was asked for another switch than the one recorded'
    return null
  }
  const drop = (why: string) => {
    clear()
    fs.rmSync(restoreMarker(paths), { force: true })
    return `databases not put back from ${String(asked.from)}: ${why}`
  }
  const same = (word: Restore | null | 'unreadable') => !!word && word !== 'unreadable' && word.from === asked.from && word.switch === asked.switch && word.by === asked.by && word.started === asked.started
  // Any doubt, and nothing is put back.
  const doubt = () => {
    if (!folderOwner(paths)?.self) return 'this start does not have the hub\'s folder'
    if (!same(left<Restore>(taken ? claimedMarker(paths) : restoreMarker(paths)))) return 'the update withdrew the request'
    return mayHaveTakenIn(paths, asked.switch!)
  }
  clear()
  const stale = over()
  if (stale) return drop(stale)
  const early = doubt()
  if (early) return refuse(early)
  const pair = pairOf(paths, asked.from)
  if (!pair) return refuse('it is not a whole copy of this hub\'s two databases')
  try {
    for (const name of DATABASES) {
      fs.copyFileSync(path.join(asked.from, name), coming(name))
      fs.chmodSync(coming(name), 0o600)
      const fd = fs.openSync(coming(name), 'r+')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (sha256(coming(name)) !== pair[name]) throw new Error(`${name} is not the one the copy was made with`)
      if (!passesCheck(coming(name))) throw new Error(`${name} does not pass SQLite's check`)
    }
  } catch (error) {
    return refuse((error as Error).message)
  }
  // From here no vocorum command writes the databases (one that has them open stops this), the
  // hub cannot (this start has the folder), and the updater can only withdraw the request until
  // it is taken. The last read of the databases comes first, the decision after it.
  let release: () => void
  try {
    release = holdRestorer(paths)
  } catch (error) {
    return refuse(`this start could not keep other commands from writing (${(error as Error).message})`)
  }
  try {
    const writers = outsideWriters(paths)
    if (writers.length) return refuse(`a vocorum command (pid ${writers.join(', ')}) has the databases open`)
    const now = fingerprint(paths)
    if (Object.keys(now).some((file) => now[file] !== asked.live![file])) return refuse('the databases changed after the update asked for this')
    try {
      fs.renameSync(restoreMarker(paths), claimedMarker(paths))
    } catch (error) {
      return refuse(`the request could not be taken (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}): the update withdrew it`)
    }
    taken = true
    const late = over() ?? doubt()
    if (late) return refuse(late)
    const stamp = freeStamp(paths.root)
    leave(claimedMarker(paths), { ...asked, swap: stamp } satisfies Restore)
    try {
      for (const name of DATABASES) {
        // Its side files too: a log left beside a new database would be played into it.
        for (const side of SIDES) if (fs.existsSync(live(name, side))) fs.renameSync(live(name, side), aside(paths, name, side, stamp))
        fs.renameSync(coming(name), live(name))
      }
    } catch (error) {
      // If this fails too, the taken request still names the swap, and the next start undoes it.
      undo(paths, stamp)
      return refuse(`${(error as Error).message}. The hub does not start on one of each`)
    }
    // Before the request goes, not after: a start that dies in between undoes the swap, and no pass lives on beside older databases.
    dropPasses(paths.root)
    // What the Discord import read into the newer ones is read again.
    fs.rmSync(path.join(paths.root, 'import', 'read-to.json'), { force: true })
    fs.rmSync(claimedMarker(paths), { force: true })
    return `databases put back from ${asked.from} (an update was rolled back); what the hub had is kept beside them as *.failed-${stamp}`
  } finally {
    release()
  }
}

const aside = (paths: HubPaths, name: string, side: string, stamp: string) => path.join(paths.root, `${name}${side}.failed-${stamp}`)

// Whatever a swap moved aside takes its place again, over the copy that had taken it.
function undo(paths: HubPaths, stamp: string) {
  for (const name of DATABASES) for (const side of SIDES) if (fs.existsSync(aside(paths, name, side, stamp))) fs.renameSync(aside(paths, name, side, stamp), path.join(paths.root, `${name}${side}`))
}

// A request a start took up and did not finish (it died): what its swap moved aside comes back,
// and nothing is put back. The databases are then as the hub had them before that start.
function undoClaimed(paths: HubPaths, claimed: Restore): string {
  if (typeof claimed.swap === 'string') undo(paths, claimed.swap)
  for (const name of DATABASES) fs.rmSync(path.join(paths.root, `${name}.restoring`), { force: true })
  removeWhole(claimedMarker(paths))
  return `databases not put back from ${String(claimed.from)}: a start that was putting them back stopped half-way, and what it had moved is back in place`
}
