// Which process has a hub folder: the hub that runs from it, or a restore that is putting a hub
// there. Its owner.pid says so from the first thing a start does to the end of a clean stop. The
// port alone does not: it stays closed for a while during a start (from the databases until the hub
// knows its bots), and a hub there must not have its folder moved aside or a second hub opening its
// databases. A file a crash left holds nothing: its process is gone, or its pid has since been
// given to another process (told apart by when the process started). Never part of a backup
// (backup.ts skips *.pid).

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { HubPaths } from './config.ts'

export type Owner = { pid: number; started: string | null; what: 'hub' | 'restore'; at: string }

export const OWNER_FILE = 'owner.pid'
const ownerFile = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, OWNER_FILE)

// When a process started, as the system tells it: 'gone' when there is no such process, null when
// that cannot be read here (Windows). Linux: clock ticks after boot, with the boot. Elsewhere: ps.
function startOf(pid: number): string | null | 'gone' {
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      // The process name, in parentheses, may hold spaces: the fields after it count from its end.
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
      return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${ticks}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && fs.existsSync('/proc/self/stat')) return 'gone'
    }
  }
  if (process.platform === 'win32') return null
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || 'gone'
  } catch (error) {
    // ps ran and found no such process.
    return typeof (error as { status?: unknown }).status === 'number' ? 'gone' : null
  }
}

/** When another process started, for stillRuns later. */
export const startedAt = (pid: number): string | null => { const at = startOf(pid); return at === 'gone' ? null : at }

let mine: Owner['started'] | undefined
function myStart() {
  if (mine === undefined) {
    const started = startOf(process.pid)
    mine = started === 'gone' ? null : started
  }
  return mine
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// This process as another one can tell it apart from a later process given the same pid.
export const thisProcess = () => ({ pid: process.pid, started: myStart() })

// Whether a process named by its pid and start time (thisProcess) still runs. When either start
// time is unknown, a living pid is taken for it.
export const stillRuns = (named: { pid: unknown; started?: unknown }) =>
  Number.isInteger(named.pid) && (named.pid as number) > 0 && (named.started === null || typeof named.started === 'string') && living(named as Owner)

// The file of a process started in the background: its pid, and when it started, so that after a
// reboot another process given the same pid is not taken for it. One written before that has the pid only.
export function writePid(file: string, pid: number) {
  const started = startOf(pid)
  fs.writeFileSync(file, started && started !== 'gone' ? `${pid}\n${started}\n` : String(pid), { mode: 0o600 })
}

export function runningPid(file: string): number | null {
  const [first, started] = (read(file) ?? '').split('\n')
  const pid = Number(first)
  return stillRuns({ pid, started: started || null }) ? pid : null
}

function parse(text: string): Owner | null {
  try {
    const owner = JSON.parse(text) as Owner
    return Number.isInteger(owner?.pid) && owner.pid > 0 ? owner : null
  } catch {
    return null
  }
}

// Whether the process the file names is still the one that wrote it.
function living(owner: Owner) {
  if (owner.pid === process.pid) return owner.started === myStart()
  const started = startOf(owner.pid)
  if (started === 'gone') return false
  // Where the start time cannot be read, a living pid is taken for the owner: kept a folder too long
  // is a refusal a person can clear, moved aside under a hub is lost data.
  if (started === null || owner.started === null) return alive(owner.pid)
  return started === owner.started
}

function read(file: string) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// The process that has this folder, when it lives (this one included).
export function folderOwner(paths: Pick<HubPaths, 'root'>): (Owner & { self: boolean }) | null {
  const text = read(ownerFile(paths))
  const owner = text === null ? null : parse(text)
  return owner && living(owner) ? { ...owner, self: owner.pid === process.pid } : null
}

// Takes the folder for this process. Returns null when it has it (taking it again for the same
// thing is a no-op), or the living owner that has it. A file a crash left is replaced.
export function claimFolder(paths: Pick<HubPaths, 'root'>, what: Owner['what'] = 'hub'): Owner | null {
  const file = ownerFile(paths)
  const me: Owner = { pid: process.pid, started: myStart(), what, at: new Date().toISOString() }
  for (let attempt = 0; attempt < 10; attempt++) {
    // Written whole under a name of its own, then linked in: the link fails when a file is there,
    // so of two processes that take the folder at once one does, and no one reads half a file.
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify(me), { mode: 0o600 })
    try {
      fs.linkSync(temp, file)
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      fs.rmSync(temp, { force: true })
    }
    const text = read(file)
    if (text === null) continue
    const owner = parse(text)
    if (owner && living(owner)) {
      if (owner.pid === process.pid && owner.what === what) return null
      return owner
    }
    // Left by a crash. Set aside under a name of its own first: when another process replaced it
    // in the meantime, its file is put back and it keeps the folder.
    const aside = `${file}.${process.pid}.stale`
    try {
      fs.renameSync(file, aside)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    try {
      if (read(aside) !== text) fs.linkSync(aside, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      fs.rmSync(aside, { force: true })
    }
  }
  throw new Error(`${file} keeps changing: another process is taking this folder too. Try again.`)
}

// For a hub's start: takes the folder, or says who has it.
export function holdFolder(paths: Pick<HubPaths, 'root'>) {
  const owner = claimFolder(paths, 'hub')
  if (!owner) return
  if (owner.what === 'restore') throw new Error(`A restore is putting a hub into ${paths.root} (pid ${owner.pid}). Start it once the restore is done.`)
  throw new Error(`A hub is already running from ${paths.root} (pid ${owner.pid}). One folder holds one hub: stop that one first, or give this one a folder of its own (VOCORUM_DIR).`)
}

// Gives the folder up, when this process has it for this.
export function releaseFolder(paths: Pick<HubPaths, 'root'>, what: Owner['what'] = 'hub') {
  const file = ownerFile(paths)
  const text = read(file)
  const owner = text === null ? null : parse(text)
  if (owner && owner.pid === process.pid && owner.started === myStart() && owner.what === what) fs.rmSync(file, { force: true })
}
