// "Connect this computer" (Settings, Setup and health; `vocorum kimaki connect`): the hub's own
// computer gets an agent in Home #general in one go. It finds Kimaki and OpenCode or gets them into
// the hub's folder, gives it its bot and service (kimaki-setup.ts), waits for its first start and points it at
// #general (kimaki-general.ts). It runs as a job of its own, so a restarted hub or a closed page
// does not stop it; connect.json says how far it is. Run again, it carries on where it stopped.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { ADMIN_MACHINE } from './admin.ts'
import type { AgentState, Computers } from './computers.ts'
import { TALK_MACHINE } from './talk-post.ts'

export const MACHINE_SETUP_FEATURE = 'machine-setup'
// The systems where a real first start has worked, from the installer to the agent's first answer. On
// the others the app offers what it did before, until one has: then its name goes in here.
const WORKED: NodeJS.Platform[] = ['linux']
export const setsUpHere = (platform = process.platform) => WORKED.includes(platform)
export type ConnectStage = 'install' | 'setup' | 'start' | 'ready' | 'failed'
/** `pid`: who is doing it; none yet while the hub starts its job. */
type Progress = { machine: string; stage: ConnectStage; gotMb?: number; failed?: Exclude<ConnectStage, 'ready' | 'failed'>; at: string; pid?: number }
/** What the owner's page shows. `needs`: what is downloaded first, null when it is all there. `here`: he is at that computer. */
export type LocalMachine = { computer: string; needs: { downloadMb: number; diskMb: number } | null; gotMb: number | null; /** What it downloads in all. */ ofMb: number; here: boolean; machine: string | null; /** Of this computer (computers.ts). */ state: AgentState; stage: ConnectStage | null; failed: Progress['failed'] | null }

const progressFile = (paths: HubPaths) => path.join(paths.root, 'connect.json')
// Written by the owner's Cancel while it downloads; the job, which sees it, ends and takes everything back.
const cancelFile = (paths: HubPaths) => path.join(paths.root, 'connect.cancel')
const JOB = 'connect'
const busy = (stage: ConnectStage) => stage !== 'ready' && stage !== 'failed'

// Is someone at it now? A try whose process is gone (the computer was turned off) has stopped. No
// stage lasts 20 minutes, so a process id used again by something else does not hold it for ever.
function going(progress: Progress | null): boolean {
  if (!progress || !busy(progress.stage)) return false
  const age = Date.now() - Date.parse(progress.at)
  if (!progress.pid) return age < 30_000
  try {
    process.kill(progress.pid, 0)
    return age < 20 * 60_000
  } catch {
    return false
  }
}

const readProgress = (paths: HubPaths): Progress | null => {
  try { return JSON.parse(fs.readFileSync(progressFile(paths), 'utf8')) as Progress } catch { return null }
}

/** The machine this computer becomes, while a try is going on or stopped half-way. Null: none, or it answers in Home since. */
export function unfinished(paths: HubPaths, general: { machine: string } | null | undefined): string | null {
  const progress = readProgress(paths)
  return progress && progress.stage !== 'ready' && progress.machine !== general?.machine ? progress.machine : null
}

/** A machine name from the computer's: lower case letters, digits and dashes. */
export function machineName(hostname = os.hostname()): string {
  const name = hostname.replace(/\.(local|lan|home)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '')
  return !name || name === ADMIN_MACHINE || name === TALK_MACHINE ? 'my-computer' : name
}

// The machine this computer already is on the hub, if any: its bot's token is in the hub's folder,
// and its Kimaki command beside it (kimaki-setup.ts).
async function known(paths: HubPaths): Promise<{ here: string | null; first: boolean }> {
  const { outsideStore } = await import('./store.ts')
  const store = outsideStore(paths)
  try {
    await store.migrate()
    const bots = (await store.listBots()).filter((b) => !b.revokedAt && b.machine !== TALK_MACHINE && b.machine !== ADMIN_MACHINE)
    const mine = bots.find((b) => {
      const file = path.join(paths.root, `${b.machine}.env`)
      return fs.existsSync(file) && /^# kimaki: /m.test(fs.readFileSync(file, 'utf8'))
    })
    return { here: mine?.machine ?? null, first: bots.every((b) => b === mine) }
  } finally {
    store.close()
  }
}

export async function connectMachine(config: HubConfig, paths: HubPaths, options: { machine?: string; log?: (line: string) => void } = {}) {
  const { hasPrograms, installPrograms, kimakiSetup } = await import('./kimaki-setup.ts')
  const { readJson, writeJson } = await import('./discord/local.ts')
  const log = options.log ?? (() => {})
  const before = await known(paths)
  if (before.here && options.machine && options.machine !== before.here) throw new Error(`This computer is already connected as ${before.here}.`)
  const machine = before.here ?? options.machine ?? machineName()
  let stage: Exclude<ConnectStage, 'ready' | 'failed'> = 'install'
  const say = (next: Partial<Progress> & { stage: ConnectStage }) => {
    writeJson(progressFile(paths), { machine, at: new Date().toISOString(), pid: process.pid, ...next } satisfies Progress)
  }
  const other = readJson<Progress | null>(progressFile(paths), null)
  if (other?.pid && other.pid !== process.pid && going(other)) throw new Error('This computer is being connected already.')
  // One from an earlier try; the hub's own job may have been cancelled before it got here.
  if (!going(other)) fs.rmSync(cancelFile(paths), { force: true })
  try {
    say({ stage })
    if (!(await hasPrograms(paths))) {
      log('Getting Kimaki and OpenCode into the hub\'s folder...')
      await installPrograms(paths, (gotMb) => say({ stage, gotMb }), () => fs.existsSync(cancelFile(paths)))
    }
    stage = 'setup'
    say({ stage })
    const result = await kimakiSetup(config, paths, { machine, guilds: [], service: true, extraArgs: [] })
    log(`${machine}: ${result.unit}. Log: ${result.log}`)
    stage = 'start'
    say({ stage })
    // The first machine's Kimaki answers in Home #general; a later one keeps its own channels.
    if (before.first && (!config.generalAgent || config.generalAgent.machine === machine)) {
      log('Waiting for its first start (this can take a few minutes)...')
      const { kimakiGeneral } = await import('./kimaki-general.ts')
      // Without a service manager its process id is kept (platform.ts), and nothing starts it again.
      const pid = path.join(paths.root, 'kimaki.pid')
      const { runningPid } = await import('./platform.ts')
      await kimakiGeneral(config, paths, { machine, stopped: () => fs.existsSync(pid) && runningPid(pid) === null })
    }
    say({ stage: 'ready' })
    return { machine, log: result.log }
  } catch (error) {
    if (stage === 'install' && fs.existsSync(cancelFile(paths))) {
      fs.rmSync(progressFile(paths), { force: true })
      throw new Error('Cancelled. What was downloaded is removed.')
    }
    say({ stage: 'failed', failed: stage })
    throw error
  } finally {
    fs.rmSync(cancelFile(paths), { force: true })
  }
}

export async function localMachine(paths: HubPaths, here: boolean, { states }: Pick<Computers, 'states'>): Promise<LocalMachine> {
  const { hasPrograms, PROGRAMS_SIZE } = await import('./kimaki-setup.ts')
  const { readJson } = await import('./discord/local.ts')
  const progress = readJson<Progress | null>(progressFile(paths), null)
  const stopped = progress !== null && busy(progress.stage) && !going(progress)
  const machine = progress && progress.stage !== 'ready' ? progress.machine : (await known(paths)).here
  return {
    computer: machineName(),
    // Not looked for at each look at a job that is going on.
    needs: going(progress) || (await hasPrograms(paths)) ? null : PROGRAMS_SIZE,
    // Counted with npm's own notes about the files, which are a little more.
    gotMb: stopped || progress?.gotMb === undefined ? null : Math.min(progress.gotMb, PROGRAMS_SIZE.downloadMb),
    ofMb: PROGRAMS_SIZE.downloadMb,
    here,
    machine,
    state: machine ? (states[machine] ?? 'away') : 'none',
    stage: stopped ? 'failed' : (progress?.stage ?? null),
    failed: stopped ? (progress.stage as Exclude<ConnectStage, 'ready' | 'failed'>) : (progress?.failed ?? null),
  }
}

/** Stops the download and takes it back; false when it is past that, and goes on. */
export async function cancelConnect(paths: HubPaths): Promise<boolean> {
  const { readJson } = await import('./discord/local.ts')
  const progress = () => readJson<Progress | null>(progressFile(paths), null)
  if (progress()?.stage !== 'install') return false
  fs.writeFileSync(cancelFile(paths), '', { mode: 0o600 })
  // Its own job does it, so nothing is removed under a download that still writes.
  const until = Date.now() + 20_000
  while (going(progress()) && progress()!.stage === 'install' && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
  return progress() === null
}

/** Starts the job, once: a second press while it runs changes nothing. */
export async function startConnect(paths: HubPaths, repo: string): Promise<void> {
  const { detach, readJson, writeJson } = await import('./discord/local.ts')
  if (!loadConfig(paths)) throw new Error('No hub is set up here')
  const machine = (await known(paths)).here ?? machineName()
  // Looked at and taken in one step, so two presses at once start one job; the page shows it at once.
  if (going(readJson<Progress | null>(progressFile(paths), null))) return
  fs.rmSync(cancelFile(paths), { force: true })
  writeJson(progressFile(paths), { machine, stage: 'install', at: new Date().toISOString() } satisfies Progress)
  // Without a service manager the job starts Kimaki itself, so it must not be a unit that ends with it.
  const { serviceManager } = await import('./platform.ts')
  await detach(paths, JOB, ['kimaki', JOB], { cli: path.join(repo, 'bin', 'vocorum.js'), unit: (await serviceManager()) !== null })
}
