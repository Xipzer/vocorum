// Kimaki's own database may be looked into only once its first start has made it: from then on it is in WAL mode, where
// who reads never stops who writes. Before that a reader holds the very lock its tables need, Kimaki waits for no lock
// there and ends with "database is locked", and a computer without a service manager had no agent.

import fs from 'node:fs'

/** Read from the file's head (bytes 18 and 19: 2 is WAL), as opening the database would take that lock. */
export function kimakiDbMade(file: string): boolean {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(20)
    return fs.readSync(fd, head, 0, 20, 0) === 20 && head[18] === 2 && head[19] === 2
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
