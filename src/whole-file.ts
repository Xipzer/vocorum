// Every file the hub writes in its own folder and may write again: whole or not at all, and on the
// disk with its name before this returns. Written beside its name and renamed, never in place, so a
// full disk or a computer that stops leaves the earlier file as it was.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

// `made`: what the hub makes again by itself soon (a device's timings, a list of models). It is not
// waited for until it is on the disk, which takes the hub's one thread several milliseconds.
export function writeWhole(file: string, data: string | Uint8Array, { made = false } = {}) {
  // A name of this process's own: an updater and the hub it just started write the same file at the same moment.
  const temp = `${file}.${process.pid}.tmp`
  try {
    const fd = fs.openSync(temp, 'w', 0o600)
    try {
      fs.writeFileSync(fd, data)
      if (!made) fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temp, file)
    if (!swept.has(file)) sweep(file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  if (!made) flushNames(path.dirname(file))
}

// What a computer that stopped in the middle of a write left beside the file, once per file: under the name of a process
// that is no more, or under the one name all of them had before. It can hold what the file held, a key too.
const swept = new Set<string>()
function sweep(file: string) {
  swept.add(file)
  const name = path.basename(file)
  for (const left of fs.readdirSync(path.dirname(file))) {
    if (!left.startsWith(`${name}.`) || !left.endsWith('.tmp')) continue
    const pid = left.slice(name.length + 1, -4)
    if (left !== `${name}.tmp` && (!/^\d+$/.test(pid) || alive(Number(pid)))) continue
    fs.rmSync(path.join(path.dirname(file), left), { force: true })
  }
}
function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** What was renamed or removed in this folder is on the disk. It cannot be opened for that on Windows, where a rename is written through. */
export function flushNames(dir: string) {
  if (process.platform === 'win32') return
  const fd = fs.openSync(dir, 'r')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** To another name, on the disk before this returns. Windows keeps a file or folder in its place for a moment after the last program that used it has ended. */
export async function move(from: string, to: string): Promise<void> {
  for (let left = 40; ; left--) {
    try {
      fs.renameSync(from, to)
      return flushNames(path.dirname(to))
    } catch (error) {
      if (left === 0 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/**
 * Every file in it, which other programs wrote, is on the disk: before the folder gets the name that says it is whole.
 * `at`: called with the share done where that takes a while. `signal`: stops it.
 */
export async function flushTree(dir: string, { at = () => {}, signal }: { at?: (share: number) => void; signal?: AbortSignal } = {}): Promise<void> {
  // All at once (syncfs): for the 30,000 files of a downloaded Kimaki under a second, one by one minutes.
  if (process.platform === 'linux' && await promisify(execFile)('sync', ['-f', dir]).then(() => true, () => false)) return
  const all = (await fs.promises.readdir(dir, { withFileTypes: true, recursive: true })).map((entry) => ({ entry, file: path.join(entry.parentPath, entry.name) }))
  const files = all.filter(({ entry }) => entry.isFile())
  let next = 0, done = 0
  // Several together share one write of the disk's journal.
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < files.length) {
      signal?.throwIfAborted()
      const file = await fs.promises.open(files[next++]!.file, process.platform === 'win32' ? 'r+' : 'r')
      try { await file.sync() } finally { await file.close() }
      at(++done / files.length)
    }
  }))
  for (const { entry, file } of all) if (entry.isDirectory()) flushNames(file)
  flushNames(dir)
}
