// Talk from the app (Setup and health; the first steps): which strength runs on the hub's computer, what each would
// cost there and why one cannot run, and the owner's choice. Setting up is a job of its own (vocorum talk setup), so
// a closed page or a restarted hub does not stop it; talk-setup.json says how far it is, and a second try goes on.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from './auth.ts'
import type { HubConfig, HubPaths } from './config.ts'
import { BEST_COST, bestObstacle, card } from './talk-best.ts'
import { COST, hasOwnBot, lacking, roomForBest, runsBest, standsIn, talkObstacles, talkPaths, talkReadiness, talkSetup, talkStatus, type TalkStrength } from './talk-setup.ts'
import { writeWhole } from './whole-file.ts'

export const TALK_SETUP_FEATURE = 'talk-setup'
export type TalkSetupState = {
  state: 'none' | 'loading' | 'on' | 'failed'
  /** What runs, or is on its way. Light where it stands in for Best. */
  strength: TalkStrength | null
  percent?: number
  why?: string
  options: Array<{ id: TalkStrength; recommended: boolean; off: string | null; download_gb: number; memory_gb: number }>
}

const run = promisify(execFile)
const cli = path.resolve(import.meta.dirname, '../bin/vocorum.js')
type Progress = { strength: TalkStrength; at: string; pid?: number; percent?: number; failed?: string }
const progressFile = (paths: HubPaths) => path.join(paths.root, 'talk-setup.json')
const readProgress = (paths: HubPaths): Progress | null => {
  try { return JSON.parse(fs.readFileSync(progressFile(paths), 'utf8')) as Progress } catch { return null }
}
const STILL_MS = 5 * 60_000
/** Someone is at it now: it says so at least every minute, except while the packages come. */
function going(progress: Progress | null): boolean {
  if (!progress || progress.failed) return false
  const age = Date.now() - Date.parse(progress.at)
  if (!progress.pid) return age < 30_000
  try {
    process.kill(progress.pid, 0)
    return age < 3 * STILL_MS
  } catch {
    return false
  }
}

/** The job: `vocorum talk setup --yes --for-app`. */
export async function talkSetupJob(config: HubConfig, paths: HubPaths, strength: TalkStrength): Promise<void> {
  const say = (next: Partial<Progress>) => writeWhole(progressFile(paths), JSON.stringify({ strength, at: new Date().toISOString(), pid: process.pid, ...next } satisfies Progress))
  let percent = 0
  say({ percent })
  const alive = setInterval(() => say({ percent }), 20_000)
  try {
    await talkSetup(config, paths, {
      strength,
      agree: async () => true,
      say: (line) => console.log(line),
      // The rest is its start and the trial.
      got: (share) => { if (Math.floor(share * 95) > percent) say({ percent: (percent = Math.min(95, Math.floor(share * 95))) }) },
    })
    clearInterval(alive)
    fs.rmSync(progressFile(paths), { force: true })
  } catch (error) {
    clearInterval(alive)
    say({ failed: (error as Error).message })
    throw error
  }
}

let looked: { at: number; card: ReturnType<typeof card> } | null = null
/** The card changes seldom, and its driver's tool takes its time. */
const theCard = () => (looked && Date.now() - looked.at < 20_000 ? looked : (looked = { at: Date.now(), card: card() })).card

export async function talkChoice(paths: HubPaths): Promise<TalkSetupState> {
  const at = talkPaths(paths)
  const { bavail, bsize } = fs.statfsSync(paths.root)
  const free = bavail * bsize
  const progress = readProgress(paths)
  const loading = going(progress)
  const status = await talkStatus(paths)
  const byHand = !status.set_up && !loading && (await hasOwnBot(paths))
  const general = byHand ? 'Talk was set up by hand on this hub.' : (talkObstacles(lacking(at, 'light') ? { free } : {}).join(' ') || null)
  const off = { light: general, best: general ?? bestObstacle(await theCard(), runsBest(at) || (loading && progress?.strength === 'best')) ?? (loading ? null : roomForBest(at, free)) }
  const option = (id: TalkStrength, memory_gb: number) => ({ id, recommended: off[id] === null && (id === 'best' || off.best !== null), off: off[id], download_gb: Math.round(lacking(at, id) / 1e8) / 10, memory_gb })
  const options = [option('best', BEST_COST.cardGb), option('light', COST.memoryGb)]
  if (loading) return { state: 'loading', strength: progress!.strength, percent: progress!.percent ?? 0, options }
  if (byHand) return { state: 'on', strength: null, why: 'On, with a Talk bot that was set up by hand.', options }
  const strength = status.set_up ? (standsIn(at) ? 'light' : status.strength) : null
  if (progress) return { state: 'failed', strength, why: progress.failed ?? 'It was broken off. Choose it again: it goes on where it stopped.', options }
  if (!status.set_up) return { state: 'none', strength: null, options }
  if (!status.running) return { state: 'failed', strength, why: status.problem ?? 'It stopped. Choose it again to start it.', options }
  return { state: 'on', strength, ...(status.ready ? status.slow && { why: status.slow } : { why: 'On, and starting.' }), options }
}

async function stop(paths: HubPaths) {
  const progress = readProgress(paths)
  if (progress?.pid && going(progress)) {
    process.kill(progress.pid)
    for (let i = 0; i < 50 && going(readProgress(paths)); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  fs.rmSync(progressFile(paths), { force: true })
}

export async function chooseTalk(paths: HubPaths, to: TalkStrength | 'none'): Promise<TalkSetupState> {
  const now = await talkChoice(paths)
  if (to === 'none') {
    await stop(paths)
    if (now.state !== 'none') await run(process.execPath, [cli, 'talk', 'remove', '--json'], { env: { ...process.env, VOCORUM_DIR: paths.root }, timeout: 60_000 })
    return talkChoice(paths)
  }
  const { off } = now.options.find((o) => o.id === to)!
  if (off) throw new HttpError(409, off)
  if (now.state === 'loading' && now.strength === to) return now
  await stop(paths)
  // The page shows it at once.
  writeWhole(progressFile(paths), JSON.stringify({ strength: to, at: new Date().toISOString(), percent: 0 } satisfies Progress))
  const { detach } = await import('./discord/local.ts')
  const { serviceManager } = await import('./platform.ts')
  // Without a service manager the job starts Talk itself, so it must not be a unit that ends with it.
  await detach(paths, 'talk-setup', ['talk', 'setup', '--for-app', `--${to}`], { cli, unit: (await serviceManager()) !== null })
  return talkChoice(paths)
}
