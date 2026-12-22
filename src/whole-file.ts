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
  // Always this name: what a computer that stopped left under it, the next write takes over.
  const temp = `${file}.tmp`
  try {
    const fd = fs.openSync(temp, 'w', 0o600)
    try {
      fs.writeFileSync(fd, data)
      if (!made) fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  if (!made) flushNames(path.dirname(file))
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

/** Every file in it, which other programs wrote, is on the disk: before the folder gets the name that says it is whole. */
export async function flushTree(dir: string): Promise<void> {
  // All at once (syncfs): for the 30,000 files of a downloaded Kimaki under a second, one by one minutes.
  if (process.platform === 'linux' && await promisify(execFile)('sync', ['-f', dir]).then(() => true, () => false)) return
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name)
    if (entry.isDirectory()) await flushTree(at)
    else if (entry.isFile()) {
      const file = await fs.promises.open(at, process.platform === 'win32' ? 'r+' : 'r')
      try { await file.sync() } finally { await file.close() }
    }
  }
  flushNames(dir)
}
