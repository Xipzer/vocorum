// Every run of the tests has a temporary folder of its own, for all it starts: hubs, browsers, what those start.
// Browsers leave files there that no test knows of (WebKit writes each blob for IndexedDB to one, and leaves it when
// the store refuses it). It goes with the run; one of a run that was killed goes when the next begins.
// Taken in vitest.config.ts, before the first worker starts: they inherit it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PREFIX = 'vocorum-run-'
const DAY = 86_400_000

// A process, so that a later one with the same number is not taken for it, and where its number counts: a sandbox
// that shares this folder has numbers of its own.
export const startOf = (pid: number | string) => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()!.split(' ')[19]! } catch { return '0' }
}
export const space = () => {
  try { return /\d+/.exec(fs.readlinkSync('/proc/self/ns/pid'))![0] } catch { return '0' }
}
export const alive = (pid: number, start: string) => {
  try { process.kill(pid, 0) } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
  return startOf(pid) === start
}
const remove = (dir: string) => {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* The next run tries again. */ }
}

/** Removes the folders of runs that are over. One of another sandbox cannot be asked: it goes after a day. */
export function sweepRuns(base: string, now = Date.now()) {
  for (const name of fs.readdirSync(base)) {
    const m = new RegExp(`^${PREFIX}(\\d+)-(\\d+)-(\\d+)$`).exec(name)
    if (!m) continue
    const dir = path.join(base, name)
    try {
      if (m[1] === space() ? !alive(Number(m[2]), m[3]!) : now - fs.statSync(dir).mtimeMs > DAY) remove(dir)
    } catch { /* Another run was first. */ }
  }
}

export function ownTmp() {
  const base = os.tmpdir(), dir = path.join(base, `${PREFIX}${space()}-${process.pid}-${startOf(process.pid)}`)
  // The config is read again in the same process (watch mode).
  if (path.basename(base) === path.basename(dir)) return
  sweepRuns(base)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = dir
  process.on('exit', () => remove(dir))
}
