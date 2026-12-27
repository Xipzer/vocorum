// Safe updates (src/update-stage.ts): a new version is tried on a copy of the data before the hub
// is touched; the databases are copied as the hub stops for the switch; and when they have to be
// put back, it is both or neither, from that copy, with what the hub had kept beside them.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { backup } from '../src/backup.ts'
import { hubPaths, initHub } from '../src/config.ts'
import { claimFolder, releaseFolder, thisProcess } from '../src/folder-owner.ts'
import { Hub } from '../src/hub.ts'
import { outsideStore } from '../src/store.ts'
import { endSwitch, outsideWriters, portOpening, recordSeen } from '../src/switch-fence.ts'
import { DatabaseSync } from 'node:sqlite'
import { beforeStart, copyOnStart, copyPair, DATA_SHAPE, pairOf, rehearse, restoreNotWanted, restoreOnStart, setAside, stageRoot, startRefused } from '../src/update-stage.ts'
import { startTestHub, waitFor } from './helpers.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-stage-'))
afterAll(() => fs.rmSync(work, { recursive: true, force: true }))
afterEach(() => vi.restoreAllMocks())
const built = fs.existsSync(path.resolve(import.meta.dirname, '../dist/hub.mjs'))

const DATABASES = ['hub.db', 'twin.db']
const mark = (file: string, value: string) => {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE IF NOT EXISTS probe(v TEXT); DELETE FROM probe; INSERT INTO probe VALUES ('${value}')`)
  db.close()
}
// What a version that fails leaves without taking anything in: its migration (here a new, empty
// table, named for the test). The databases are put back only over such a difference.
const migrate = (file: string, by: string) => {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE "left: ${by}" (v TEXT)`)
  db.close()
}
const read = (file: string) => {
  if (!fs.existsSync(file)) return 'missing'
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const migrated = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'left: %' ORDER BY rowid DESC").get() as { name: string } | undefined
    return migrated ? migrated.name.slice('left: '.length) : (db.prepare('SELECT v FROM probe').get() as { v: string }).v
  } finally {
    db.close()
  }
}
// What each of the two databases holds.
const pair = (root: string, suffix = '') => DATABASES.map((db) => read(path.join(root, `${db}${suffix}`)))
const both = (value: string) => [value, value]
// What an update leaves in the hub's folder while it puts the databases back.
const leftovers = (root: string) => fs.readdirSync(root).filter((name) => /\.restoring$|-on-start\.json|restore-claimed|restoring\.pid/.test(name))
// A switch the new version's start recorded (it does so before it touches anything), for this
// process as the updater that waits on it.
const switching = (paths: { root: string }, id = 'switch-1') => (recordSeen(paths, id, thisProcess()), id)
// A start of the hub, which has the folder while it runs (cli.ts start).
async function startOnce(paths: ReturnType<typeof hubPaths>) {
  claimFolder(paths)
  try {
    return await beforeStart(paths)
  } finally {
    releaseFolder(paths)
  }
}

// A hub that has stopped, as an update finds it at the next start. Its config names the port it
// really had: the default one may belong to a hub that runs on this machine.
async function stoppedHub(holds: string) {
  const t = await startTestHub()
  initHub(t.paths, { port: t.hub.port })
  await t.hub.stop()
  for (const db of DATABASES) mark(path.join(t.paths.root, db), holds)
  return t
}

test('the databases come back at the next start from the copy made when the hub stopped, and each time what the hub had is kept under a name of its own', async () => {
  const t = await stoppedHub('when the hub stopped for the switch')
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    await copyPair(t.paths, copy)
    // Nothing was asked: a start changes nothing.
    expect(await startOnce(t.paths)).toEqual([])
    const failures = ['taken in by the first version that failed', 'taken in by the second version that failed']
    for (const taken of failures) {
      for (const db of DATABASES) migrate(path.join(t.paths.root, db), taken)
      await restoreOnStart(t.paths, copy, switching(t.paths))
      fs.writeFileSync(path.join(t.paths.root, 'passes.db'), 'x')
      const readTo = path.join(t.paths.root, 'import', 'read-to.json')
      fs.mkdirSync(path.dirname(readTo), { recursive: true })
      fs.writeFileSync(readTo, '{}')
      expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/^databases put back from .*pre-switch-1 .*kept beside them as \*\.failed-/)])
      expect(fs.existsSync(readTo), 'Discord is read whole into the older databases').toBe(false)
      expect(fs.existsSync(path.join(t.paths.root, 'passes.db'))).toBe(false)
      expect(pair(t.paths.root)).toEqual(both('when the hub stopped for the switch'))
      // Once only.
      expect(await startOnce(t.paths)).toEqual([])
    }
    // A second failed update did not replace what was kept from the first.
    const aside = setAside(t.paths)
    expect(aside).toHaveLength(2)
    expect(aside.map((time) => pair(t.paths.root, `.failed-${time}`))).toEqual(failures.map(both))
    expect(leftovers(t.paths.root)).toEqual([])
  } finally {
    await t.cleanup()
  }
})

test('putting the databases back is all or nothing: a failure after the first one was replaced never leaves a started hub on a mixed pair', async () => {
  const t = await stoppedHub('before')
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    await copyPair(t.paths, copy)
    for (const db of DATABASES) migrate(path.join(t.paths.root, db), 'migrated')
    await restoreOnStart(t.paths, copy, switching(t.paths))
    const passes = path.join(t.paths.root, 'passes.db')
    fs.writeFileSync(passes, 'x')
    // The first database is replaced; the second cannot be (the disk gives an error).
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith('twin.db.restoring')) throw new Error('EIO: i/o error, rename')
      return rename(from, to)
    })
    // A throw is a start that does not happen.
    await expect(startOnce(t.paths)).rejects.toThrow(/were not put back.*EIO.*does not start on one of each.*as the hub had them/)
    vi.restoreAllMocks()
    expect(pair(t.paths.root)).toEqual(both('migrated'))
    expect(setAside(t.paths)).toEqual([])
    // Nothing was put back, so the passes of these databases are still theirs.
    expect(fs.existsSync(passes)).toBe(true)
    // The service starts the hub again: on the pair it had, never on half of each.
    expect(await startOnce(t.paths)).toEqual([])
    expect(pair(t.paths.root)).toEqual(both('migrated'))
    expect(leftovers(t.paths.root)).toEqual([])

    // A copy that is not the pair it was made as is not put back either: one of its databases
    // replaced by another, sound one.
    fs.copyFileSync(path.join(t.paths.root, 'twin.db'), path.join(copy, 'twin.db'))
    await restoreOnStart(t.paths, copy, switching(t.paths))
    await expect(startOnce(t.paths)).rejects.toThrow(/were not put back.*twin\.db is not the one the copy was made with/)
    expect(pair(t.paths.root)).toEqual(both('migrated'))
    expect(leftovers(t.paths.root)).toEqual([])
  } finally {
    await t.cleanup()
  }
})

test('a hub that dies at any point while the databases are put back leaves, after the next start, one pair or the other, never mixed, nothing lost', async () => {
  const t = await stoppedHub('when the hub stopped for the switch')
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    await copyPair(t.paths, copy)
    const real = { renameSync: fs.renameSync, rmSync: fs.rmSync, copyFileSync: fs.copyFileSync, openSync: fs.openSync }
    let finished = false
    let tries = 0
    const outcomes = new Set<string>()
    // The hub dies at its nth change to the disk: that change and every one after it do not happen.
    for (let dies = 1; !finished; dies++) {
      expect(dies).toBeLessThan(60)
      const taken = `taken in by the version that failed, try ${dies}`
      for (const db of DATABASES) migrate(path.join(t.paths.root, db), taken)
      // What a hub that was killed leaves beside its databases: their logs.
      const sides = ['hub.db-wal', 'hub.db-shm', 'twin.db-journal']
      // A journal whose header is zeroed is one whose transaction ended: the databases left in
      // place with it can still be read.
      const left = (side: string) => (side.endsWith('-journal') ? `\0${taken}` : taken)
      for (const side of sides) fs.writeFileSync(path.join(t.paths.root, side), left(side))
      fs.writeFileSync(path.join(t.paths.root, 'passes.db'), 'x')
      await restoreOnStart(t.paths, copy, switching(t.paths))
      const earlier = setAside(t.paths)
      claimFolder(t.paths)
      let changes = 0
      const alive = () => {
        if (++changes >= dies) throw new Error('the hub died here')
      }
      vi.spyOn(fs, 'renameSync').mockImplementation((...args) => (alive(), real.renameSync(...args)))
      vi.spyOn(fs, 'rmSync').mockImplementation((...args) => (alive(), real.rmSync(...args)))
      vi.spyOn(fs, 'copyFileSync').mockImplementation((...args) => (alive(), real.copyFileSync(...args)))
      vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => (flags === 'w' && alive(), real.openSync(file, flags, mode)))
      finished = await beforeStart(t.paths).then(() => true, () => false)
      vi.restoreAllMocks()
      releaseFolder(t.paths)
      // What a process that died leaves: its files, which no living process holds.
      fs.rmSync(path.join(t.paths.root, 'restoring.pid'), { force: true })
      // The next start: it finishes a request nobody took up, and undoes a swap one began.
      if (!finished) await startOnce(t.paths)
      const added = setAside(t.paths).filter((time) => !earlier.includes(time))
      const said = `died at change ${dies}`
      if (pair(t.paths.root).every((value) => value === 'when the hub stopped for the switch')) {
        outcomes.add('put back')
        // Never a pass beside databases older than it.
        expect(fs.existsSync(path.join(t.paths.root, 'passes.db')), said).toBe(false)
        // What the hub had is whole, in one place, under a name no earlier try used, with its logs:
        // none is left to be played into a copy.
        expect(added, said).toHaveLength(1)
        expect(pair(t.paths.root, `.failed-${added[0]}`), said).toEqual(both(taken))
        expect(sides.map((side) => [fs.existsSync(path.join(t.paths.root, side)), fs.readFileSync(path.join(t.paths.root, `${side}.failed-${added[0]}`), 'utf8')]), said).toEqual(sides.map((side) => [false, left(side)]))
      } else {
        outcomes.add('as the hub had them')
        expect(added, said).toEqual([])
        // (The start that followed read hub.db, which may rebuild its -shm index.)
        expect(sides.map((side) => fs.readFileSync(path.join(t.paths.root, side), 'utf8')), said).toEqual(sides.map((side) => (side.endsWith('-shm') ? expect.any(String) : left(side))))
        for (const side of sides) fs.rmSync(path.join(t.paths.root, side))
        expect(pair(t.paths.root), said).toEqual(both(taken))
      }
      expect(leftovers(t.paths.root), said).toEqual([])
      tries = dies
    }
    // Every change of a whole run was a place to die at: the copies, the marker, each move.
    expect(tries).toBeGreaterThan(12)
    expect([...outcomes].sort()).toEqual(['as the hub had them', 'put back'])
  } finally {
    await t.cleanup()
  }
})

test('only a whole copy of this hub\'s databases is put back', async () => {
  const t = await stoppedHub('mine')
  try {
    const elsewhere = path.join(work, 'not-a-copy')
    await copyPair(t.paths, path.join(t.paths.root, 'backups', 'pre-switch-1'))
    fs.cpSync(path.join(t.paths.root, 'backups', 'pre-switch-1'), elsewhere, { recursive: true })
    // A folder that is not in this hub's backups; a whole-hub backup (made while the hub ran, it
    // lacks what came in after it); a copy without one of the two.
    const whole = path.join(t.paths.root, 'backups', 'pre-update-1')
    await backup(t.paths, whole, { files: false })
    const half = path.join(t.paths.root, 'backups', 'pre-switch-2')
    fs.cpSync(path.join(t.paths.root, 'backups', 'pre-switch-1'), half, { recursive: true })
    fs.rmSync(path.join(half, 'twin.db'))
    for (const from of [elsewhere, whole, half]) {
      expect(pairOf(t.paths, from)).toBeNull()
      await expect(restoreOnStart(t.paths, from, switching(t.paths))).rejects.toThrow(/is not a whole copy of this hub's two databases/)
      expect(leftovers(t.paths.root)).toEqual([])
    }
    // Asked all the same, the start does not put it back either.
    const request = path.join(t.paths.root, 'restore-on-start.json')
    fs.writeFileSync(request, JSON.stringify({ from: whole, at: Date.now(), ...thisProcess(), by: process.pid, switch: 'switch-1', live: {} }))
    await expect(startOnce(t.paths)).rejects.toThrow(/were not put back/)
    expect(pair(t.paths.root)).toEqual(both('mine'))
    expect(await startOnce(t.paths)).toEqual([])
    expect(leftovers(t.paths.root)).toEqual([])
    expect(setAside(t.paths)).toEqual([])
  } finally {
    await t.cleanup()
  }
})

test('a new version copies both databases before it opens them, when the updater that waits for it asked; never beside a hub that still runs', async () => {
  const t = await stoppedHub('all the hub ever took in')
  const other = http.createServer((_req, res) => res.end('a hub'))
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-20261212T040000000')
    // The last thing the hub wrote before it stopped is still in the log beside its database.
    const writer = new DatabaseSync(path.join(t.paths.root, 'hub.db'))
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA wal_checkpoint(TRUNCATE); UPDATE probe SET v = 'all the hub ever took in, to the last'")
    copyOnStart(t.paths, copy, 'switch-1')
    expect(await beforeStart(t.paths)).toEqual([expect.stringMatching(/^databases copied to .*pre-switch-20261212T040000000 before this version opens them/)])
    writer.close()
    expect(pair(copy)).toEqual(['all the hub ever took in, to the last', 'all the hub ever took in'])
    expect(pairOf(t.paths, copy)).toMatchObject({ 'hub.db': expect.stringMatching(/^[0-9a-f]{64}$/), 'twin.db': expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(leftovers(t.paths.root)).toEqual([])
    const copies = () => fs.readdirSync(path.join(t.paths.root, 'backups'))

    // The updater that asked is gone (its process ended): nobody would go back to a copy, and the
    // hub starts without making one.
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    fs.writeFileSync(path.join(t.paths.root, 'copy-on-start.json'), JSON.stringify({ to: path.join(t.paths.root, 'backups', 'pre-switch-2'), by: gone, at: Date.now() }))
    expect(await beforeStart(t.paths)).toEqual([])
    expect(copies()).toEqual([path.basename(copy)])
    expect(leftovers(t.paths.root)).toEqual([])

    // A copy that cannot be made stops the start: the new version has then not opened the data.
    fs.renameSync(path.join(t.paths.root, 'twin.db'), path.join(t.paths.root, 'twin.away'))
    copyOnStart(t.paths, path.join(t.paths.root, 'backups', 'pre-switch-3'), 'switch-3')
    await expect(beforeStart(t.paths)).rejects.toThrow(/twin\.db is missing or empty/)
    expect(copies()).toEqual([path.basename(copy)])
    expect(fs.existsSync(path.join(t.paths.root, 'twin.db'))).toBe(false)
    fs.renameSync(path.join(t.paths.root, 'twin.away'), path.join(t.paths.root, 'twin.db'))

    // A hub still answers on this hub's port: nothing is copied, and nothing put back.
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    initHub(t.paths, { port: (other.address() as { port: number }).port })
    await expect(beforeStart(t.paths)).rejects.toThrow(/A hub already runs/)
    // Nor is a restore asked for: the hub that answers may be taking messages in.
    await expect(restoreOnStart(t.paths, copy, switching(t.paths))).rejects.toThrow(/a hub answers on its port/)
    fs.writeFileSync(path.join(t.paths.root, 'restore-on-start.json'), JSON.stringify({ from: copy, at: Date.now(), by: process.pid, live: {} }))
    for (const db of DATABASES) mark(path.join(t.paths.root, db), 'what the running hub has')
    await expect(beforeStart(t.paths)).rejects.toThrow(/A hub already runs/)
    expect(pair(t.paths.root)).toEqual(both('what the running hub has'))
    expect(copies()).toEqual([path.basename(copy)])
  } finally {
    other.close()
    await t.cleanup()
  }
})

test('vocorum start does what an update left for it before the hub runs: the copy for a new version, then the databases put back', async () => {
  const t = await stoppedHub('when the hub stopped for the switch')
  const repo = path.resolve(import.meta.dirname, '..')
  const config = JSON.parse(fs.readFileSync(t.paths.config, 'utf8')) as { port: number }
  fs.writeFileSync(t.paths.config, JSON.stringify({ ...config, updates: 'off' }))
  const token = fs.readFileSync(t.paths.adminToken, 'utf8').trim()
  // The hub as its service runs it, from the sources, reaching nothing outside its own folder.
  const started = async () => {
    const said: string[] = []
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(repo, 'src/cli.ts'), 'start'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VOCORUM_DIR: t.paths.root, VOCORUM_KIMAKI_DIRS: path.join(t.paths.root, 'none'), VOCORUM_SYSTEMCTL: '/bin/false', VOCORUM_UI_BUNDLES: '' } })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => said.push(String(chunk)))
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    try {
      await waitFor(async () => child.exitCode !== null || (await fetch(`http://127.0.0.1:${config.port}/admin/stats`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.ok, () => false)), { timeout: 60_000 })
    } finally {
      child.kill('SIGTERM')
      await exited
    }
    return said.join('')
  }
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    copyOnStart(t.paths, copy, 'switch-1')
    expect(await started()).toMatch(/vocorum: databases copied to .*pre-switch-1 before this version opens them\n[\s\S]*vocorum listening on/)
    expect(pair(copy)).toEqual(both('when the hub stopped for the switch'))
    // That hub opened its port, and nothing it had is put back.
    await expect(restoreOnStart(t.paths, copy, 'switch-1')).rejects.toThrow(/the new version opened its port/)
    // A switch whose new version left only its migration, and never opened its port.
    endSwitch(t.paths)
    for (const db of DATABASES) migrate(path.join(t.paths.root, db), 'left by the version that failed')
    await restoreOnStart(t.paths, copy, switching(t.paths, 'switch-2'))
    expect(await started()).toMatch(/vocorum: databases put back from .*pre-switch-1 [\s\S]*vocorum listening on/)
    expect(pair(t.paths.root)).toEqual(both('when the hub stopped for the switch'))
    expect(setAside(t.paths).map((time) => pair(t.paths.root, `.failed-${time}`))).toEqual([both('left by the version that failed')])
    // Data in a shape this version does not know: the hub does not start, says why, and leaves
    // the reason for the updater.
    const hub = new DatabaseSync(path.join(t.paths.root, 'hub.db'))
    hub.exec(`PRAGMA user_version = ${DATA_SHAPE + 1}`)
    hub.close()
    // What the hub before left for the next one is off the disk then too, with what was half written.
    const left = () => fs.readdirSync(t.paths.root).filter((name) => name.startsWith('carried.json'))
    fs.writeFileSync(path.join(t.paths.root, 'carried.json.1.tmp'), '{"v":2,"replies":[{"mess')
    expect(left()).toEqual(['carried.json', 'carried.json.1.tmp'])
    expect(await started()).toMatch(/^hub\.db was written by a newer version of the hub \(data shape 2; this version knows up to 1\)\. It does not start on it\./)
    expect(startRefused(t.paths)).toMatchObject({ shape: DATA_SHAPE + 1, knows: DATA_SHAPE })
    expect(left()).toEqual([])
  } finally {
    await t.cleanup()
  }
}, 240_000)

test('a request to put the databases back is for the updater process that asked, while it waits, and for its switch: any other start drops it without acting', async () => {
  const t = await stoppedHub('when the hub stopped for the switch')
  const said = (text: string) => {
    for (const db of DATABASES) {
      const open = new DatabaseSync(path.join(t.paths.root, db))
      open.exec('CREATE TABLE IF NOT EXISTS said (v TEXT)')
      open.prepare('INSERT INTO said VALUES (?)').run(text)
      open.close()
    }
  }
  const request = path.join(t.paths.root, 'restore-on-start.json')
  const rewrite = (change: Record<string, unknown>) => fs.writeFileSync(request, JSON.stringify({ ...JSON.parse(fs.readFileSync(request, 'utf8')), ...change }))
  const unchanged = () => {
    expect(pair(t.paths.root)).toEqual(both('left by the version that failed'))
    expect(setAside(t.paths)).toEqual([])
    expect(leftovers(t.paths.root)).toEqual([])
  }
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    await copyPair(t.paths, copy)
    for (const db of DATABASES) migrate(path.join(t.paths.root, db), 'left by the version that failed')
    await restoreOnStart(t.paths, copy, switching(t.paths))
    // The updater's restart is over without having used it: it takes the request back.
    restoreNotWanted(t.paths)
    expect(await startOnce(t.paths)).toEqual([])
    unchanged()

    // The updater was killed half-way, and the hub is started later as usual.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    const killed = spawnSync(process.execPath, ['-e', ''])
    rewrite({ by: killed.pid })
    said('sent the next day')
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/^databases not put back from .*pre-switch-1: the update that asked for it is over/)])
    // Its pid given to another process since (here this one): not the same process.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    rewrite({ started: 'another process' })
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/the update that asked for it is over/)])
    // Where a process's start time cannot be told, nothing is put back.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    rewrite({ started: null })
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/the update that asked for it is over/)])
    // For another switch than the one the new version recorded.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    switching(t.paths, 'switch-2')
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/it was asked for another switch/)])
    // Of an earlier kind, without any of that.
    fs.writeFileSync(request, JSON.stringify({ from: copy, at: Date.now() }))
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/^databases not put back/)])
    const sent = ['sent the next day']
    for (const db of DATABASES) {
      const open = new DatabaseSync(path.join(t.paths.root, db), { readOnly: true })
      expect(open.prepare('SELECT v FROM said').all().map((row) => row['v'])).toEqual(sent)
      open.close()
    }
    unchanged()

    // Something wrote to the databases after the updater asked.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    said('taken in after the request')
    await expect(startOnce(t.paths)).rejects.toThrow(/were not put back.*the databases changed after the update asked for this.*as the hub had them/)
    unchanged()
    // A start that does not have the folder.
    await restoreOnStart(t.paths, copy, switching(t.paths))
    await expect(beforeStart(t.paths)).rejects.toThrow(/were not put back.*this start does not have the hub's folder/)
    unchanged()
    // Nothing is asked while a process has the folder.
    claimFolder(t.paths)
    await expect(restoreOnStart(t.paths, copy, switching(t.paths))).rejects.toThrow(/a process has the hub's folder/)
    releaseFolder(t.paths)
    unchanged()

    // A request a start took up stays when the updater takes its own back: the next start undoes
    // what that start had begun, and puts nothing back.
    const claimed = path.join(t.paths.root, 'restore-claimed.json')
    fs.writeFileSync(claimed, JSON.stringify({ from: copy, at: Date.now(), by: process.pid, live: {}, swap: '20261212T000000000' }))
    for (const db of DATABASES) fs.renameSync(path.join(t.paths.root, db), path.join(t.paths.root, `${db}.failed-20261212T000000000`))
    for (const db of DATABASES) fs.copyFileSync(path.join(copy, db), path.join(t.paths.root, db))
    restoreNotWanted(t.paths)
    expect(fs.existsSync(claimed)).toBe(true)
    expect(await startOnce(t.paths)).toEqual([expect.stringMatching(/stopped half-way, and what it had moved is back in place/)])
    unchanged()
  } finally {
    await t.cleanup()
  }
})

test('a switch counts as one whose new version opened its port unless that version said, before it touched anything, that it would tell', async () => {
  const t = await stoppedHub('when the hub stopped for the switch')
  try {
    const copy = path.join(t.paths.root, 'backups', 'pre-switch-1')
    await copyPair(t.paths, copy)
    for (const db of DATABASES) migrate(path.join(t.paths.root, db), 'left by the version that failed')
    // An older new version records nothing.
    await expect(restoreOnStart(t.paths, copy, 'switch-1')).rejects.toThrow(/did not record this switch/)
    // A record that cannot be read, or of another switch.
    fs.writeFileSync(path.join(t.paths.root, 'switch-seen.json'), '{"switch": "swi')
    await expect(restoreOnStart(t.paths, copy, 'switch-1')).rejects.toThrow(/did not record this switch/)
    switching(t.paths, 'switch-0')
    await expect(restoreOnStart(t.paths, copy, 'switch-1')).rejects.toThrow(/did not record this switch/)
    // A port-opened that cannot be read is one.
    switching(t.paths)
    fs.mkdirSync(path.join(t.paths.root, 'port-opened.json'))
    await expect(restoreOnStart(t.paths, copy, 'switch-1')).rejects.toThrow(/opened its port/)
    expect(leftovers(t.paths.root)).toEqual([])
    expect(setAside(t.paths)).toEqual([])
  } finally {
    await t.cleanup()
  }
})

test('a hub says it opens its port before it does while a switch is recorded, and does not open it when it cannot say so', async () => {
  const t = await stoppedHub('mine')
  const opened = path.join(t.paths.root, 'port-opened.json')
  try {
    // No switch: nothing is written.
    const plain = new Hub({ paths: t.paths, config: t.config, port: 0 })
    await plain.start()
    await plain.stop()
    expect(fs.existsSync(opened)).toBe(false)
    switching(t.paths)
    const hub = new Hub({ paths: t.paths, config: t.config, port: 0 })
    const listen = hub.twin.listen.bind(hub.twin)
    let before: boolean | null = null
    vi.spyOn(hub.twin, 'listen').mockImplementation(() => ((before = fs.existsSync(opened)), listen()))
    await hub.start()
    await hub.stop()
    expect(before).toBe(true)
    expect(JSON.parse(fs.readFileSync(opened, 'utf8'))).toMatchObject({ switch: 'switch-1' })
    // It cannot be written: the start fails with the port closed.
    fs.rmSync(opened)
    fs.mkdirSync(path.join(opened, 'in-the-way'), { recursive: true })
    const blocked = new Hub({ paths: t.paths, config: t.config, port: 0 })
    const tried = vi.spyOn(blocked.twin, 'listen')
    await expect(blocked.start()).rejects.toThrow()
    expect(tried).not.toHaveBeenCalled()
    await blocked.stop().catch(() => {})
    expect(() => portOpening(t.paths)).toThrow()
  } finally {
    await t.cleanup()
  }
}, 60_000)

test('vocorum commands that write the databases and a new version\'s start never miss each other', async () => {
  const t = await stoppedHub('mine')
  try {
    // A command that writes, then a switch: the new version does not start beside it.
    const store = outsideStore(t.paths)
    expect(outsideWriters(t.paths)).toEqual([process.pid])
    copyOnStart(t.paths, path.join(t.paths.root, 'backups', 'pre-switch-1'), 'switch-1')
    await expect(startOnce(t.paths)).rejects.toThrow(/A vocorum command \(pid \d+\) has the hub's databases open/)
    expect(fs.existsSync(path.join(t.paths.root, 'backups', 'pre-switch-1'))).toBe(false)
    store.close()
    expect(outsideWriters(t.paths)).toEqual([])
    expect(fs.readdirSync(t.paths.root).filter((name) => name.startsWith('writer-'))).toEqual([])
    // A switch, then a command: it is refused while the updater runs.
    expect(() => outsideStore(t.paths)).toThrow(/An update is switching the hub/)
    expect(fs.readdirSync(t.paths.root).filter((name) => name.startsWith('writer-'))).toEqual([])
    // The updater is gone: commands write again.
    recordSeen(t.paths, 'switch-1', { pid: spawnSync(process.execPath, ['-e', '']).pid!, started: 'gone' })
    outsideStore(t.paths).close()
    endSwitch(t.paths)
  } finally {
    await t.cleanup()
  }
})

test('a start refuses data in a shape newer than its own, changing nothing, and raises an older one', async () => {
  const t = await stoppedHub('mine')
  const shape = () => {
    const db = new DatabaseSync(path.join(t.paths.root, 'hub.db'), { readOnly: true })
    try {
      return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    } finally {
      db.close()
    }
  }
  try {
    const set = (to: number) => {
      const db = new DatabaseSync(path.join(t.paths.root, 'hub.db'))
      db.exec(`PRAGMA user_version = ${to}`)
      db.close()
    }
    set(0)
    expect(await beforeStart(t.paths)).toEqual([])
    expect(shape()).toBe(DATA_SHAPE)
    set(DATA_SHAPE + 1)
    const before = fs.readFileSync(path.join(t.paths.root, 'hub.db'))
    await expect(beforeStart(t.paths)).rejects.toThrow(/^hub\.db was written by a newer version of the hub/)
    expect(fs.readFileSync(path.join(t.paths.root, 'hub.db')).equals(before)).toBe(true)
    expect(startRefused(t.paths)).toMatchObject({ shape: DATA_SHAPE + 1, knows: DATA_SHAPE })
    // A start that runs clears what an earlier one refused.
    set(DATA_SHAPE)
    expect(await beforeStart(t.paths)).toEqual([])
    expect(startRefused(t.paths)).toBeNull()
  } finally {
    await t.cleanup()
  }
})

test.skipIf(!built)('a new version is tried on a copy of the data: one that starts passes, one that does not is reported with its log', async () => {
  const t = await startTestHub()
  try {
    const kept = path.join(t.paths.root, 'backups', 'pre-update-2')
    await backup(t.paths, kept, { files: false })
    const repo = path.resolve(import.meta.dirname, '..')
    await rehearse(t.paths, repo, kept)
    const broken = path.join(work, 'broken')
    fs.mkdirSync(path.join(broken, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(broken, 'dist/hub.mjs'), "console.error('migration 42 failed: no such column'); process.exit(1)\n")
    await expect(rehearse(t.paths, broken, kept, 10)).rejects.toThrow(/did not start on a copy of the hub's data[\s\S]*migration 42 failed/)
    // One that starts and answers, but opened the data without the copy an update asks for first:
    // a switch to it would have nothing to go back to.
    const careless = path.join(work, 'careless')
    fs.mkdirSync(path.join(careless, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(careless, 'dist/hub.mjs'), "import fs from 'node:fs'\nimport http from 'node:http'\nconst { port } = JSON.parse(fs.readFileSync(process.env.VOCORUM_DIR + '/config.json', 'utf8'))\nhttp.createServer((_req, res) => res.end('{}')).listen(port, '127.0.0.1')\n")
    await expect(rehearse(t.paths, careless, kept, 10)).rejects.toThrow(/without first copying the databases.*not switched to it/)
    // Nothing of the tries is left.
    expect(fs.readdirSync(stageRoot(t.paths))).toEqual([])
  } finally {
    await t.cleanup()
  }
}, 120_000)

// A switch whose new version left hub.db in a shape the previous version refuses, on small
// databases of its own (no hub): the cases a review found unsafe, and the two that decide. The
// late writes come from what alone can write once the hub stopped for the switch: a hub of the new
// version that opened its port.
async function refusedSwitch(kind: string) {
  const root = fs.mkdtempSync(path.join(work, 'switch-'))
  const paths = hubPaths(root)
  const live = path.join(root, 'hub.db')
  const stopped = path.join(root, 'backups', 'pre-switch-1')
  const sql = (statement: string, file = live) => {
    const db = new DatabaseSync(file)
    try {
      db.exec(statement)
    } finally {
      db.close()
    }
  }
  const rows = (file = live) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare('SELECT * FROM notes ORDER BY id').all().map((row) => ({ ...row }))
    } finally {
      db.close()
    }
  }
  const tables = (file = live) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row['name'])
    } finally {
      db.close()
    }
  }
  for (const file of [live, path.join(root, 'twin.db')]) sql(`PRAGMA user_version = ${DATA_SHAPE}; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT COLLATE NOCASE); INSERT INTO notes VALUES (1, 'before'); CREATE TABLE withdrawn (id INTEGER); INSERT INTO withdrawn VALUES (1)`, file)
  const id = `switch-${kind.replace(/\W+/g, '-')}`
  if (kind !== 'an older new version') switching(paths, id)
  await copyPair(paths, stopped)
  // The new version's start steps: its migration and its shape.
  sql(`PRAGMA user_version = ${DATA_SHAPE + 1}; ALTER TABLE notes ADD COLUMN decision TEXT`)
  // A hub of the new version opens its port, and takes something in.
  const opens = (write: string) => {
    portOpening(paths)
    sql(write)
  }
  if (kind === 'a new column') opens("UPDATE notes SET decision = 'accepted' WHERE id = 1")
  if (kind === 'a dropped table') opens('DROP TABLE withdrawn')
  if (kind === 'a case-only edit') opens("UPDATE notes SET body = 'BEFORE' WHERE id = 1")
  if (kind === 'listened, took nothing in') portOpening(paths)
  // The previous version refuses it.
  await expect(beforeStart(paths)).rejects.toThrow(/written by a newer version/)
  expect(startRefused(paths)).not.toBeNull()
  const late = "INSERT INTO notes (id, body) VALUES (2, 'late saved message')"
  let injected = false
  const inject = () => {
    injected = true
    if (kind === 'the request withdrawn while the copy is staged') fs.rmSync(path.join(root, 'restore-on-start.json'), { force: true })
    else opens(late)
  }
  const real = { openSync: fs.openSync, copyFileSync: fs.copyFileSync }
  // Right after the decision: as the updater reads the databases to ask for the restore.
  if (kind === 'a write after the decision') vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => (file === live && flags === 'r' && !injected && inject(), real.openSync(file, flags, mode)))
  // Once hub.db is staged beside itself for the swap.
  if (kind === 'a write after the copy is staged' || kind === 'the request withdrawn while the copy is staged') vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => (real.copyFileSync(from, to, mode), to === `${live}.restoring` && !injected && inject()))
  const before = { rows: rows(), tables: tables() }
  let result = 'restored'
  try {
    await restoreOnStart(paths, stopped, id)
    // The previous version's next start, which has the folder.
    claimFolder(paths)
    try {
      await beforeStart(paths)
    } finally {
      releaseFolder(paths)
    }
  } catch {
    result = 'not restored'
  }
  vi.restoreAllMocks()
  if (setAside(paths).length === 0) result = 'not restored'
  return { result, injected, before, rows: rows(), tables: tables(), aside: setAside(paths), leftovers: leftovers(root) }
}

const late = { id: 2, body: 'late saved message', decision: null }
test.each([
  ['a write after the decision', [{ id: 1, body: 'before', decision: null }, late]],
  ['a write after the copy is staged', [{ id: 1, body: 'before', decision: null }, late]],
  ['the request withdrawn while the copy is staged', [{ id: 1, body: 'before', decision: null }]],
  ['a new column', [{ id: 1, body: 'before', decision: 'accepted' }]],
  ['a dropped table', [{ id: 1, body: 'before', decision: null }]],
  ['a case-only edit', [{ id: 1, body: 'BEFORE', decision: null }]],
  ['listened, took nothing in', [{ id: 1, body: 'before', decision: null }]],
  ['an older new version', [{ id: 1, body: 'before', decision: null }]],
])('a refused switch is not rolled back over what a hub of the new version may have taken in: %s', async (kind, kept) => {
  const s = await refusedSwitch(kind)
  expect(s.result).toBe('not restored')
  expect(s.rows).toEqual(kept)
  if (kind === 'a dropped table') expect(s.tables).toEqual(['notes'])
  expect(s.aside).toEqual([])
  expect(s.leftovers).toEqual([])
})

test('a refused switch whose new version never opened its port is put back as the hub stopped', async () => {
  const s = await refusedSwitch('never listened')
  expect(s.result).toBe('restored')
  expect(s.rows).toEqual([{ id: 1, body: 'before' }])
  expect(s.tables).toEqual(['notes', 'withdrawn'])
  expect(s.aside).toHaveLength(1)
  expect(s.leftovers).toEqual([])
})

// The updater gives up (its time ran out) while the start that puts the databases back reads them
// for the last time; a vocorum command in a process of its own then writes. Also a plain
// cancellation at that moment, and a command that writes while the start goes on.
async function lateCancellation(kind: 'cancel' | 'cancel, then a command writes' | 'a command writes') {
  const root = fs.mkdtempSync(path.join(work, 'late-'))
  const paths = hubPaths(root)
  const live = path.join(root, 'hub.db')
  const twin = path.join(root, 'twin.db')
  const stopped = path.join(root, 'backups', 'pre-switch-1')
  const sql = (file: string, statement: string) => {
    const db = new DatabaseSync(file)
    try {
      db.exec(statement)
    } finally {
      db.close()
    }
  }
  const values = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare('SELECT value FROM probe ORDER BY rowid').all().map((row) => row['value'])
    } finally {
      db.close()
    }
  }
  const repo = path.resolve(import.meta.dirname, '..')
  const command = `import { outsideWriter } from ${JSON.stringify(path.join(repo, 'src/switch-fence.ts'))}; import { DatabaseSync } from 'node:sqlite'; let release; try { release = outsideWriter({ root: ${JSON.stringify(root)} }) } catch { console.log('refused'); process.exit(0) }; const db = new DatabaseSync(${JSON.stringify(live)}); db.exec("INSERT INTO probe VALUES ('accepted by a command')"); db.close(); release(); console.log('written')`
  for (const file of [live, twin]) sql(file, `PRAGMA user_version = ${DATA_SHAPE}; CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('original')`)
  copyOnStart(paths, stopped, 'switch-1')
  await startOnce(paths)
  sql(live, `PRAGMA user_version = ${DATA_SHAPE + 1}`)
  await expect(startOnce(paths)).rejects.toThrow(/written by a newer version/)
  await restoreOnStart(paths, stopped, 'switch-1')
  let staged = false
  let wrote = 'nothing'
  const real = { copyFileSync: fs.copyFileSync, openSync: fs.openSync }
  vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => (real.copyFileSync(from, to, mode), to === `${twin}.restoring` && (staged = true), undefined))
  let done = false
  vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    // The last read of twin.db, after hub.db.
    if (!done && staged && file === twin && flags === 'r') {
      done = true
      if (kind.startsWith('cancel')) {
        restoreNotWanted(paths)
        endSwitch(paths)
      }
      if (kind.includes('writes')) wrote = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', command], { cwd: repo, encoding: 'utf8', timeout: 30_000 }).stdout.trim()
    }
    return real.openSync(file, flags, mode)
  })
  const result = await startOnce(paths).then((lines) => lines.join('\n'), (error: Error) => error.message)
  vi.restoreAllMocks()
  return { done, wrote, result, live: values(live), aside: setAside(paths), left: fs.readdirSync(root).filter((name) => /restor|writer-|\.pid$/.test(name)) }
}

test('an updater that gives up while the start reads the databases for the last time is not overtaken by it, nor is a command that writes then', async () => {
  const late = await lateCancellation('cancel, then a command writes')
  expect(late.done).toBe(true)
  // The start holds every command off from before that read until the swap is over: nothing is
  // written that could be lost, and the request, withdrawn, is not taken.
  expect(late.wrote).toBe('refused')
  expect(late.result).toMatch(/not put back.*the update withdrew it/)
  expect(late.live).toEqual(['original'])
  expect(late.aside).toEqual([])
  expect(late.left).toEqual([])
})

test('a cancellation while the start reads the databases for the last time puts nothing back', async () => {
  const late = await lateCancellation('cancel')
  expect(late.done).toBe(true)
  expect(late.live).toEqual(['original'])
  expect(late.aside).toEqual([])
  expect(late.left).toEqual([])
})

test('a command that would write while the start puts the databases back is refused, and the databases are put back whole', async () => {
  const late = await lateCancellation('a command writes')
  expect(late.wrote).toBe('refused')
  expect(late.aside).toHaveLength(1)
  expect(late.result).toMatch(/databases put back/)
  expect(late.left).toEqual([])
})
