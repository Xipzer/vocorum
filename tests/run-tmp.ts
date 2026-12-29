// Every run of the tests has a temporary folder of its own, for all it starts: hubs, browsers, what those start.
// Browsers leave files there that no test knows of (WebKit writes each blob for IndexedDB to one, and leaves it when
// the store refuses it). It goes with the run; one of a run that was killed goes when the next begins.
// Taken in vitest.config.ts, before the first worker starts: they inherit it. A hub of the tests or a demo that is started by
// hand takes one too: ninety-three killed ones had left theirs within a day.
import { execFileSync } from 'node:child_process'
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
  const gone = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  // What ran in a room (src/room) may have taken its own rights away.
  try { gone() } catch { try { execFileSync('chmod', ['-R', 'u+rwX', dir], { stdio: 'ignore' }); gone() } catch { /* The next run tries again. */ } }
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

// In memory where there is room for it, unless the caller named a folder. A hub flushes each write, and nobody needs a
// test's after it: on the disk these flushes were most of a run's time, and stood in the way of all else that writes there.
const MEMORY = '/dev/shm', ROOM = 8 * 2 ** 30
export function inMemory(mounts = '/proc/mounts', memory = '/proc/meminfo') {
  if (process.platform !== 'linux' || ['TMPDIR', 'TMP', 'TEMP'].some((name) => process.env[name])) return null
  try {
    const mount = fs.readFileSync(mounts, 'utf8').split('\n').map((line) => line.split(' ')).findLast((m) => m[1] === MEMORY)
    // Tests run programs from there. A container has 64 MB of it.
    if (mount?.[2] !== 'tmpfs' || mount[3]!.split(',').includes('noexec')) return null
    const { bavail, bsize } = fs.statfsSync(MEMORY), free = Number(/^MemAvailable: +(\d+)/m.exec(fs.readFileSync(memory, 'utf8'))![1]) * 1024
    fs.accessSync(MEMORY, fs.constants.W_OK)
    return Math.min(bavail * bsize, free) >= ROOM ? MEMORY : null
  } catch { return null }
}

export function ownTmp() {
  const memory = inMemory(), base = memory ?? os.tmpdir(), dir = path.join(base, `${PREFIX}${space()}-${process.pid}-${startOf(process.pid)}`)
  // Inside a run already: a worker, or the config read again (watch mode).
  if (path.basename(os.tmpdir()).startsWith(PREFIX)) return
  // Closed rooms lie on the disk, each hub's with a copy of Node: too much for memory.
  const disk = '/var/tmp', rooms = fs.existsSync(disk) ? path.join(disk, path.basename(dir)) : null
  for (const at of new Set([base, os.tmpdir(), ...(rooms ? [disk] : [])])) sweepRuns(at)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (rooms) { fs.mkdirSync(rooms, { recursive: true, mode: 0o700 }); process.env['VOCORUM_ROOMS'] = rooms; process.on('exit', () => remove(rooms)) }
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = dir
  process.on('exit', () => remove(dir))
}
