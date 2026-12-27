// An update runs in a process of its own (a unit where there is systemd), whoever asked for it: the app, a person in a
// terminal, an agent whose shell ends, a connection that drops. Whoever asked only follows it, and asked while one
// runs, follows that one.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, readSecret, type HubPaths } from './config.ts'
import { detach, jobs } from './discord/local.ts'
import { keptByService } from './setup.ts'
import { lastRun, updating, type Run } from './updates.ts'

const JOB = 'updater'
const logFile = (paths: HubPaths) => path.join(paths.root, `${JOB}.log`)

/** The flag of the process that does the work itself. */
export const APART = 'apart'

// A hub run as a service is restarted by its service manager, so the updater needs a unit of its own to outlive it. A
// hub run in the background, or stopped, is started by the updater itself, and would end with that unit.
export const startUpdater = async (paths: HubPaths, repo: string) =>
  detach(paths, JOB, ['update', '--yes', `--${APART}`], { cli: path.join(repo, 'bin/vocorum.js'), unit: await keptByService(paths) })

/** In the updater, first: a laptop left alone goes to sleep in the middle of it otherwise. */
export function staysAwake(platform = process.platform) {
  if (platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref()
}

/** The hub hears that an update runs which it did not start, so his devices show it. One from before this answers nothing. */
export async function tellHub(paths: HubPaths) {
  const config = loadConfig(paths)
  if (!config) return
  const res = await fetch(`http://127.0.0.1:${config.port}/admin/update`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)
  await res?.arrayBuffer().catch(() => null)
}

/** Says what the updater says until it has ended, and gives back its run: null when it began none. `start`: begins it; without, one runs. */
export async function follow(paths: HubPaths, { since, log, everyMs = 500 }: { /** Wall time, ms. */ since: number; log: (line: string) => void; everyMs?: number }, start?: () => Promise<unknown>): Promise<Run | null> {
  const file = logFile(paths)
  let at = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0
  const tell = (all: boolean) => {
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0
    if (size <= at) return
    const fd = fs.openSync(file, 'r'), said = Buffer.alloc(size - at)
    try { fs.readSync(fd, said, 0, said.length, at) } finally { fs.closeSync(fd) }
    const whole = all ? said.length : said.lastIndexOf(10) + 1
    at += whole
    for (const line of said.toString('utf8', 0, whole).trimEnd().split('\n')) if (whole) log(line)
  }
  await start?.()
  // Once it had the lock, that alone says it: the process of an old job may be another program by now.
  for (let had = start === undefined; ;) {
    const has = updating(paths)
    had ||= has
    if (!has && (had || !(await jobs(paths)).some((job) => job.name === JOB && job.running))) break
    tell(false)
    await new Promise((resolve) => setTimeout(resolve, everyMs))
  }
  tell(true)
  const run = lastRun(paths)
  return run && run.started_at >= since ? run : null
}
