// Every file the hub writes in its own folder and may write again: whole or not at all, and on the
// disk with its name before this returns. Written beside its name and renamed, never in place, so a
// full disk or a computer that stops leaves the earlier file as it was.

import fs from 'node:fs'
import path from 'node:path'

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
  // The name too: a folder cannot be opened to be synced on Windows, where a rename is written through.
  if (made || process.platform === 'win32') return
  const dir = fs.openSync(path.dirname(file), 'r')
  try {
    fs.fsyncSync(dir)
  } finally {
    fs.closeSync(dir)
  }
}
