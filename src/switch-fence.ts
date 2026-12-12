// What tells, after an update's switch failed, whether the new version can have taken anything in.
// It cannot before it opens its port (the hub opens it after its start steps), and nothing else
// writes the databases meanwhile:
//   switch-seen.json   the new version's start, before it touches anything, records that it knows
//                      this switch and will say when it opens its port. A version that does not
//                      write it (an older one, or one that could not) counts as one that opened it.
//   port-opened.json   written, and on the disk, right before the hub opens its port while a
//                      switch is recorded. A hub that cannot write it does not open its port.
//   writer-<pid>.pid   a vocorum command other than the hub that has the databases open to write.
//                      It is refused while a switch is recorded or a restore holds them, and
//                      neither a new version's start nor a restore goes on while one has them:
//                      each writes its own file before it looks for the other's, so they never
//                      miss each other.
//   restoring.pid      the start that puts the databases back, from before its last look at them
//                      until the swap is over. Only that process removes it.
// Never part of a backup (backup.ts).

import fs from 'node:fs'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import { folderOwner, stillRuns, thisProcess } from './folder-owner.ts'

type Root = Pick<HubPaths, 'root'>
export type Seen = { switch: string; by: number; started: string | null; at: number }

const seenFile = (paths: Root) => path.join(paths.root, 'switch-seen.json')
const openedFile = (paths: Root) => path.join(paths.root, 'port-opened.json')
const writerFile = (paths: Root, pid: number) => path.join(paths.root, `writer-${pid}.pid`)
const restorerFile = (paths: Root) => path.join(paths.root, 'restoring.pid')
const WRITER = /^writer-(\d+)\.pid$/

// Whole or not at all, and on the disk with its name before this returns.
export function writeDurably(file: string, word: unknown) {
  const fd = fs.openSync(`${file}.tmp`, 'w', 0o600)
  try {
    fs.writeSync(fd, JSON.stringify(word))
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(`${file}.tmp`, file)
  // The name too: a folder cannot be opened to be synced on Windows, where a rename is written through.
  if (process.platform === 'win32') return
  const dir = fs.openSync(path.dirname(file), 'r')
  try {
    fs.fsyncSync(dir)
  } finally {
    fs.closeSync(dir)
  }
}

// null: there is none. 'unreadable': there is one that cannot be read.
export function readWord<T>(file: string): T | null | 'unreadable' {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'
  }
  try {
    const word = JSON.parse(text) as T | null
    return word && typeof word === 'object' ? word : 'unreadable'
  } catch {
    return 'unreadable'
  }
}

// The new version's start, first: it knows switch `id`, which the updater `by` waits on.
export function recordSeen(paths: Root, id: string, by: { pid: number; started: string | null }) {
  writeDurably(seenFile(paths), { switch: id, by: by.pid, started: by.started, at: Date.now() } satisfies Seen)
}

// The switch the new version recorded, when it did and the record can be read.
export function seenSwitch(paths: Root): string | null {
  const seen = readWord<Seen>(seenFile(paths))
  return seen && seen !== 'unreadable' && typeof seen.switch === 'string' ? seen.switch : null
}

// Whether a hub opened its port since the switch was recorded. Anything but a plain "no file" is yes.
export function portOpened(paths: Root) {
  try {
    fs.lstatSync(openedFile(paths))
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

// The hub, right before it opens its port. Throws when it cannot say so: it then must not open it.
export function portOpening(paths: Root) {
  const seen = readWord<Seen>(seenFile(paths))
  if (!seen) return
  writeDurably(openedFile(paths), { switch: seen === 'unreadable' ? null : seen.switch, pid: process.pid, at: Date.now() })
}

// The updater, before a switch and when it is over.
export function endSwitch(paths: Root) {
  for (const file of [seenFile(paths), openedFile(paths)]) fs.rmSync(file, { force: true })
}

// The start that puts the databases back: no command writes them from here until the returned
// release. Throws when it cannot say so.
export function holdRestorer(paths: Root): () => void {
  writeDurably(restorerFile(paths), thisProcess())
  return () => fs.rmSync(restorerFile(paths), { force: true })
}

// Whether a start that puts the databases back holds them (one that cannot be read does).
function restorerHolds(paths: Root) {
  const word = readWord<{ pid: number; started: string | null }>(restorerFile(paths))
  if (!word) return false
  return word === 'unreadable' || stillRuns(word)
}

// Whether a switch is recorded for an updater that still runs (or that cannot be told apart).
function switchUnderway(paths: Root) {
  const seen = readWord<Seen>(seenFile(paths))
  if (!seen) return false
  return seen === 'unreadable' || stillRuns({ pid: seen.by, started: seen.started })
}

// The other vocorum commands that have the databases open to write.
export function outsideWriters(paths: Root): number[] {
  let names: string[]
  try {
    names = fs.readdirSync(paths.root)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    if (!WRITER.test(name)) return []
    const word = readWord<{ pid: number; started: string | null }>(path.join(paths.root, name))
    // One that cannot be read is taken for one that writes.
    if (word === 'unreadable') return [Number(WRITER.exec(name)![1])]
    return word && stillRuns(word) ? [word.pid] : []
  })
}

const held = new Map<string, number>()

// A vocorum command that is not the hub, before it opens the hub's databases to write: it says so,
// then looks for a switch, and is refused during one. Returns what to call once it closed them.
export function outsideWriter(paths: Root): () => void {
  if (folderOwner(paths)?.self) return () => {}
  if (!fs.existsSync(paths.root)) return () => {}
  const file = writerFile(paths, process.pid)
  if (!held.has(file)) writeDurably(file, thisProcess())
  held.set(file, (held.get(file) ?? 0) + 1)
  let released = false
  const release = () => {
    if (released) return
    released = true
    const left = (held.get(file) ?? 1) - 1
    if (left > 0) return void held.set(file, left)
    held.delete(file)
    fs.rmSync(file, { force: true })
  }
  if (switchUnderway(paths) || restorerHolds(paths)) {
    release()
    throw new Error('An update is switching the hub to a new version right now. Try again in a few minutes.')
  }
  return release
}
