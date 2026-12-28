// "Connect this computer" (Settings, Setup and health; `vocorum kimaki connect`): the hub's own
// computer gets an agent in Home #general in one go. It finds Kimaki and OpenCode or gets them into
// the hub's folder, gives it its bot and service (kimaki-setup.ts), waits for its first start and points it at
// #general (kimaki-general.ts). It runs as a job of its own, so a restarted hub or a closed page
// does not stop it; connect.json says how far it is. Run again, it carries on where it stopped.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { going as moving, readSide } from './discord/side.ts'
import { HttpError } from './auth.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { carried, keptOn, whyWaits, worthIt, type Kept, type Waits } from './goes-on.ts'
import { restoredFile } from './backup.ts'
import type { AgentState, Computers } from './computers.ts'
import { kimakiDbMade } from './kimaki-db.ts'
import { ADMIN_MACHINE, machineName, TALK_MACHINE } from './machine-names.ts'
import { writeWhole } from './whole-file.ts'
import { oldOpencodeWords, type OldOpencode } from './opencode-old.ts'

export const MACHINE_SETUP_FEATURE = 'machine-setup'
// The systems where a real first start has worked, from the installer to the agent's first answer. On
// another the app offers what it did before, until one has: then its name goes in here.
const WORKED: NodeJS.Platform[] = ['linux', 'win32', 'darwin']
export const setsUpHere = (platform = process.platform) => WORKED.includes(platform)
export type ConnectStage = 'install' | 'setup' | 'start' | 'ready' | 'failed'
/** `pid`: who is doing it; none yet while the hub starts its job. */
type Progress = { machine: string; stage: ConnectStage; gotMb?: number; saved?: number; failed?: Exclude<ConnectStage, 'ready' | 'failed'>; old?: OldOpencode | null; at: string; /** When this try was started. */ began?: string; pid?: number; /** It ran before this try: a press starts it anew. */ ran?: true; /** It goes on by itself (goes-on.ts), and what for it waits. */ waits?: Waits; /** Begun with a press in the app: only that goes on by itself. */ app?: true; started?: string | null } & Kept
/** What the owner's page shows. `needs`: what is downloaded first, null when it is all there. `here`: he is at that computer. */
export type LocalMachine = { computer: string; /** Its agent has stopped and starts again at a press, from any of the owner's devices. */ starts: boolean; /** It ran here before the try that goes on. */ ran?: true; needs: { downloadMb: number; diskMb: number } | null; /** Its disk has not the room for that. */ short: { freeMb: number; needMb: number } | null; gotMb: number | null; /** It has come in; the share of its files that is on the disk. Null where that takes no time. */ saved: number | null; /** What it downloads in all. */ ofMb: number; here: boolean; machine: string | null; /** Of this computer (computers.ts). */ state: AgentState; /** Its Kimaki was set up by hand: the hub cannot start it. */ byHand: boolean; /** Home #general, where the first agent answers. */ general: string | null; stage: ConnectStage | null; /** It goes on by itself, and what for it waits. */ waits?: Waits; /** It failed because of this OpenCode, which runs here already. */ old: OldOpencode | null; failed: Progress['failed'] | null }

const progressFile = (paths: HubPaths) => path.join(paths.root, 'connect.json')
// Written by the owner's Cancel while it downloads; the job, which sees it, ends and takes everything back.
const cancelFile = (paths: HubPaths) => path.join(paths.root, 'connect.cancel')
const JOB = 'connect'
const busy = (stage: ConnectStage) => stage !== 'ready' && stage !== 'failed'

// Is someone at it now? A try whose process is gone (the computer was turned off) has stopped. Its age says nothing: a
// computer that slept wakes with it. Only where it is not known when the process started may another have its number by
// now, and no stage lasts 20 minutes.
function going(progress: Progress | null): boolean {
  if (!progress || !busy(progress.stage)) return false
  const age = Date.now() - Date.parse(progress.at)
  if (!progress.pid) return age < 30_000
  return stillRuns({ pid: progress.pid, started: progress.started ?? null }) && (progress.started != null || age < 20 * 60_000)
}

const readProgress = (paths: HubPaths): Progress | null => {
  try { return JSON.parse(fs.readFileSync(progressFile(paths), 'utf8')) as Progress } catch { return null }
}

/** This computer is being connected now. */
export const connecting = (paths: HubPaths): boolean => going(readProgress(paths)) || moving(readSide(paths))

/** Until the job that connects this computer has ended, well or not: a second one beside it writes the same files. */
export async function otherTry(paths: HubPaths, log: (line: string) => void = () => {}) {
  let told = false
  for (let at = readProgress(paths); going(at) && at!.pid !== process.pid; at = readProgress(paths)) {
    if (!told) log('The agent on this computer is being set up. Waiting for it...')
    told = true
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/** For goes-on.ts: it stands still. What failed after the download has its button; an agent that ran here before comes by itself with its computer. */
export function connectStands(paths: HubPaths): Waits | 'cut' | false {
  const progress = readProgress(paths)
  if (!progress?.app || going(progress) || !worthIt(progress) || fs.existsSync(cancelFile(paths))) return false
  if (busy(progress.stage)) return progress.stage === 'install' || !progress.ran ? 'cut' : false
  return (progress.stage === 'failed' && progress.waits) || false
}

/** The machine this computer becomes, while a try is going on or stopped half-way. Null: none, or it answers in Home since. */
export function unfinished(paths: HubPaths, general: { machine: string } | null | undefined): string | null {
  const progress = readProgress(paths)
  return progress && progress.stage !== 'ready' && progress.machine !== general?.machine ? progress.machine : null
}

// "Your message is answered once an agent is connected": under which messages of #general the app
// said it (ConnectComputer.tsx asks first, then says it). Those are given to the first agent, and
// nothing else: what was said on a hub that has been in use is not a question any more.
const promisedFile = (paths: HubPaths) => path.join(paths.root, 'promised.json')
const JUST_ASKED_MS = 3_600_000
const MOST = 5
const readPromised = (paths: HubPaths): string[] => {
  try { return JSON.parse(fs.readFileSync(promisedFile(paths), 'utf8')) as string[] } catch { return [] }
}
/** False: that message is too old for it. */
export function promise(paths: HubPaths, message: { id: string; timestamp: Date }): boolean {
  if (Date.now() - message.timestamp.getTime() >= JUST_ASKED_MS) return false
  const before = readPromised(paths)
  if (!before.includes(message.id)) writeWhole(promisedFile(paths), JSON.stringify([...before, message.id].slice(-MOST)))
  return true
}
/** An agent whose #general was there before its first start (first-start.ts) gets what is written while it starts by itself. */
export function hears(paths: HubPaths, channelId: string): boolean {
  const file = path.join(paths.root, 'kimaki-data/kimaki.db')
  if (!kimakiDbMade(file)) return false
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    try { return db.prepare("SELECT 1 FROM channel_directories WHERE channel_id = ? AND channel_type = 'text'").get(channelId) !== undefined } finally { db.close() }
  } catch { return false }
}
/** The messages promised an answer, and from when on they count: an hour before this try was started, or before now where the hub has none (`vocorum kimaki general`). */
export function promised(paths: HubPaths): { ids: string[]; since: Date } {
  const progress = readProgress(paths)
  return { ids: readPromised(paths), since: new Date((going(progress) && progress?.began ? Date.parse(progress.began) : Date.now()) - JUST_ASKED_MS) }
}
export const promisesKept = (paths: HubPaths) => fs.rmSync(promisedFile(paths), { force: true })

// The machine this computer already is on the hub, if any: its bot's token is in the hub's folder.
// With its Kimaki command beside it (kimaki-setup.ts) the hub can start it. Without (`vocorum bots
// add`, and a Kimaki the person starts his own way) it is `byHand`: connected like any other, and
// never set up a second time, or two agents would answer with one login.
async function known(paths: HubPaths): Promise<{ here: string | null; byHand: boolean; first: boolean; /** Its name for a new machine: the computer's own, or the next one nothing here has. */ free: string }> {
  const { outsideStore } = await import('./store.ts')
  const store = outsideStore(paths)
  try {
    await store.migrate()
    const bots = (await store.listBots()).filter((b) => !b.revokedAt && b.machine !== TALK_MACHINE && b.machine !== ADMIN_MACHINE)
    const env = (b: (typeof bots)[number]) => { try { return fs.readFileSync(path.join(paths.root, `${b.machine}.env`), 'utf8') } catch { return '' } }
    const ours = bots.find((b) => /^# kimaki: /m.test(env(b)))
    // The folder may hold the login of another computer, on its way there (it has the hub's public address), or of an
    // assistant (a bot with a name of its own).
    const assistants = await store.botUsers()
    const mine = ours ?? bots.find((b) => env(b) && b.machine.toLowerCase() === machineName()) ?? bots.find((b) => !assistants.has(b.machine) && /^KIMAKI_GATEWAY_PROXY_URL=ws:\/\/127\.0\.0\.1:/m.test(env(b)))
    const taken = (name: string) => name === TALK_MACHINE || name === ADMIN_MACHINE || bots.some((b) => b.machine.toLowerCase() === name) || fs.existsSync(path.join(paths.root, `${name}.env`))
    let free = machineName()
    for (let n = 2; taken(free); n++) free = `${machineName()}-${n}`
    return { here: mine?.machine ?? null, byHand: mine !== undefined && !ours, first: bots.every((b) => b === mine), free }
  } finally {
    store.close()
  }
}

/** The machine whose agent runs on this computer, as far as the hub's folder knows it. */
export const ownAgent = async (paths: HubPaths) => (await known(paths)).here
/** The machine whose agent this hub starts here. Null: none yet, or one that was set up by hand. */
export async function agentOfThisComputer(paths: HubPaths): Promise<string | null> {
  const { here, byHand } = await known(paths)
  if (byHand) throw refuseByHand(here!)
  return here
}

const refuseByHand = (machine: string) => new HttpError(409, `This computer is already connected as ${machine}, with a Kimaki that was set up by hand. Start it the way it was set up.`)

// Whether its agent is connected; null: the hub did not say.
const connected = (config: HubConfig, paths: HubPaths, machine: string) => fetch(`http://127.0.0.1:${config.port}/admin/machines`, { headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) })
  .then(async (r) => (r.ok ? ((await r.json()) as { online: string[] }).online.includes(machine) : null)).catch(() => null)

// Its agent answers the hub now: starting it again would make two with one login.
export const runs = async (config: HubConfig, paths: HubPaths, machine: string) => (await connected(config, paths, machine)) === true

/** Whether the hub says twice, some time apart, that this agent is not connected. A hub that does not answer says nothing of
 *  it, and an agent that only begins its line anew is back by then: ending it would end all it works on. */
export async function surelyAway(config: HubConfig, paths: HubPaths, machine: string, apartMs = 10_000): Promise<boolean> {
  if ((await connected(config, paths, machine)) !== false) return false
  await new Promise((r) => setTimeout(r, apartMs))
  return (await connected(config, paths, machine)) === false
}

/** The agent the hub set up on this computer, when it does not answer the hub now. Another computer may just be asleep. */
export async function awayHere(config: HubConfig, paths: HubPaths, machines: string[]): Promise<string | null> {
  const ours = (name: string) => { try { return /^# kimaki: /m.test(fs.readFileSync(path.join(paths.root, `${name}.env`), 'utf8')) } catch { return false } }
  const here = machines.find((name) => name !== ADMIN_MACHINE && name !== TALK_MACHINE && ours(name))
  return here && !(await runs(config, paths, here)) ? here : null
}

export async function connectMachine(config: HubConfig, paths: HubPaths, options: { machine?: string; log?: (line: string) => void } = {}) {
  const { cameInMb, hasPrograms, installPrograms, keptKimaki, kimakiSetup } = await import('./kimaki-setup.ts')
  const { readJson, writeJson } = await import('./discord/local.ts')
  const { logSize, oldOpencode } = await import('./opencode-free-port.ts')
  const log = options.log ?? (() => {})
  const before = await known(paths)
  if (before.byHand) throw refuseByHand(before.here!)
  if (before.here && options.machine && options.machine !== before.here) throw new Error(`This computer is already connected as ${before.here}.`)
  let machine = before.here ?? options.machine ?? before.free
  // Pressed again for one that is set up: with what it ran, which somebody may have chosen.
  const kept = before.here ? keptKimaki(paths, before.here) : null
  let stage: Exclude<ConnectStage, 'ready' | 'failed'> = 'install', logged = 0
  const other = readJson<Progress | null>(progressFile(paths), null)
  const say = (next: Partial<Progress> & { stage: ConnectStage }) => {
    writeJson(progressFile(paths), { ...pressed, machine, at: new Date().toISOString(), began, ...thisProcess(), ...(other?.ran && { ran: true }), ...next } satisfies Progress)
  }
  const pressed: Partial<Progress> = other?.app && going(other) ? { app: true, ...carried(other) } : {}
  const began = (going(other) && other?.began) || new Date().toISOString()
  if (other?.pid && other.pid !== process.pid && going(other)) throw new Error('This computer is being connected already.')
  // One from an earlier try; the hub's own job may have been cancelled before it got here.
  if (!going(other)) fs.rmSync(cancelFile(paths), { force: true })
  // The hub goes on with one that was cut after its download: the page stays where it was.
  const past = going(other) && (other!.stage === 'setup' || other!.stage === 'start') ? other!.stage : null
  try {
    say({ stage: past ?? stage, ...(!past && { gotMb: cameInMb(paths) }) })
    if (!(await hasPrograms(paths, kept))) {
      log('Getting Kimaki and OpenCode into the hub\'s folder...')
      await installPrograms(paths, (gotMb, saved) => say({ stage, gotMb, saved }), () => fs.existsSync(cancelFile(paths)))
    }
    // Another computer may have taken the name while it downloaded.
    machine = before.here ?? options.machine ?? (await known(paths)).free
    stage = 'setup'
    say({ stage: past ?? stage })
    const logFile = path.join(paths.root, 'kimaki.log')
    logged = logSize(paths)
    const hangs = before.here !== null && other?.ran === true && await surelyAway(config, paths, machine)
    const already = before.here !== null && !hangs && await runs(config, paths, machine)
    // The first machine's Kimaki answers in Home #general; a later one keeps its own channels.
    const general = before.first && (config.generalAgent ? config.generalAgent.machine === machine && !already : true)
    // Its process can still be there and hear nothing: what is only started where it is not would leave it so.
    if (hangs) {
      const { kimakiService } = await import('./kimaki-setup.ts')
      const { readEnv, stopAgent } = await import('./platform.ts')
      await stopAgent({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid'), port: Number(readEnv(path.join(paths.root, `${machine}.env`))['KIMAKI_LOCK_PORT']) })
    }
    if (already) log(`${machine} runs already.`)
    else log(`${machine}: ${(await kimakiSetup(config, paths, { machine, guilds: [], ...(kept && { kimaki: kept }), service: true, general, extraArgs: [] })).unit}. Log: ${logFile}`)
    stage = 'start'
    say({ stage })
    log('Waiting for its first start (this can take a few minutes)...')
    const { kimakiGeneral } = await import('./kimaki-general.ts')
    // Without a service manager its process id is kept (platform.ts), and nothing starts it again.
    const pid = path.join(paths.root, 'kimaki.pid')
    const { runningPid } = await import('./platform.ts')
    const { otherPort } = await import('./opencode-port.ts')
    const stopped = async () => {
      const moved = await otherPort(config, paths)
      if (moved) log(`Port ${moved.from} is held by another program, so OpenCode uses ${moved.to}.`)
      // A service manager starts it again and again, which it would not say here.
      return !already && (oldOpencode(paths, logged) !== null || (fs.existsSync(pid) && runningPid(pid) === null))
    }
    // Its channel can be there before it is (first-start.ts), so that alone does not say that it answers.
    for (const until = Date.now() + 300_000; !(await runs(config, paths, machine)); await new Promise((resolve) => setTimeout(resolve, 1000))) {
      if (await stopped()) throw new Error('Kimaki stopped during its first start. Its log says why: kimaki.log in the hub\'s folder')
      if (Date.now() >= until) throw new Error('Kimaki has not come online within 5 minutes. Its log says why: kimaki.log in the hub\'s folder')
    }
    if (general) await kimakiGeneral(config, paths, { machine, stopped })
    say({ stage: 'ready' })
    fs.rmSync(restoredFile(paths), { force: true })
    return { machine, log: logFile }
  } catch (error) {
    if (stage === 'install' && fs.existsSync(cancelFile(paths))) {
      fs.rmSync(progressFile(paths), { force: true })
      throw new Error('Cancelled. What was downloaded is removed.')
    }
    const old = stage === 'start' ? oldOpencode(paths, logged) : null
    const waits = stage === 'install' ? whyWaits(error) : null
    say({ stage: 'failed', failed: stage, old, ...(waits && { waits }) })
    throw old ? new Error(oldOpencodeWords(old)) : error
  } finally {
    fs.rmSync(cancelFile(paths), { force: true })
  }
}

export async function localMachine(paths: HubPaths, here: boolean, { states }: Pick<Computers, 'states'>, general: string | null = null): Promise<LocalMachine> {
  const { cameInMb, hasPrograms, keptKimaki, PROGRAMS_SIZE, tooLittleRoom } = await import('./kimaki-setup.ts')
  const { readJson } = await import('./discord/local.ts')
  const said = readJson<Progress | null>(progressFile(paths), null)
  // Its agent came after all: that a try had failed is over.
  const progress = said && states[said.machine] === 'connected' && !going(said) && said.stage !== 'ready' ? null : said
  // Cut for the first time, or before this hub was started, it is gone on with in a moment: nothing to press.
  const cut = progress !== null && busy(progress.stage) && !going(progress)
  const stopped = cut && !(connectStands(paths) === 'cut' && (!progress.cuts || Date.parse(progress.at) < Date.now() - process.uptime() * 1000))
  const { here: already, byHand } = await known(paths)
  const machine = !byHand && progress && progress.stage !== 'ready' ? progress.machine : already
  // Not looked for at each look at a job that is going on.
  const needs = going(progress) || (await hasPrograms(paths, already && keptKimaki(paths, already))) ? null : PROGRAMS_SIZE
  // It was set up and started here before: that it runs again needs nobody at the computer, only its owner.
  const starts = Boolean(already && !byHand && !needs && !going(progress) && (progress && progress.stage !== 'ready' ? progress.ran === true : states[already] === 'away') && !(await cameBack(paths)))
  return {
    computer: machineName(),
    needs,
    short: needs && tooLittleRoom(paths),
    // Counted with npm's own notes about the files, which are a little more.
    gotMb: stopped || progress?.gotMb === undefined ? null : Math.min(cut ? cameInMb(paths) : progress.gotMb, PROGRAMS_SIZE.downloadMb),
    saved: stopped ? null : (progress?.saved ?? null),
    ofMb: PROGRAMS_SIZE.downloadMb,
    here,
    starts,
    ...(progress?.ran && { ran: true }),
    machine,
    state: machine ? (states[machine] ?? 'away') : 'none',
    byHand,
    general,
    stage: byHand ? null : stopped ? 'failed' : (progress?.stage ?? null),
    ...(!byHand && progress?.waits && worthIt(progress) && { waits: progress.waits }),
    old: (!byHand && progress?.stage === 'failed' && progress.old) || null,
    failed: byHand ? null : stopped ? (progress.stage as Exclude<ConnectStage, 'ready' | 'failed'>) : (progress?.failed ?? null),
  }
}

/** The same beside the hub's state, which the app waits for before it shows anything: undefined where it takes longer (OpenCode is asked for its version, up to 10 seconds) or cannot be read. The app then asks for it. */
export async function localMachineAtOnce(...of: Parameters<typeof localMachine>): Promise<LocalMachine | undefined> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 500) })
  return Promise.race([localMachine(...of).catch(() => undefined), late]).finally(() => clearTimeout(timer))
}

/** Stops the download and takes it back; false when it is past that, and goes on. */
export async function cancelConnect(paths: HubPaths): Promise<boolean> {
  const { readJson } = await import('./discord/local.ts')
  const progress = () => readJson<Progress | null>(progressFile(paths), null)
  const now = progress()
  // It waits, and nobody is at it.
  if (now?.waits && !going(now)) {
    fs.rmSync(progressFile(paths), { force: true })
    return true
  }
  if (now?.stage !== 'install') return false
  fs.writeFileSync(cancelFile(paths), '', { mode: 0o600 })
  // Its own job does it, so nothing is removed under a download that still writes.
  const until = Date.now() + 20_000
  while (going(progress()) && progress()!.stage === 'install' && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
  return progress() === null
}

/** The agent of this computer, when it was set up by hand and runs: the hub cannot stop that one. */
export async function runsByHand(config: HubConfig, paths: HubPaths): Promise<string | null> {
  const { here, byHand } = await known(paths)
  return byHand && here && (await runs(config, paths, here)) ? here : null
}

/** This computer's agent came with a restored backup, and nothing here has started it yet. */
export async function cameBack(paths: HubPaths): Promise<boolean> {
  if (!fs.existsSync(restoredFile(paths))) return false
  const { here, byHand } = await known(paths)
  return here !== null && !byHand
}

/** For the install script, whose one command ends with an agent that answers: starts it on a hub that has none, here or on another computer, and goes on with one that stopped half-way. False: nothing to do. */
export async function connectAtInstall(paths: HubPaths, repo: string, platform = process.platform): Promise<boolean> {
  if (!setsUpHere(platform)) return false
  const { here, byHand, first } = await known(paths)
  if (byHand || (here ? !unfinished(paths, loadConfig(paths)?.generalAgent) && !(await cameBack(paths)) : !first)) return false
  await startConnect(paths, repo)
  return true
}

/** Starts the job, once: a second press while it runs changes nothing. */
/** `again`: the hub goes on with it by itself. */
export async function startConnect(paths: HubPaths, repo: string, { again = false } = {}): Promise<void> {
  const { detach, readJson, writeJson } = await import('./discord/local.ts')
  if (!loadConfig(paths)) throw new Error('No hub is set up here')
  const { agentUpdating } = await import('./agent-update.ts')
  if (agentUpdating(paths)) throw new HttpError(409, 'The agent is being updated. It comes back by itself.')
  const { here, byHand, free } = await known(paths)
  if (byHand) throw refuseByHand(here!)
  const machine = here ?? free
  const { cameInMb } = await import('./kimaki-setup.ts')
  // Looked at and taken in one step, so two presses at once start one job; the page shows it at once.
  const last = readJson<Progress | null>(progressFile(paths), null)
  if (going(last) || (again && !connectStands(paths))) return
  const ran = here !== null && (last ? last.stage === 'ready' || last.ran === true : !unfinished(paths, loadConfig(paths)?.generalAgent))
  fs.rmSync(cancelFile(paths), { force: true })
  const stage = again && last!.stage !== 'failed' ? last!.stage : 'install'
  writeJson(progressFile(paths), { ...(again && keptOn(last!, last!.gotMb ?? 0)), ...(stage === 'install' && { gotMb: cameInMb(paths) }), app: true, machine, stage, at: new Date().toISOString(), began: new Date().toISOString(), ...(ran && { ran }) } satisfies Progress)
  // Without a service manager the job starts Kimaki itself, so it must not be a unit that ends with it.
  const { serviceManager } = await import('./platform.ts')
  await detach(paths, JOB, ['kimaki', JOB], { cli: path.join(repo, 'bin', 'vocorum.js'), unit: (await serviceManager()) !== null })
}
