// The hub's own backup, one each night (docs/recovery.md): on this computer from the first day, and, once the owner
// chose one, in a folder of his too: a drive, a cloud folder, another computer. What is in it, backup.ts says; restic
// (restic.ts) stores what changed since the last one.
//
//   hub, after 03:30 ─▶ a process of its own, last in line for this computer ─▶ backups/tonight.partial, links to the
//   hub's files and a snapshot of its databases ─▶ backups/nightly ─▶ + stored files ─▶ <folder>/Vocorum backup
//
// The folder's store is locked with a key the hub makes. It is made when the folder is chosen and never at night: a
// drive that is not plugged in leaves an empty folder behind, and that is not the place.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addStored, night, NIGHTLY } from './backup.ts'
import type { HubPaths } from './config.ts'
import { diskFull, freeMb, LOW_MB } from './disk-room.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { fetchRestic, IN_FOLDER, remote, restic, StoreError, storeIn, type Store, type Why } from './restic.ts'
import { writeWhole } from './whole-file.ts'

const DAY = 86_400_000
const WEEK = 7 * DAY
// A tenth of what is stored is read each week, another one each time.
const PARTS = 10

type Root = Pick<HubPaths, 'root'>
/** Neither: on this computer alone. */
export type Choice = { off?: true; folder?: string }
/** How the last one went into a store. at, bytes: the last that worked. */
export type Went = { at?: number; bytes?: number; why?: Why; tidied?: number; part?: number }
/** failing: since when no store has one that worked. said: he was told. */
export type State = { run?: { pid: number; started: string | null }; tried?: number; here?: Went; there?: Went & { folder: string }; failing?: number; said?: true }

const read = <T extends object>(file: string): T => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T } catch { return {} as T } }
const choiceFile = (paths: Root) => path.join(paths.root, 'backup.json')
const stateFile = (paths: Root) => path.join(paths.root, 'backup-state.json')
export const readChoice = (paths: Root) => read<Choice>(choiceFile(paths))
export const readState = (paths: Root) => read<State>(stateFile(paths))
export const writeState = (paths: Root, state: State) => writeWhole(stateFile(paths), JSON.stringify(state))
const programs = (paths: Root) => path.join(paths.root, 'restic')
export const keyFile = (paths: Root) => path.join(paths.root, 'backup-key')

// --- one night

function why(error: unknown): Why {
  return error instanceof StoreError ? error.why : diskFull(error) ? 'full' : 'other'
}

// Room for the databases as they are read and as they are stored, and what the hub itself needs left.
function room(paths: Root) {
  const databases = ['', 'kimaki-data', 'admin-kimaki'].flatMap((dir) => {
    const at = path.join(paths.root, dir)
    return fs.existsSync(at) ? fs.readdirSync(at).filter((name) => name.endsWith('.db')).map((name) => fs.statSync(path.join(at, name)).size) : []
  })
  if (freeMb(paths.root) < LOW_MB + (2 * databases.reduce((a, b) => a + b, 0)) / 1e6) throw new StoreError('full', 'Too little room for a backup')
}

async function keep(program: string, store: Store, went: Went, cwd: string, signal: AbortSignal) {
  const run = (...args: string[]) => restic(program, store, args, { cwd, signal })
  // Left by one that was killed.
  await run('unlock')
  // By name and not by computer or folder: a hub that was put back elsewhere goes on with its nights. A link made anew
  // changes when a file was last touched (ctime), not what is in it.
  await run('backup', '.', '--host', 'vocorum', '--group-by', '', '--ignore-ctime', '--ignore-inode', '--quiet', '--json')
  went.at = Date.now()
  await run('forget', '--group-by', '', '--keep-daily', '7', '--keep-weekly', '4', '--quiet')
  if (Date.now() - (went.tidied ?? 0) >= WEEK) {
    await run('prune', '--quiet')
    const part = ((went.part ?? 0) % PARTS) + 1
    await run('check', `--read-data-subset=${part}/${PARTS}`, '--quiet')
    Object.assign(went, { tidied: Date.now(), part })
  }
  went.bytes = (JSON.parse(await run('stats', '--mode', 'raw-data', '--json')) as { total_size: number }).total_size
}

/** `vocorum backup --job`, started by the hub. Ended by `signal`, it leaves no word of itself: it is due as before. */
export async function tonight(paths: HubPaths, signal: AbortSignal): Promise<void> {
  const state = readState(paths)
  if (state.run && stillRuns(state.run)) return
  const { off, folder } = readChoice(paths)
  if (off) return
  writeState(paths, { ...state, run: thisProcess() })
  const cwd = path.join(paths.root, 'backups', 'tonight.partial')
  const clear = () => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  let program = '', failed: Why | undefined
  // What fails for one store does not keep the other from its copy.
  const into = async (store: Store, was: Went = {}, first: () => unknown = () => {}): Promise<Went> => {
    const { why: _, ...went } = was
    try {
      if (failed) return { ...went, why: failed }
      await first()
      await keep(program, store, went, cwd, signal)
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
    state.here = await into(here, state.here, async () => {
      if (fs.existsSync(path.join(here.at, 'config'))) return
      // Broken off as it was made: without its config nothing in it can be read.
      fs.rmSync(here.at, { recursive: true, force: true })
      await restic(program, here, ['init', '--quiet'], { signal })
    })
    if (folder) {
      const at = placeIn(folder)
      state.there = { folder, ...(await into({ at, key: keyFile(paths) }, state.there?.folder === folder ? state.there : {}, () => {
        if (!storeIn(at)) throw new StoreError('away', 'It is not there')
        addStored(paths, cwd)
      })) }
    } else delete state.there
    state.tried = Date.now()
    if ([state.here, state.there].some((went) => went && !went.why)) for (const over of ['failing', 'said'] as const) delete state[over]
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
export async function chooseFolder(paths: HubPaths, wanted: string): Promise<string> {
  const folder = remote(wanted) ? wanted : wanted.replace(/^~(?=$|[\\/])/, os.homedir())
  if (!remote(folder)) {
    if (!path.isAbsolute(folder) || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error('There is no such folder on the hub’s computer. Give its full path.')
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
    throw new Error(sayThere(why(error)))
  }
  writeWhole(choiceFile(paths), JSON.stringify({ folder } satisfies Choice))
  return fs.readFileSync(file, 'utf8').trim()
}
export const choose = (paths: Root, to: 'here' | 'off') => writeWhole(choiceFile(paths), JSON.stringify((to === 'off' ? { off: true } : {}) satisfies Choice))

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
export const sayThere = (why: Why) => ({
  full: `That folder is full. Free some space there: ${AGAIN}.`,
  away: 'The folder was not there. Plug its drive in, or start its program: the next night catches up.',
  denied: 'The hub may not write in that folder. Allow it on the hub’s computer, or choose another.',
  key: 'That folder has a backup with another key. Choose another folder.',
  damaged: `What is stored there can no longer be read. Delete the folder “${IN_FOLDER}” in it, then choose it again.`,
} as Partial<Record<Why, string>>)[why] ?? SAID[why]
