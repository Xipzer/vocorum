// A disk without room. The hub goes on reading and answering then, and nothing can be saved: whoever
// tries is told so, and Setup and health and `vocorum doctor` say it before it comes to that.

import fs from 'node:fs'

export const FULL = 'The disk of the hub’s computer is full. Free some space there, then try again.'
/** Under this the owner is told. */
export const LOW_MB = 1000
/** Under this it is a matter of hours. */
export const LEAST_MB = 200

export function freeMb(dir: string): number {
  const { bavail, bsize } = fs.statfsSync(dir)
  return Math.floor((bavail * bsize) / 1e6)
}

/** Whether something failed because the disk is full: the file system says so, or SQLite does, itself or under Prisma's words. */
export function diskFull(error: unknown): boolean {
  for (let e = error, i = 0; e instanceof Error && i < 6; e = e.cause, i++) {
    const { code, errcode } = e as { code?: unknown; errcode?: unknown }
    if (code === 'ENOSPC' || code === 'SQLITE_FULL' || (typeof errcode === 'number' && (errcode & 0xff) === 13) || /database or disk is full|ENOSPC/.test(e.message)) return true
  }
  return false
}
