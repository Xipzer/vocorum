// What works for a hub's folder beside the hub: jobs begun in the background (detach in discord/local.ts), and an update.
// Read by a computer that was added too (leave.ts), which has Node.js alone: nothing here needs a package.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import { stillRuns } from './folder-owner.ts'
import { readJson, writeJson } from './whole-file.ts'

export const lockFile = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'update.lock')
// Whether an updater works on this hub now: what else changes its version or restarts it waits.
export function updating(paths: Pick<HubPaths, 'root'>): boolean {
  try {
    const holder = JSON.parse(fs.readFileSync(lockFile(paths), 'utf8')) as number | { pid: number; started: string | null }
    return stillRuns(typeof holder === 'number' ? { pid: holder, started: null } : holder)
  } catch {
    return false
  }
}

export type Job = { name: string; unit: string | null; pid: number | null; /** When that process started, as folder-owner.ts tells it. */ mark?: string | null; log: string; started: string }

export function recordJob(paths: HubPaths, job: Job) {
  const file = path.join(paths.root, 'jobs.json')
  writeJson(file, [...readJson<Job[]>(file, []).filter((j) => j.name !== job.name), job])
}

// Background jobs and whether they still run; a stopped one shows its last log line.
export async function jobs(paths: HubPaths): Promise<Array<Job & { running: boolean; last: string }>> {
  const { spawnSync } = await import('node:child_process')
  return readJson<Job[]>(path.join(paths.root, 'jobs.json'), []).map((job) => {
    let running = false
    if (job.unit) running = spawnSync('systemctl', ['--user', 'is-active', job.unit], { encoding: 'utf8' }).stdout.trim() === 'active'
    else running = stillRuns({ pid: job.pid, started: job.mark ?? null })
    const lines = fs.existsSync(job.log) ? fs.readFileSync(job.log, 'utf8').trim().split('\n') : []
    return { ...job, running, last: lines.at(-1) ?? '' }
  })
}

/** Those that work now, but for the one this runs in, and whatever has the number of one that ended long ago. */
async function working(paths: HubPaths): Promise<Job[]> {
  const mine = process.platform === 'linux' ? (() => { try { return fs.readFileSync('/proc/self/cgroup', 'utf8') } catch { return '' } })() : ''
  const { commandOf } = await import('./discord/theirs.ts')
  const found: Job[] = [], booted = Date.now() - os.uptime() * 1000
  for (const job of await jobs(paths)) {
    // What was begun is bin/vocorum.js, and this its child.
    if (!job.running || job.pid === process.pid || job.pid === process.ppid || (job.unit && mine.includes(`/${job.unit}.service`))) continue
    // Windows does not tell when a process started: one from before the computer did is over.
    if (job.pid && !job.mark && Date.parse(job.started) < booted) continue
    if (job.pid && !(await commandOf(job.pid)).command?.some((part) => /[\\/]vocorum\.js$/.test(part))) continue
    found.push(job)
  }
  return found
}
export const workingJobs = async (paths: HubPaths) => (await working(paths)).map((job) => job.name)

/** Ends what still works for this folder in the background, with all it started, and waits for its end: a folder that is moved
 *  aside or deleted under it would be written into again, and one put in its place taken for its own. An update is such a job
 *  too, and has stopped the hub for a while: cut off there, neither version would run. */
export async function endJobs(paths: HubPaths): Promise<void> {
  if (updating(paths)) throw new Error('Vocorum is being updated. Try again when that is done.')
  const { execFile } = await import('node:child_process')
  const run = (cmd: string, args: string[]) => new Promise<void>((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 120_000 }, () => resolve()))
  await Promise.all((await working(paths)).map(async (job) => {
    if (job.unit) return run('systemctl', ['--user', 'stop', job.unit])
    const pid = job.pid!, ends = async (tries: number) => { for (let i = 0; i < tries; i++) { if (!stillRuns({ pid, started: job.mark ?? null })) return true; await new Promise((resolve) => setTimeout(resolve, 200)) } return false }
    if (process.platform === 'win32') await run('taskkill', ['/PID', String(pid), '/T', '/F'])
    // It leads a group of its own (detach), in which its downloads are.
    else for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      try { process.kill(-pid, signal) } catch { /* it just ended */ }
      if (await ends(50)) break
    }
    await ends(25)
  }))
}
