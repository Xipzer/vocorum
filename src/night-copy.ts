// The hub's own backup, one each night (docs/recovery.md): on this computer from the first day, and, once the owner
// chose one, in a folder of his too: a drive, a cloud folder, another computer. What is in it, backup.ts says; restic
// (restic.ts) stores what changed since the last one.
//
//   hub, after 03:30 ─▶ a process of its own, last in line for this computer ─▶ backups/tonight.partial, links to the
//   hub's files and a snapshot of its databases ─▶ backups/nightly ─▶ + stored files ─▶ <folder>/Vocorum backup
//
// The folder's store is locked with a key the hub makes. It is made when the folder is chosen and never at night: a
// drive that is not plugged in leaves an empty folder behind, and that is not the place.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { addStored, night, NIGHTLY } from './backup.ts'
import type { Viewer } from './client-api.ts'
import type { HubPaths } from './config.ts'
import { jobs } from './discord/local.ts'
import { diskFull, freeMb, FULL, LEAST_MB, LOW_MB } from './disk-room.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { placeOf, type BackupView } from './night-copy-types.ts'
import { serviceManager } from './platform.ts'
import { rehearsal } from './rehearsal.ts'
import { fetchRestic, IN_FOLDER, nightsOf, remote, restic, StoreError, storeIn, type Store, type Why } from './restic.ts'
import { machineLabel } from './shown-name.ts'
import { updating } from './updates.ts'
import { writeWhole } from './whole-file.ts'

export const DAY = 86_400_000
// Who has only the hub's own computer so far can choose a folder there without a confirm.
const ALONE = { alone: true }
const WEEK = 7 * DAY
// A tenth of what is stored is read each week, another one each time.
const PARTS = 10

type Root = Pick<HubPaths, 'root'>
/** Neither: on this computer alone. since: when the folder was chosen. */
/** kept: which key he said he has somewhere else than on the hub. */
export type Choice = { off?: true; folder?: string; name?: string; since?: number; kept?: string }
/** How the last one went into a store. at, bytes: the last that worked. said: he was told that it has long had none. */
export type Went = { at?: number; bytes?: number; why?: Why; tidied?: number; part?: number; said?: true }
/** failing: since when no store has one that worked. said: he was told. */
export type State = { run?: { pid: number; started: string | null }; tried?: number; here?: Went; there?: Went & { folder: string }; failing?: number; said?: true }

const read = <T extends object>(file: string): T => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T } catch { return {} as T } }
const choiceFile = (paths: Root) => path.join(paths.root, 'backup.json')
const stateFile = (paths: Root) => path.join(paths.root, 'backup-state.json')
export const readChoice = (paths: Root) => read<Choice>(choiceFile(paths))
/** By its fingerprint: a key made anew is kept nowhere yet. */
const keptOf = (paths: Root): string | undefined => fs.existsSync(keyFile(paths)) ? crypto.createHash('sha256').update(fs.readFileSync(keyFile(paths), 'utf8').trim()).digest('hex').slice(0, 16) : undefined
const keptStill = (paths: Root) => { const { kept } = readChoice(paths); return kept && kept === keptOf(paths) ? { kept } : {} }
/** Only where he chose a folder: the one at home has no key. */
export const keyUnkept = (paths: Root): boolean => Boolean(readChoice(paths).folder) && !keptStill(paths).kept
export const readState = (paths: Root) => read<State>(stateFile(paths))
export const writeState = (paths: Root, state: State) => writeWhole(stateFile(paths), JSON.stringify(state))
const offerFile = (paths: Root) => path.join(paths.root, 'backup-offer.json')
const programs = (paths: Root) => path.join(paths.root, 'restic')
export const keyFile = (paths: Root) => path.join(paths.root, 'backup-key')

// What a night is read from.
const treeOf = (paths: Root) => path.join(paths.root, 'backups', 'tonight.partial')

// --- one night

function why(error: unknown): Why {
  return error instanceof StoreError ? error.why : diskFull(error) ? 'full' : 'other'
}

// Room for the databases as they are read and as they are stored, and what the hub itself needs left.
function room(paths: Root) {
  const databases = ['', 'kimaki-data', 'admin-kimaki'].flatMap((dir) => {
    const at = path.join(paths.root, dir)
    return fs.existsSync(at) ? fs.readdirSync(at).filter((name) => /\.db(-wal)?$/.test(name)).map((name) => fs.statSync(path.join(at, name)).size) : []
  })
  if (freeMb(paths.root) < LOW_MB + (2 * databases.reduce((a, b) => a + b, 0)) / 1e6) throw new StoreError('full', 'Too little room for a backup')
}

async function keep(program: string, store: Store, went: Went, cwd: string, signal: AbortSignal, last = false) {
  const run = (...args: string[]) => restic(program, store, args, { cwd, signal })
  // Left by one that was killed.
  await run('unlock')
  // By name and not by computer or folder: a hub that was put back elsewhere goes on with its nights. A link made anew
  // changes when a file was last touched (ctime), not what is in it.
  await run('backup', '.', '--host', 'vocorum', '--group-by', '', '--ignore-ctime', '--ignore-inode', '--quiet', '--json')
  went.at = Date.now()
  delete went.said
  // Tidied by the next one, on whichever computer that is.
  if (last) return
  await run('forget', '--group-by', '', '--keep-daily', '7', '--keep-weekly', '4', '--quiet')
  if (Date.now() - (went.tidied ?? 0) >= WEEK) {
    await run('prune', '--quiet')
    const part = ((went.part ?? 0) % PARTS) + 1
    await run('check', `--read-data-subset=${part}/${PARTS}`, '--quiet')
    Object.assign(went, { tidied: Date.now(), part })
  }
  went.bytes = (JSON.parse(await run('stats', '--mode', 'raw-data', '--json')) as { total_size: number }).total_size
}

/** `vocorum backup --job`, started by the hub. Ended by `signal`, it leaves no word of itself: it is due as before.
 *  last: nothing is written until it is done (moved.ts), so only what must be: into his folder.
 *  Never in the hub's own process: a database opened and closed there as a file takes the locks the hub has on it. */
export async function tonight(paths: HubPaths, signal: AbortSignal, last = false): Promise<void> {
  const state = readState(paths)
  if (state.run && stillRuns(state.run)) return
  const { off, folder } = readChoice(paths)
  if (off) return
  writeState(paths, { ...state, run: thisProcess() })
  const cwd = treeOf(paths)
  const clear = () => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  let program = '', failed: Why | undefined
  // What fails for one store does not keep the other from its copy.
  const into = async (store: Store, was: Went = {}, first: () => unknown = () => {}): Promise<Went> => {
    const { why: _, ...went } = was
    try {
      if (failed) return { ...went, why: failed }
      await first()
      await keep(program, store, went, cwd, signal, last)
      return went
    } catch (error) {
      signal.throwIfAborted()
      console.error(`${store.at}: ${(error as Error).message}`)
      return { ...went, why: why(error) }
    }
  }
  try {
    try {
      clear()
      room(paths)
      program = await fetchRestic(programs(paths))
      await night(paths, cwd)
    } catch (error) {
      console.error((error as Error).message)
      failed = why(error)
    }
    signal.throwIfAborted()
    const here = { at: path.join(paths.root, NIGHTLY), key: null }
    if (!last) state.here = await into(here, state.here, async () => {
      if (fs.existsSync(path.join(here.at, 'config'))) return
      // Broken off as it was made: without its config nothing in it can be read.
      fs.rmSync(here.at, { recursive: true, force: true })
      await restic(program, here, ['init', '--quiet'], { signal })
    })
    if (folder) {
      const at = placeIn(folder), was = state.there?.folder === folder ? state.there : {}
      const { why: _, ...before }: Went = was
      // What kept the hub from making one at all is said once, of its own computer, and is no fault of that place.
      state.there = { folder, ...(failed ? before : await into({ at, key: keyFile(paths) }, was, () => {
        if (!storeIn(at)) throw new StoreError('away', 'It is not there')
        addStored(paths, cwd)
      })) }
    } else delete state.there
    state.tried = Date.now()
    if (!failed && [state.here, state.there].some((went) => went && !went.why)) for (const over of ['failing', 'said'] as const) delete state[over]
    else state.failing ??= state.tried
  } finally {
    delete state.run
    clear()
    writeState(paths, state)
  }
}

// --- a folder of his own

const placeIn = (folder: string) => storeIn(folder) ?? path.join(folder, IN_FOLDER)

// No I, L, O and U: read off a screen, they are taken for others.
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const grouped = (letters: string) => letters.match(/.{1,5}/g)?.join('-') ?? ''
/** As it is shown, however it was typed. */
export const asKey = (typed: string) => grouped(typed.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'))

/** Makes the store in it and gives its key. `sftp:` is taken as it is. */
export async function chooseFolder(paths: HubPaths, wanted: string, name?: string): Promise<string> {
  const folder = remote(wanted) ? wanted : wanted.replace(/^~(?=$|[\\/])/, os.homedir())
  if (!remote(folder)) {
    const there = path.isAbsolute(folder) && await isFolder(folder)
    if (there === null) throw new Error('That folder has not answered yet. Try again in a minute. If it stays so, see that its drive is plugged in.')
    if (!there) throw new Error('There is no such folder on the hub’s computer. Give its full path.')
    const inHub = path.relative(paths.root, folder)
    if (!inHub.startsWith('..') && !path.isAbsolute(inHub)) throw new Error('That folder is the hub’s own. Choose one outside it.')
  }
  const file = keyFile(paths)
  if (!fs.existsSync(file)) writeWhole(file, `${grouped(Array.from(crypto.randomBytes(30), (byte) => LETTERS[byte % 32]).join(''))}\n`)
  try {
    const program = await fetchRestic(programs(paths))
    const store = { at: remote(folder) ? folder : placeIn(folder), key: file }
    const open = () => restic(program, store, ['cat', 'config', '--no-lock'])
    if (!remote(folder) && storeIn(store.at)) await open()
    else await restic(program, store, ['init', '--quiet']).catch(async (error: unknown) => {
      // There is one on that computer already: it is his where his key opens it.
      if (!remote(folder)) throw error
      await open().catch((inner: unknown) => { throw inner instanceof StoreError && inner.why === 'key' ? inner : error })
    })
  } catch (error) {
    console.error(`[backup] ${(error as Error).message}`)
    throw new Error(sayThere(why(error), folder))
  }
  writeWhole(choiceFile(paths), JSON.stringify({ folder, ...(name && { name }), since: Date.now(), ...keptStill(paths) } satisfies Choice))
  fs.rmSync(offerFile(paths), { force: true })
  return fs.readFileSync(file, 'utf8').trim()
}
/** Without a folder of his. What was offered goes with it: he has said what he wants. */
export function choose(paths: Root, to: 'here' | 'off') {
  writeWhole(choiceFile(paths), JSON.stringify({ ...(to === 'off' && { off: true as const }), ...keptStill(paths) } satisfies Choice))
  fs.rmSync(offerFile(paths), { force: true })
}

// --- another computer an agent made ready

// All that an offer can say: a computer's name or address, who signs in there, and a path. No word beside them, no letter
// that looks like another, and nothing that ssh takes for an option (a name that begins with a hyphen). No blank at its end: nobody sees one.
const OFFER = /^sftp:(?:[a-z0-9_][a-z0-9_.-]{0,63}@)?([a-z0-9][a-z0-9.-]{0,252}):(?:\/(?:[a-z0-9_.+/ -]{0,299}[a-z0-9_.+/-])?)$/i

/** The one place that waits for the owner's press; nothing is ever copied to it before. Read as it is checked: any
 *  program of this computer can write the file. */
export function readOffer(paths: Root): Place | null {
  const { folder } = read<{ folder?: unknown }>(offerFile(paths))
  const computer = typeof folder === 'string' ? OFFER.exec(folder)?.[1] : undefined
  return computer ? { name: computer, path: folder as string } : null
}

/** Whether it is one that can be offered. It takes the place of the one before. */
export function offerPlace(paths: Root, wanted: string): boolean {
  const folder = wanted.trim()
  if (!OFFER.test(folder)) return false
  if (readChoice(paths).folder !== folder) writeWhole(offerFile(paths), JSON.stringify({ folder }))
  return true
}

// --- what he reads


const AGAIN = 'it tries again by itself'
const SAID: Record<Why, string> = {
  offline: `The program that makes it could not be fetched. See that the hub’s computer is online: ${AGAIN}.`,
  unfit: 'The program that makes it does not run on this kind of computer.',
  bzip2: 'The program bzip2 is missing on the hub’s computer. Ask your agent to install it.',
  full: `The disk of the hub’s computer is full. Free some space there: ${AGAIN}.`,
  damaged: 'What is stored can no longer be read. Delete the folder backups/nightly in the hub’s folder: the next night begins a new one.',
  away: '', denied: '', key: '',
  other: `It did not work. ${AGAIN[0]!.toUpperCase()}${AGAIN.slice(1)}. If this stays, ask your agent to look at backup.log in the hub’s folder.`,
}
export const sayHere = (why: Why) => SAID[why] || SAID.other
const ON_ANOTHER: Partial<Record<Why, string>> = {
  full: `The disk of that computer is full. Free some space there: ${AGAIN}.`,
  away: 'That computer did not answer. The next night catches up.',
  denied: 'The hub may not write in that folder. Allow it on that computer, or choose another.',
  damaged: 'What is stored there can no longer be read. Delete that folder, then choose it again.',
}
export const sayThere = (why: Why, folder: string) => (remote(folder) && ON_ANOTHER[why]) || (({
  full: `That folder is full. Free some space there: ${AGAIN}.`,
  away: 'The folder was not there. Plug its drive in, or start its program: the next night catches up.',
  denied: 'The hub may not write in that folder. Allow it on the hub’s computer, or choose another.',
  key: 'That folder has a backup with another key. Choose another folder.',
  damaged: `What is stored there can no longer be read. Delete the folder “${IN_FOLDER}” in it, then choose it again.`,
} as Partial<Record<Why, string>>)[why] ?? SAID[why])

// --- in the hub

// Of the hub's own clock. As often as it looks, and as long as a start is left alone first.
const HOUR = 3, MINUTE = 30
const LOOK_MS = 10 * 60_000
const RETRY_MS = 3 * 3_600_000
const WARN_MS = 3 * DAY

/** Whether one is owed at `now`: the night is not made yet, or it failed a while ago. */
export function due(choice: Choice, state: State, now: Date): boolean {
  if (choice.off) return false
  const night = new Date(now)
  night.setHours(HOUR, MINUTE, 0, 0)
  if (night > now) night.setDate(night.getDate() - 1)
  const tried = state.tried ?? 0
  if (tried < +night || (choice.folder && state.there?.folder !== choice.folder)) return true
  const failed = [state.here, choice.folder ? state.there : undefined].some((went) => went?.why && went.why !== 'away')
  return failed && +now - tried >= RETRY_MS
}

export type Place = { name: string; path: string }

// A drive on the network that is gone holds the one who asks for it for 20 seconds and more, and with it one of the four
// threads that every file of the hub goes through. So never two are asked at once, and nobody waits longer than this.
const ANSWER_MS = 3000
let asked: Promise<unknown> = Promise.resolve()
/** null: it does not answer. */
export async function isFolder(at: string): Promise<boolean | null> {
  const answer = asked.then(() => fs.promises.stat(at)).then((s) => s.isDirectory(), () => false)
  asked = answer
  let timer: NodeJS.Timeout
  return Promise.race([answer, new Promise<null>((resolve) => { timer = setTimeout(resolve, ANSWER_MS, null) })]).finally(() => clearTimeout(timer))
}

/** Where a folder of his can be: the clouds that keep a folder on this computer, and the drives that are in it. */
export async function places(): Promise<Place[]> {
  const home = os.homedir()
  const names = async (dir: string) => (await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
  const mac = (await names(path.join(home, 'Library/CloudStorage'))).map(({ name, path: at }) => (name.startsWith('GoogleDrive') ? { name: 'Google Drive', path: path.join(at, 'My Drive') } : { name: name.replace(/-.*/, ''), path: at }))
  const drives = process.platform === 'darwin' ? await names('/Volumes')
    : process.platform === 'win32' ? [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => ({ name: `Drive ${letter}`, path: `${letter}:\\` }))
    : [...await names(`/media/${os.userInfo().username}`), ...await names(`/run/media/${os.userInfo().username}`)]
  return [
    { name: 'iCloud Drive', path: path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs') },
    { name: 'iCloud Drive', path: path.join(home, 'iCloudDrive') },
    ...['Dropbox', 'OneDrive', 'Google Drive'].map((name) => ({ name, path: path.join(home, name) })),
    ...mac, ...drives,
  ]
}

const LONG = 14
/** For how many days the chosen place has had none, once it is long; counted from the last one there, or from the choice.
 *  One that nothing was said of since is not counted: the computer was off, and its next night comes first. */
export function daysWithout({ folder, since }: Choice, { here, there }: State, now = Date.now()): number | undefined {
  if (!folder || there?.folder !== folder || !(there.why ?? here?.why)) return undefined
  const days = Math.floor((now - Math.max(there.at ?? 0, since ?? 0)) / DAY)
  return days >= LONG ? days : undefined
}

const SECRET = '/client/secrets/backup-key'

export class NightCopies {
  private job: ChildProcess | null = null
  private timer: NodeJS.Timeout | null = null
  private begun = 0
  private stopping = false
  private starting: Promise<void> | null = null
  private cleared: Promise<unknown> = Promise.resolve()
  private found: Place[] = []
  private looking = false

  /** `command`: the program this hub itself runs. */
  constructor(private readonly hub: Hub, private readonly command: string[] = [process.execPath, ...process.execArgv, process.argv[1]!]) {}

  private get paths() {
    return this.hub.options.paths
  }

  start() {
    if (rehearsal()) return
    clearUnpacked(this.paths)
    // Of one that was ended with the hub. What fails here is said, and keeps no hub from starting.
    const { run } = readState(this.paths)
    if (!run || !stillRuns(run)) this.cleared = fs.promises.rm(treeOf(this.paths), { recursive: true, force: true, maxRetries: 5 }).catch((error: Error) => console.error('[backup]', error.message))
    this.timer = setInterval(() => void this.look().catch((error: Error) => console.error('[backup]', error.message)), LOOK_MS).unref()
  }

  async stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stopping = true
    await this.starting?.catch(() => {})
    const job = this.job
    if (!job?.pid) return
    // At once, and the restic it runs with it: what is stored is whole at every moment, and the night is made anew. (A hub
    // that dies without this ends it too: its line to the job does.)
    const ended = once(job, 'exit').catch(() => {})
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(job.pid), '/T', '/F'], { windowsHide: true }, () => {})
    else try { process.kill(-job.pid, 'SIGKILL') } catch {}
    // One that waits for a disk is ended once that answers.
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5000).unref())])
  }

  async look(now = new Date()): Promise<void> {
    if (this.job || +now - this.begun < RETRY_MS || !due(readChoice(this.paths), readState(this.paths), now)) return
    if (updating(this.paths) || (await jobs(this.paths)).some((job) => job.running)) return
    await this.run()
  }

  /** Which backup is in the folder of his, where that can be reached now. */
  async folderStore(): Promise<string | null> {
    const { folder } = readChoice(this.paths)
    if (!folder || (!remote(folder) && !(await isFolder(folder)))) return null
    return fetchRestic(programs(this.paths)).then((program) => idOf(program, { at: placeIn(folder), key: keyFile(this.paths) })).catch(() => null)
  }

  /** One more into his folder, with all that was written until now. From when on a night is that one; null where it did not get there. */
  async onceMore(): Promise<number | null> {
    // One that is under way, or about to be, began before.
    while (this.starting || this.job) {
      await this.starting
      if (this.job) await once(this.job, 'exit')
    }
    const since = Date.now()
    await this.run(true)
    if (this.job) await once(this.job, 'exit')
    return (readState(this.paths).there?.at ?? 0) >= since ? since : null
  }

  /** Resolves when it has begun. */
  run(last = false): Promise<void> {
    return this.starting ??= this.begin(last).finally(() => { this.starting = null })
  }

  private async begin(last: boolean): Promise<void> {
    if (this.job) return
    await this.cleared
    this.begun = Date.now()
    // Not the hub's own surroundings: they may hold secrets.
    const env: NodeJS.ProcessEnv = { VOCORUM_DIR: this.paths.root }
    for (const name of ['PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG']) if (process.env[name]) env[name] = process.env[name]
    // Last in line for processors and disk, which a low priority alone is not beside other services.
    const scope = (await serviceManager()) === 'systemd' ? ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', 'CPUWeight=1', '-p', 'IOWeight=1'] : []
    const [program, ...args] = [...scope, ...this.command, 'backup', '--job', ...(last ? ['--last'] : [])]
    if (this.stopping) return
    const log = fs.openSync(path.join(this.paths.root, 'backup.log'), 'w', 0o600)
    const job = spawn(program!, args, { env, stdio: ['ignore', log, log, 'ipc'], windowsHide: true, detached: process.platform !== 'win32' })
    fs.closeSync(log)
    this.job = job
    const over = (failed: boolean) => {
      if (this.job !== job) return
      this.job = null
      // It ended without a word of its own (killed, or never started).
      if (failed && !this.stopping) {
        const { run: _, ...state } = readState(this.paths)
        try {
          writeState(this.paths, { ...state, tried: Date.now(), here: { ...state.here, why: 'other' }, failing: state.failing ?? Date.now() })
        } catch (error) {
          console.error('[backup]', (error as Error).message)
        }
      }
      // Ended with the hub, it had no chance.
      if (!this.stopping) void this.warn().catch((error: Error) => console.error('[backup]', error.message))
    }
    job.once('error', (error) => { console.error(`[backup] It did not start: ${error.message}`); over(true) })
    job.once('exit', (code) => over(code !== 0))
  }

  // Each once. A new one comes only after one there has worked again; what was said is kept with the state.
  private async warn() {
    await this.warnOfPlace().catch((error: Error) => console.error('[backup]', error.message))
    const state = readState(this.paths)
    if (!state.failing || state.said || Date.now() - state.failing < WARN_MS) return
    const { sent } = await this.hub.notifications.tellOwner({ title: 'No backup for three days', body: sayHere(state.here?.why ?? 'other'), tag: 'backup', url: '/#/settings/backup' }, () => !!readState(this.paths).failing)
    if (sent) writeState(this.paths, { ...readState(this.paths), said: true })
  }

  private async warnOfPlace() {
    const choice = readChoice(this.paths), { here, there } = readState(this.paths), days = daysWithout(choice, { here, there })
    if (!days || !there || there.said) return
    const [machines, bots] = [(await this.hub.sessions.machines()).map((m) => m.name), await this.hub.mirror.machineBots()]
    const { place } = placeOf(choice, machines, (name) => {
      const own = machines.find((m) => m.toLowerCase() === name.toLowerCase()) ?? name
      return bots[own]?.name ?? machineLabel(own)
    })
    const mark = (said: boolean) => {
      const { there: now, ...state } = readState(this.paths)
      if (now?.folder === there.folder) writeState(this.paths, { ...state, there: { ...now, said: said || undefined } })
    }
    // Before he is told: a hub that ends in between does not tell him twice. Nobody heard it: the next night says it again.
    mark(true)
    let sent = 0
    try {
      ({ sent } = await this.hub.notifications.tellOwner({ title: `No backup on ${place} for ${days} days`, body: there.why ? sayThere(there.why, there.folder) : sayHere(here!.why!), tag: 'backup-place', url: '/#/settings/backup' }, () => daysWithout(readChoice(this.paths), readState(this.paths)) !== undefined))
    } finally { if (!sent) mark(false) }
  }

  /** Looks for them behind an answer, never before one: view() has what was found so far. */
  findPlaces() {
    if (this.looking) return
    this.looking = true
    void (async () => {
      const there: Place[] = []
      for (const place of await places()) {
        await asked
        if (!await isFolder(place.path)) continue
        there.push(place)
        if (!this.found.some((f) => f.path === place.path)) this.found = [...this.found, place]
      }
      this.found = there
    })().catch((error: Error) => console.error('[backup]', error.message)).finally(() => { this.looking = false })
  }

  async view(): Promise<BackupView> {
    const choice = readChoice(this.paths), state = readState(this.paths)
    const { off, folder, name } = choice, { here, there } = state, offer = readOffer(this.paths)
    const days = daysWithout(choice, state)
    const told = (went: Went | undefined, say: (why: Why) => string) => went && { at: went.at, bytes: went.bytes, ...(went.why && { why: say(went.why) }), ...(went.why === 'away' && { away: true as const }) }
    return {
      choice: off ? 'off' : folder ? 'folder' : 'here', running: this.job !== null, here: told(here, sayHere), found: [...(offer ? [offer] : []), ...this.found], looking: this.looking,
      ...(folder && { folder, key_kept: !keyUnkept(this.paths), ...(name && { name }), there: there?.folder === folder ? { ...told(there, (why) => sayThere(why, folder)), ...(days && { days }) } : undefined }),
    }
  }

  /** The key and the folder it is for go the way of the vault's secrets (vault.ts), whose confirms every app can already
   *  sign. A secret's own name is in capitals, so none is called that. */
  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    const method = req.method ?? 'GET'
    if (pathname !== '/client/backup' && pathname !== SECRET && !pathname.startsWith(`${SECRET}/`)) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees to its backups')
    const view = async (): Promise<BackupView> => ({ ...(await this.view()), ...((await this.hub.stepUp.sitsThere(req, v, ALONE))?.no === undefined && v.device.local && { sits_there: true }) })
    if (pathname === '/client/backup' && method === 'GET') {
      if (new URL(req.url ?? '/', 'http://hub').searchParams.has('places')) this.findPlaces()
      return view()
    }
    const body = await readJson(req)
    if (pathname === '/client/backup' && method === 'PUT') {
      const to = body['choice']
      if (to !== 'here' && to !== 'off') throw new HttpError(400, 'choice: here or off')
      choose(this.paths, to)
      return view()
    }
    if (pathname === '/client/backup' && method === 'POST') {
      await this.run()
      return view()
    }
    if (pathname === `${SECRET}/confirm` && method === 'POST') return this.hub.stepUp.options(v, `vault-${body['action'] === 'change' ? 'change' : 'reveal'}:backup-key`, origin)
    if (pathname === `${SECRET}/reveal` && method === 'POST') {
      await this.hub.stepUp.confirmedOrThere(req, v, 'vault-reveal:backup-key', body, origin, ALONE)
      if (!fs.existsSync(keyFile(this.paths))) throw new HttpError(404, 'There is no key yet: no folder was chosen.')
      return { value: fs.readFileSync(keyFile(this.paths), 'utf8').trim() }
    }
    // He says so himself: whether a password app or a sheet of paper has it, nobody tells the hub.
    if (pathname === `${SECRET}/kept` && method === 'POST') {
      const choice = readChoice(this.paths)
      if (!choice.folder) throw new HttpError(409, 'There is no key yet: no folder was chosen.')
      writeWhole(choiceFile(this.paths), JSON.stringify({ ...choice, kept: keptOf(this.paths) } satisfies Choice))
      return view()
    }
    if (pathname === SECRET && method === 'PUT') {
      await this.hub.stepUp.confirmedOrThere(req, v, 'vault-change:backup-key', body, origin, ALONE)
      const folder = typeof body['folder'] === 'string' ? body['folder'].trim() : ''
      // Only what he saw as he pressed: another one may have been offered since.
      if (remote(folder) && folder !== readOffer(this.paths)?.path) throw new HttpError(400, 'Another computer is chosen in the terminal: vocorum backup --nightly sftp:user@computer:/folder')
      const name = this.found.find((f) => folder === f.path || folder.startsWith(path.join(f.path, path.sep)))?.name
      const value = await chooseFolder(this.paths, folder, name).catch((error: Error) => { throw new HttpError(409, error.message) })
      await this.run()
      return { value, ...(await view()) }
    }
    throw new HttpError(404, 'Not found')
  }
}

// --- the way back

const UNPACKED = '.vocorum-restore-'
/** What a restore that was killed left beside the hub's folder: it holds the hub's keys. */
export function clearUnpacked(paths: Root) {
  const beside = path.dirname(path.resolve(paths.root))
  let left: string[] = []
  // It may be one that is entered but not listed. That keeps no hub from starting, and none from being put back.
  try { left = fs.readdirSync(beside).filter((n) => n.startsWith(UNPACKED)) } catch (error) { console.error('[backup]', (error as Error).message) }
  for (const name of left) {
    try {
      const its = path.join(beside, name)
      if (!stillRuns(JSON.parse(fs.readFileSync(path.join(its, 'by'), 'utf8')) as { pid: number })) fs.rmSync(its, { recursive: true, force: true, maxRetries: 5 })
    } catch {} // Another hub's restore that just begins, or another person's.
  }
}

/** A backup's own number: the same wherever its folder is, and seen only with its key. */
const idOf = async (program: string, store: Store) => (JSON.parse(await restic(program, store, ['cat', 'config', '--no-lock', '--quiet'])) as { id: string }).id

/** The program that puts back what another one laid out takes it over: it goes with that one. Nothing for any other folder. */
export function takeOver(dir: string): boolean {
  const work = path.dirname(path.resolve(dir))
  if (!path.basename(work).startsWith(UNPACKED)) return false
  fs.writeFileSync(path.join(work, 'by'), JSON.stringify(thisProcess()))
  process.once('exit', () => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }))
  return true
}

/** Lays a night of a store out as the backup it is, beside the hub's folder; `gone` takes it away again.
 *  night: a date (YYYY-MM-DD) or an id; the newest without one. ask: for the key, where none here opens it. */
export async function unpack(paths: Root, from: string, { night: wanted, after, ask }: { night?: string; /** None from before that will do. */ after?: number; ask: () => Promise<string> }): Promise<{ dir: string; at: Date; /** Which backup it is from. */ store: string; gone: () => void; /** Another program takes it from here (takeOver). */ left: () => void }> {
  const beside = path.dirname(path.resolve(paths.root))
  fs.mkdirSync(beside, { recursive: true })
  clearUnpacked(paths)
  const work = fs.mkdtempSync(path.join(beside, UNPACKED))
  fs.writeFileSync(path.join(work, 'by'), JSON.stringify(thisProcess()))
  const gone = () => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  // It holds the hub's keys: whatever ends this program takes it along.
  process.once('exit', gone)
  try {
    const program = await fetchRestic(fs.existsSync(programs(paths)) ? programs(paths) : path.join(work, 'restic'))
    const at = storeIn(from) ?? from
    const typed = path.join(work, 'key')
    const locked = (error: unknown) => { if (!(error instanceof StoreError && error.why === 'key')) throw error; return null }
    let store: Store = { at, key: null }
    let nights = await nightsOf(program, store).catch(locked)
    if (!nights && fs.existsSync(keyFile(paths))) nights = await nightsOf(program, (store = { at, key: keyFile(paths) })).catch(locked)
    if (!nights) {
      fs.writeFileSync(typed, `${asKey(await ask())}\n`, { mode: 0o600 })
      nights = await nightsOf(program, (store = { at, key: typed })).catch(locked)
      if (!nights) throw new Error('That key does not open this backup.')
    }
    const day = (n: Date) => `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
    const night = wanted ? nights.find((n) => n.id === wanted || day(n.at) === wanted) : nights[0]
    if (!night) throw new Error(nights.length ? `There is no backup of ${wanted}. There are: ${nights.map((n) => day(n.at)).join(', ')}.` : 'That backup has no night in it yet.')
    if (after && +night.at < after) throw new Error('The last one has not arrived yet.')
    const dir = path.join(work, 'night')
    const { total_size } = JSON.parse(await restic(program, store, ['stats', night.id, '--mode', 'restore-size', '--no-lock', '--json'])) as { total_size: number }
    if (freeMb(beside) < LEAST_MB + total_size / 1e6) throw new StoreError('full', FULL)
    await restic(program, store, ['restore', night.id, '--target', dir, '--no-lock', '--quiet'])
    return { dir, at: night.at, store: await idOf(program, store), gone, left: () => void process.off('exit', gone) }
  } catch (error) {
    gone()
    if (!(error instanceof StoreError)) throw error
    throw new Error(error.why === 'away' ? `No backup answers at ${from}.` : error.why === 'full' ? FULL : error.why === 'offline' ? SAID.offline.replace(/:.*/, '.') : `${error.why === 'damaged' ? 'That backup cannot be read. ' : ''}${error.message}`, { cause: error })
  }
}
