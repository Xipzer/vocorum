// Talk from the app (Setup and health; the first steps): which strength runs on the hub's computer, what each would
// cost there and why one cannot run, and the owner's choice. Setting up is a job of its own (vocorum talk setup), so
// a closed page or a restarted hub does not stop it; talk-setup.json says how far it is, and a second try goes on.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from './auth.ts'
import { type HubConfig, hubPaths, type HubPaths } from './config.ts'
import { whyNot } from './fetch-words.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { carried, keptOn, WAITS, waited, whyWaits, worthIt, type Kept, type Waits } from './goes-on.ts'
import { notWanted } from './not-wanted.ts'
import { WINDOWS } from './platform.ts'
import { BEST_COST, bestObstacle, card } from './talk-best.ts'
import { chooseVoice, COST, hasOwnBot, lacking, roomFor, roomForBest, runsBest, standsIn, talkObstacles, talkPaths, talkReadiness, talkSetup, talkStatus, type TalkStrength, voiceNow } from './talk-setup.ts'
import { VOICES } from './talk/voices.ts'
import { writeWhole } from './whole-file.ts'

export const TALK_SETUP_FEATURE = 'talk-setup'
export type TalkSetupState = {
  state: 'none' | 'loading' | 'on' | 'failed'
  /** What runs, or is on its way. Light where it stands in for Best. */
  strength: TalkStrength | null
  percent?: number
  why?: string
  /** It goes on by itself (goes-on.ts), and what for it waits. */
  waits?: Waits
  /** Its Talk was set up by hand: its strength is not chosen here. */
  by_hand?: true
  /** He turned it off himself: not among what is not on yet (extras.ts). */
  unwanted?: true
  /** The voice he hears (talk/voices.ts), where one can be chosen. */
  voice?: string
  options: Array<{ id: TalkStrength; recommended: boolean; off: string | null; download_gb: number; memory_gb: number; card_gb?: number }>
}

const run = promisify(execFile)
const cli = path.resolve(import.meta.dirname, '../bin/vocorum.js')
/** `id`: this one choice. The job that carries it out has it too, and ends once it is not the one here any more. */
type Progress = { id: string; strength: TalkStrength; at: string; pid?: number; started?: string | null; percent?: number; failed?: string; waits?: Waits } & Kept
const progressFile = (paths: HubPaths) => path.join(paths.root, 'talk-setup.json')
const readProgress = (paths: HubPaths): Progress | null => {
  try { return JSON.parse(fs.readFileSync(progressFile(paths), 'utf8')) as Progress } catch { return null }
}
const LONGEST_SILENCE_MS = 15 * 60_000
/** Someone is at it now. How long it said nothing counts only where it is not known when its process started. */
function going(progress: Progress | null): boolean {
  if (!progress || progress.failed) return false
  const age = Date.now() - Date.parse(progress.at)
  return progress.pid ? stillRuns({ pid: progress.pid, started: progress.started ?? null }) && (progress.started != null || age < LONGEST_SILENCE_MS) : age < 30_000
}

/** A setup from the app is at work. */
export const settingUp = (paths: HubPaths) => going(readProgress(paths))

/** The job: `vocorum talk setup --for-app <id>`. */
export async function talkSetupJob(config: HubConfig, paths: HubPaths, strength: TalkStrength, id: string): Promise<void> {
  const say = (next: Partial<Progress>) => {
    // Chosen anew or turned off meanwhile. What this one still runs (npm, a download) ends with it.
    const now = readProgress(paths)
    if (now?.id !== id) {
      console.log('Another choice was made: this one ends.')
      if (!WINDOWS) void endGroup(process.pid)
      process.exit(0)
    }
    writeWhole(progressFile(paths), JSON.stringify({ ...carried(now), id, strength, at: new Date().toISOString(), ...thisProcess(), ...next } satisfies Progress))
  }
  // One that goes on starts where it stood.
  let percent = readProgress(paths)?.percent ?? 0
  say({ percent })
  const alive = setInterval(() => say({ percent }), 20_000)
  try {
    await talkSetup(config, paths, {
      strength,
      agree: async () => true, // He was asked in the app, with the licences.
      say: (line) => (say({ percent }), console.log(line)),
      // The rest is its start and the trial.
      got: (share) => { if (Math.floor(share * 95) > percent) say({ percent: (percent = Math.min(95, Math.floor(share * 95))) }) },
    })
    clearInterval(alive)
    say({ percent: 100 })
    fs.rmSync(progressFile(paths), { force: true })
  } catch (error) {
    clearInterval(alive)
    const waits = whyWaits(error)
    say({ percent, failed: whyNot(error), ...(waits && { waits }) })
    throw error
  }
}

/** A job is the first of its group (detach). Windows has no groups, but knows who started whom. */
async function endGroup(pid: number) {
  if (WINDOWS) return void (await run('taskkill', ['/PID', String(pid), '/T', '/F']).catch(() => {}))
  try { process.kill(-pid) } catch { /* it leads none, or is gone */ }
}

const BY_HAND = 'Talk was set up by hand on this hub, and is changed there.'
/** Only its voice is chosen here too, where a link of this name in the hub's folder leads to the folder it runs in. */
const byHandPaths = (paths: HubPaths) => talkPaths(hubPaths(path.join(paths.root, 'talk-by-hand')))

let looked: { at: number; card: ReturnType<typeof card> } | null = null
/** The card changes seldom, and its driver's tool takes its time. */
const theCard = () => (looked && Date.now() - looked.at < 20_000 ? looked : (looked = { at: Date.now(), card: card() })).card

type Bots = Parameters<typeof hasOwnBot>[1]

export async function talkChoice(paths: HubPaths, bots: Bots): Promise<TalkSetupState> {
  const at = talkPaths(paths)
  const free = roomFor(paths, at), { bavail, bsize } = fs.statfsSync(paths.root)
  const progress = readProgress(paths)
  const loading = going(progress)
  const status = await talkStatus(paths)
  const byHand = !status.set_up && !loading && (await hasOwnBot(paths, bots))
  // What loads has its room already, or says that it waits for it.
  const lacks = lacking(at, 'light')
  const general = byHand ? BY_HAND : (talkObstacles(lacks && !loading ? { free, lacks } : {}).join(' ') || null)
  const off = { light: general, best: general ?? bestObstacle(await theCard(), runsBest(at) || (loading && progress?.strength === 'best')) ?? (loading ? null : roomForBest(at, free)) }
  const option = (id: TalkStrength, memory: { memory_gb: number; card_gb?: number }) => ({ id, recommended: off[id] === null && (id === 'best' || off.best !== null), off: off[id], download_gb: Math.round(lacking(at, id) / 1e8) / 10, ...memory })
  const byHandAt = byHand ? byHandPaths(paths) : null
  const voice = status.set_up ? voiceNow(at) : byHandAt && fs.existsSync(byHandAt.root) ? voiceNow(byHandAt) : null
  const known = { options: [option('best', { memory_gb: BEST_COST.memoryGb, card_gb: BEST_COST.cardGb }), option('light', { memory_gb: COST.memoryGb })], ...(voice && { voice }) }
  if (loading) return { state: 'loading', strength: progress!.strength, percent: progress!.percent ?? 0, ...known }
  if (byHand) return { state: 'on', strength: null, by_hand: true, why: `On. ${BY_HAND}`, ...known }
  const strength = status.set_up ? (standsIn(at) ? 'light' : status.strength) : null
  // On a disk with no room at all it could not even write down why it stopped.
  const waits = progress?.waits ?? (progress && !progress.failed && bavail * bsize < 50e6 ? 'room' : undefined)
  if (progress && waits) return { state: 'failed', strength: progress.strength, percent: progress.percent ?? 0, why: `${WAITS[waits]}.`, ...waited({ ...progress, waits }), ...known }
  if (progress) {
    const why = progress.failed ?? 'It was broken off. Try again: it goes on where it stopped.'
    // Cut off with the computer: it goes on from there.
    return { state: 'failed', strength: progress.strength, ...(!progress.failed && { percent: progress.percent ?? 0 }), why: status.running && strength === 'light' && progress.strength === 'best' ? `${why} Light goes on meanwhile.` : why, ...known }
  }
  // Its key is here: an update wants other parts than were fetched.
  if (!status.set_up && status.has_key) return { state: 'failed', strength: status.strength, why: 'An update needs new parts for Talk. Choose it again to get them.', ...known }
  if (!status.set_up) return { state: 'none', strength: null, ...(notWanted(paths).has('talk') && { unwanted: true as const }), ...known }
  if (!status.running) return { state: 'failed', strength, why: status.problem ?? 'It stopped. Choose it again to start it.', ...known }
  return { state: 'on', strength, ...(status.ready ? status.slow && { why: status.slow } : { why: 'On, and starting.' }), ...known }
}

async function stop(paths: HubPaths) {
  for (let progress; (progress = readProgress(paths)); ) {
    // Without its choice the job ends by itself, also one that is only starting now.
    fs.rmSync(progressFile(paths), { force: true })
    if (progress.pid && going(progress)) {
      const job = progress as { pid: number; started: string | null }
      await endGroup(job.pid)
      try { process.kill(job.pid) } catch { /* gone */ }
      for (let i = 0; i < 50 && stillRuns(job); i++) await new Promise((resolve) => setTimeout(resolve, 100))
    } else if (!progress.failed) await new Promise((resolve) => setTimeout(resolve, 300)) // It may have written once more.
  }
}

/** For goes-on.ts. */
export function talkStands(paths: HubPaths): Waits | 'cut' | false {
  const progress = readProgress(paths)
  return progress !== null && !going(progress) && worthIt(progress) && (progress.waits ?? (progress.failed ? false : 'cut'))
}

// One after the other: two of his devices may choose at once.
let line: Promise<unknown> = Promise.resolve()
export function chooseTalk(paths: HubPaths, bots: Bots, to: TalkStrength | 'none'): Promise<TalkSetupState> {
  const chosen = line.then(() => choose(paths, bots, to))
  line = chosen.catch(() => {})
  return chosen
}

/** For goes-on.ts. Looked at once more in the line: it may have been turned off meanwhile. */
export function talkGoesOn(paths: HubPaths, bots: Bots): Promise<unknown> {
  const goes = line.then(() => {
    const last = readProgress(paths)
    return last && talkStands(paths) ? choose(paths, bots, last.strength, keptOn(last, last.percent ?? 0)) : null
  })
  line = goes.catch(() => {})
  return goes
}

/** From his next sentence on; what is not here of it comes first. */
export function chooseTalkVoice(paths: HubPaths, bots: Bots, id: unknown): Promise<TalkSetupState> {
  const voice = VOICES.find((v) => v.id === id)
  const chosen = line.then(async () => {
    if (!voice) throw new HttpError(400, `voice: ${VOICES.map((v) => v.id).join(', ')}`)
    const now = await talkChoice(paths, bots)
    if (!now.voice) throw new HttpError(409, now.by_hand ? BY_HAND : 'Talk has no voice to choose here.')
    await chooseVoice(now.by_hand ? byHandPaths(paths) : talkPaths(paths), voice).catch((error: Error) => {
      console.error('[talk]', error.message)
      throw new HttpError(502, `${voice.name} could not be downloaded. Try again.`)
    })
    return { ...now, voice: voice.id }
  })
  line = chosen.catch(() => {})
  return chosen
}

async function choose(paths: HubPaths, bots: Bots, to: TalkStrength | 'none', before: Kept = {}): Promise<TalkSetupState> {
  const now = await talkChoice(paths, bots)
  if (now.by_hand) throw new HttpError(409, BY_HAND)
  if (to === 'none') {
    await stop(paths)
    if (now.state !== 'none') await run(process.execPath, [cli, 'talk', 'remove', '--json'], { env: { ...process.env, VOCORUM_DIR: paths.root }, timeout: 60_000 })
    return talkChoice(paths, bots)
  }
  const { off } = now.options.find((o) => o.id === to)!
  if (off) throw new HttpError(409, off)
  if (now.state === 'loading' && now.strength === to) return now
  await stop(paths)
  // The page shows it at once.
  const id = crypto.randomUUID()
  writeWhole(progressFile(paths), JSON.stringify({ ...before, id, strength: to, at: new Date().toISOString(), percent: to === now.strength ? now.percent ?? 0 : 0 } satisfies Progress))
  const { detach } = await import('./discord/local.ts')
  const { serviceManager } = await import('./platform.ts')
  // Without a service manager the job starts Talk itself, so it must not be a unit that ends with it.
  await detach(paths, 'talk-setup', ['talk', 'setup', '--for-app', id, `--${to}`], { cli, unit: (await serviceManager()) !== null })
  return talkChoice(paths, bots)
}
