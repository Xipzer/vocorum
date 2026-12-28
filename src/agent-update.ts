// The hub's own copy of Kimaki and OpenCode (kimaki-setup.ts, installPrograms) moves with the hub: a
// version of Vocorum names the versions it was tried with (agent-programs/), so after an update,
// however it was installed, the copy is brought to them. A Kimaki or OpenCode the person installed
// is never touched: an agent that the hub set up with a plain Kimaki from npm, which lacks what the app
// offers, gets the hub's copy the same way and leaves that one where it is.
//
//   hub ─▶ job `kimaki update --download`  gets them into kimaki.next, beside the running ones
//       ─▶ waits until no agent on this computer works or has a run that waits for an answer: OpenCode ends them
//       ─▶ job `kimaki update`             looks once more, stops the agent, swaps the folders, starts it
//
// New versions run when Kimaki is online and OpenCode does something when asked (agent-keep.ts), each
// within two minutes. If not, the agent gets the versions it had, with the databases they had: new ones
// may have changed those. That version of Vocorum does not try again by itself. The jobs outlive a hub that restarts meanwhile. A computer
// that was turned off during the swap is brought to one whole copy when the hub starts; a job then
// looks at new versions nobody saw online yet, or finishes going back.
//
// Each step is on the disk before the next begins, so a power cut leaves what a killed job leaves:
// the new copy's files before it is kimaki.next, agent-update.json before the agent is stopped, the
// copies of the databases before the first move, each of the two moves, that these versions failed before
// going back, the databases before the old copy is moved back, and the lock before the files.
//
// An agent that is never idle, or a run that waits for days, holds the swap for as long as it lasts:
// Settings says since when, and the owner can do it at once.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ADMIN_MACHINE, adminActive, adminPaths, adminPid, adminService, startAdmin } from './admin.ts'
import { atWork } from './agent-cert.ts'
import { databases, dropData, giveBackData, keepData, opencodeRun, opencodeWorks, roomToKeep } from './agent-keep.ts'
import { HttpError } from './auth.ts'
import { envLine, loadConfig, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { startDiscordSide, stopDiscordSide } from './discord/theirs.ts'
import { connecting, runs } from './connect-machine.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import type { Hub } from './hub.ts'
import { fetchPrograms, keptCommand, kimakiCommand, kimakiService, kimakiSetup, olderKimaki, ownKimaki, ownOpencode, opencodeIn, ownPrograms, PROGRAMS, runBy, serviceRuns, startsKimaki } from './kimaki-setup.ts'
import { readEnv, stopAgent } from './platform.ts'
import { TALK_MACHINE } from './talk-post.ts'
import { updating } from './updates.ts'
import { flushNames, move, writeWhole } from './whole-file.ts'

const JOB = 'update-agent'
type Step = 'download' | 'switch'
/** The admin agent, where it runs from the hub's copy. */
type Admin = { command: string[]; service: boolean }
/** `admin`: it ran as the swap began, so a job that goes on after a cut starts it too. `from`: the plain Kimaki it ran until then. */
type Saved = { version: string; at: string; step?: Step; by?: ReturnType<typeof thisProcess>; failed?: Step; admin?: Admin; from?: string }
/** For the owner's Updates page; null: nothing to say. `since`: the new versions are here and wait for the agent (wall time, ms). */
export type AgentUpdateState = { machine: string; state: 'waiting' | 'working' | 'failed'; since?: number } | null

const file = (paths: HubPaths) => path.join(paths.root, 'agent-update.json')
// `before`: the databases of an agent that leaves a plain Kimaki.
const nextTo = (paths: HubPaths, what: 'next' | 'old' | 'before') => `${ownPrograms(paths)}.${what}`
const read = (paths: HubPaths): Saved | null => {
  try { return JSON.parse(fs.readFileSync(file(paths), 'utf8')) as Saved } catch { return null }
}
const write = (paths: HubPaths, saved: Saved) => writeWhole(file(paths), JSON.stringify(saved))
// The versions in a folder, by their lock: npm ci never writes in it.
const versionIn = (dir: string) => {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'package-lock.json'))).digest('hex').slice(0, 16) } catch { return null }
}
// Its lock goes first, on the disk too: a folder with a lock is whole, also after a power cut here.
const drop = (dir: string) => {
  if (fs.existsSync(dir)) {
    fs.rmSync(path.join(dir, 'package-lock.json'), { force: true })
    flushNames(dir)
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
}
/** One of the jobs works now: nothing else starts or stops the agent. */
export const agentUpdating = (paths: HubPaths) => {
  const by = read(paths)?.by
  return by !== undefined && stillRuns(by)
}

const inside = (paths: HubPaths, at: string | undefined) => at?.startsWith(ownPrograms(paths) + path.sep) === true
// The machine that runs from the hub's own copy, by its Kimaki or its OpenCode, or is to: `plain`, the hub set it up with one from npm.
function user(paths: HubPaths): { machine: string; envFile: string; kimaki: string; plain: boolean } | null {
  for (const name of fs.readdirSync(paths.root).filter((f) => f.endsWith('.env') && f !== `${ADMIN_MACHINE}.env` && f !== `${TALK_MACHINE}.env`)) {
    const envFile = path.join(paths.root, name)
    let text = ''
    try { text = fs.readFileSync(envFile, 'utf8') } catch { continue } // One that cannot be read is no machine of the hub's.
    const command = keptCommand(text), kimaki = command?.at(-1)
    if (!kimaki) continue
    const plain = isPlain(paths, command) && startsKimaki(paths)
    if (plain || inside(paths, kimaki) || inside(paths, readEnv(envFile)['OPENCODE_PATH'])) return { machine: name.slice(0, -4), envFile, kimaki, plain }
  }
  return null
}
const isPlain = (paths: HubPaths, command: string[] | null) => !inside(paths, command?.at(-1)) && olderKimaki(command) !== null

// The admin agent, while it runs from the same copy: it stops and starts with the other.
async function adminToo(paths: HubPaths): Promise<Admin | null> {
  const { envFile } = adminPaths(paths)
  const command = fs.existsSync(envFile) ? keptCommand(fs.readFileSync(envFile, 'utf8')) : null
  if (!command || !(inside(paths, command.at(-1)) || isPlain(paths, command))) return null
  const service = await adminActive(paths)
  return service || adminPid(paths) ? { command, service } : null
}

// A computer that was turned off between the two moves, or while the new copy was taken away again,
// has the old one whole beside its place.
function recover(paths: HubPaths) {
  const [own, old] = [ownPrograms(paths), nextTo(paths, 'old')]
  if (!fs.existsSync(old)) return
  if (versionIn(old) === null) return drop(old)
  if (versionIn(own) !== null) return
  drop(own)
  fs.renameSync(old, own)
  flushNames(paths.root)
}
// Turned off after the moves: the new versions are in place, and nobody saw them come online, or
// they did not and going back had not begun.
const unseen = (paths: HubPaths) => current(paths) && (versionIn(nextTo(paths, 'old')) !== null || read(paths)?.from !== undefined) && user(paths)?.plain !== true
const current = (paths: HubPaths) => versionIn(ownPrograms(paths)) === versionIn(PROGRAMS)

/** The machine that runs a plain Kimaki, or whose copy is of another version than this Vocorum names or not known to run; or null. */
export function outdated(paths: HubPaths): string | null {
  const of = user(paths)
  return of && (of.plain || (versionIn(ownPrograms(paths)) !== null && (!current(paths) || unseen(paths)))) ? of.machine : null
}
const downloaded = (paths: HubPaths) => current(paths) || versionIn(nextTo(paths, 'next')) === versionIn(PROGRAMS)

/** `vocorum kimaki update` as a job of its own. */
async function updateApart(paths: HubPaths, flags: string[]) {
  const { detach } = await import('./discord/local.ts')
  const { serviceManager } = await import('./platform.ts')
  // As in startConnect: without a service manager the job starts Kimaki itself.
  return detach(paths, JOB, ['kimaki', 'update', ...flags], { cli: path.resolve(import.meta.dirname, '../bin/vocorum.js'), unit: (await serviceManager()) !== null })
}

/** An agent typed `vocorum kimaki update` itself, the admin agent too: the command would end with the agent it stops, before the new one is there. */
export async function updateFromInside(paths: HubPaths, env = process.env): Promise<boolean> {
  if (!env['KIMAKI_DATA_DIR'] || ![path.join(paths.root, 'kimaki-data'), adminPaths(paths).dataDir].includes(path.resolve(env['KIMAKI_DATA_DIR'])) || agentUpdating(paths) || !outdated(paths)) return false
  // The job is not inside any more.
  delete env['KIMAKI_DATA_DIR']
  await updateApart(paths, [])
  return true
}

/** What the hub begins by itself looks once more right before it stops anything: some seconds lie between, and a run may have
 *  begun in them. A hub that does not answer starts again just now, and its agent works on. */
async function worksNow(config: HubConfig, paths: HubPaths): Promise<boolean> {
  const response = await fetch(`http://127.0.0.1:${config.port}/admin/agent-works`, { headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)
  return !response?.ok || ((await response.json().catch(() => ({}))) as { works?: boolean }).works !== false
}
class Busy extends Error {}

/** `vocorum kimaki update`. False: it has the versions this Vocorum names. 'later': it works, and `whenIdle` was asked for. */
export async function updateAgent(config: HubConfig, paths: HubPaths, { download = false, whenIdle = false, log = () => {}, waitMs = 120_000, steadyMs = 20_000 }: { /** Only gets the new versions. */ download?: boolean; /** Not while it works. */ whenIdle?: boolean; log?: (line: string) => void; waitMs?: number; steadyMs?: number } = {}): Promise<boolean | 'later'> {
  if (agentUpdating(paths)) throw new Error('The agent is being updated already.')
  if (connecting(paths)) throw new Error('This computer is being connected. Try again in a moment.')
  recover(paths)
  if (!outdated(paths)) return false
  const version = versionIn(PROGRAMS)!
  const before = read(paths)
  const goBack = unseen(paths) && before?.version === version && before.failed === 'switch'
  // After a swap that was cut off it does not run, and nobody else would start it again.
  const left = before?.admin && fs.existsSync(adminPaths(paths).envFile) ? before.admin : null
  const admin = (download ? null : await adminToo(paths)) ?? left
  const of = user(paths)!, from = of.plain ? of.kimaki : before?.from
  const its = { ...(admin && { admin }), ...(!download && from && { from }) }
  const say = (step: Step) => write(paths, { version, at: new Date().toISOString(), step, by: thisProcess(), ...its })
  const failed = (step: Step, goingBack = false) => write(paths, { version, at: new Date().toISOString(), failed: step, ...(goingBack && { by: thisProcess() }), ...((step === 'download' || goingBack || unseen(paths)) && its) })
  if (!downloaded(paths)) {
    say('download')
    log('Getting the new versions of Kimaki and OpenCode...')
    try {
      const got = await fetchPrograms(paths)
      drop(nextTo(paths, 'next'))
      await move(got, nextTo(paths, 'next'))
    } catch (error) {
      failed('download')
      throw error
    }
  }
  if (download) {
    write(paths, { version, at: new Date().toISOString(), ...its })
    return true
  }
  if (!goBack) say('switch')
  try {
    await swap(config, paths, { log, waitMs, steadyMs, goBack, admin, from, whenIdle, failed: () => failed('switch', true) })
  } catch (error) {
    if (error instanceof Busy) {
      // As before it began: the hub looks again in a minute, and Settings says since when it waits.
      const { step: _step, by: _by, ...was } = before?.version === version ? before : { version, at: new Date().toISOString() }
      write(paths, was)
      return 'later'
    }
    failed('switch')
    throw error
  }
  fs.rmSync(file(paths), { force: true })
  return true
}

async function swap(config: HubConfig, paths: HubPaths, { log, waitMs, steadyMs, goBack, admin, from, whenIdle, failed }: { log: (line: string) => void; waitMs: number; steadyMs: number; goBack: boolean; admin: Admin | null; from: string | undefined; whenIdle: boolean; failed: () => void }) {
  const { machine, envFile, kimaki } = user(paths)!
  const [own, next, old, before] = [ownPrograms(paths), nextTo(paths, 'next'), nextTo(paths, 'old'), nextTo(paths, 'before')]
  // Beside the programs that made them. A plain Kimaki has no folder here.
  const keeps = from ? before : old
  // The hub's OpenCode is only there when the person has none of his own.
  const ownOne = () => {
    const at = readEnv(envFile)['OPENCODE_PATH']
    return at?.startsWith(own + path.sep) && fs.existsSync(at) ? at : null
  }
  const stop = async () => {
    if (admin) await stopAgent({ name: await adminService(paths), pid: adminPaths(paths).pid, port: Number(readEnv(adminPaths(paths).envFile)['KIMAKI_LOCK_PORT']) })
    await stopDiscordSide(paths)
    await stopAgent({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid'), port: Number(readEnv(envFile)['KIMAKI_LOCK_PORT']) })
    // OpenCode runs on by itself.
    const { execFile } = await import('node:child_process')
    const opencode = ownOne()
    if (opencode) await new Promise<void>((resolve) => execFile(opencode, ['service', 'stop'], { timeout: 30_000, windowsHide: true }, () => resolve()))
  }
  const start = async (back = false) => {
    if (from) {
      const runs = kimakiCommand(back ? from : ownKimaki(paths))
      // The hub's own is named before its service starts it, and until that one is the old one's again: `unseen` goes by the name.
      if (!back) writeWhole(envFile, await runBy(paths, fs.readFileSync(envFile, 'utf8'), runs))
      serviceRuns(paths, runs)
    }
    // Its file may have another name in another version.
    const now = ownOpencode(paths)
    const env = fs.readFileSync(envFile, 'utf8')
    if (now && !fs.existsSync(readEnv(envFile)['OPENCODE_PATH'] ?? now)) writeWhole(envFile, env.replace(/^OPENCODE_PATH=.*$/m, () => envLine('OPENCODE_PATH', now)))
    // An admin agent on a Kimaki of its own is left alone, but it may have this OpenCode.
    const its = adminPaths(paths).envFile, has = fs.existsSync(its) ? readEnv(its)['OPENCODE_PATH'] : undefined
    if (now && inside(paths, has) && !fs.existsSync(has!)) writeWhole(its, fs.readFileSync(its, 'utf8').replace(/^OPENCODE_PATH=.*$/m, () => envLine('OPENCODE_PATH', now)))
    await kimakiSetup(config, paths, { machine, guilds: [], kimaki: !from ? kimaki : back ? from : ownKimaki(paths), service: true, extraArgs: [] })
    // Whether the new versions work is seen at the first one.
    await startDiscordSide(paths).catch((error: Error) => log(`Kimaki on Discord did not start: ${error.message}`))
    if (admin) await startAdmin(config, paths, !back && isPlain(paths, admin.command) ? kimakiCommand(ownKimaki(paths)) : admin.command, admin.service).catch((error: Error) => log(`The admin agent did not start: ${error.message}`))
  }
  const online = () => runs(config, paths, machine)
  const inPlace = unseen(paths)
  // Asked while they run, and before anything is stopped.
  const kept = inPlace ? [] : await databases(paths.root, ownOne(), admin !== null)
  if (!inPlace) roomToKeep(paths.root, kept)
  if (whenIdle && !inPlace && (await worksNow(config, paths))) throw new Busy()
  if (!goBack) log(`Starting the agent on ${machine} with the new versions...`)
  try {
    if (goBack) throw new Error('It had not come online with the new versions.')
    // Turned off between the two names, the computer came up with the plain one: that one online would pass for the hub's own.
    if (inPlace && from) await stop()
    if (!inPlace) {
      drop(old)
      await stop()
      if (from) fs.mkdirSync(before, { recursive: true, mode: 0o700 })
      await keepData(from ? before : own, kept)
      if (!current(paths)) {
        if (versionIn(own) === null) drop(own)
        else await move(own, old)
        await move(next, own)
      }
    }
    await start()
    const until = performance.now() + waitMs
    while (!(await online())) {
      if (performance.now() > until) throw new Error('It did not come online with the new versions.')
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    // An OpenCode that does not run would only show at his first question.
    const answers = performance.now() + waitMs
    const works = async () => {
      const opencode = ownOne()
      return opencode === null || (await opencodeWorks(opencode, own))
    }
    while (!(await works())) {
      if (performance.now() > answers) throw new Error('OpenCode does not work with the new versions.')
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    // One that ends again right away was online for a moment too. OpenCode alone may end once: its own client ends one that
    // does not answer for some seconds, as on a slow computer. The next one has to stay.
    for (let left = 3; ; ) {
      const first = opencodeRun()
      await new Promise((resolve) => setTimeout(resolve, steadyMs))
      if (!(await online())) throw new Error('It did not stay online with the new versions.')
      const good = await works()
      // After the look, which starts one that is not there: so one that ended before it or in it is seen too. One that ends in it
      // takes the look's own question with it, and that says nothing of the next one either.
      if (!ownOne() || opencodeRun() === first) {
        if (good) break
        throw new Error('OpenCode did not go on working with the new versions.')
      }
      if (--left === 0) throw new Error('OpenCode keeps ending with the new versions.')
    }
  } catch (error) {
    log(`${(error as Error).message} Going back to the versions it had.`)
    // Said first: a computer turned off now goes on with the old ones, and does not try these again.
    failed()
    await stop()
    // The old versions never run on what the new ones made of their databases: the hub comes here again (`unseen`).
    await giveBackData(keeps).catch((e: Error) => { throw new Error(`Its databases could not be put back yet: ${e.message}`) })
    // Named before an older copy takes the place again: with that one there nobody would come here a second time.
    if (from) {
      const runs = kimakiCommand(from)
      serviceRuns(paths, runs)
      writeWhole(envFile, await runBy(paths, fs.readFileSync(envFile, 'utf8'), runs))
    }
    if (fs.existsSync(old)) {
      drop(own)
      await move(old, own)
    }
    await start(true)
    dropData(own)
    drop(before)
    throw error
  }
  if (process.platform === 'win32') (await import('./leave.ts')).dropCopies(opencodeIn(old), ownOne())
  drop(old)
  // It works: only then may its way back go, and nobody goes back without what it had.
  fs.rmSync(file(paths), { force: true })
  drop(before)
}

const RETRY_DOWNLOAD_MS = 6 * 3_600_000

// Inside the running hub: what the copy needs only changes when the hub starts with another version.
export class AgentUpdate {
  private timer: NodeJS.Timeout | null = null
  private following: NodeJS.Timeout | null = null
  private machine: string | null = null
  private shown = 'null'

  constructor(private readonly hub: Hub, private readonly everyMs = 60_000, private readonly beginsMs = 10_000) {}

  private get paths() {
    return this.hub.options.paths
  }

  start() {
    this.look()
    if (this.machine) this.timer = setInterval(() => void this.tick().catch(() => {}), this.everyMs).unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  close() {
    this.stop()
    if (this.following) clearInterval(this.following)
    this.following = null
  }

  private look() {
    // While one of the jobs moves the folders, what is in place says nothing: one is being updated.
    if (agentUpdating(this.paths)) {
      this.machine ??= user(this.paths)?.machine ?? null
      return
    }
    recover(this.paths)
    this.machine = outdated(this.paths)
  }

  summary(): AgentUpdateState {
    if (!this.machine) return null
    const saved = read(this.paths)
    const ours = saved?.version === versionIn(PROGRAMS) ? saved : null
    const works = agentUpdating(this.paths)
    if (ours?.step === 'switch' && works) return { machine: this.machine, state: 'working' }
    if (ours?.failed) return { machine: this.machine, state: 'failed' }
    return { machine: this.machine, state: 'waiting', ...(ours && !ours.step && !works && this.atWork() && { since: Date.parse(ours.at) }) }
  }

  private tell() {
    const now = JSON.stringify(this.summary())
    if (now === this.shown) return
    this.shown = now
    this.hub.events.send('HUB_UPDATE', this.hub.updates.summary(), { hubOwner: true })
  }

  /** Yes as well while the hub does not know: a hub that just started has not read the chats yet. */
  atWork(): boolean {
    return !this.machine || !this.hub.sessions.warmed || atWork(this.hub, [this.machine, ADMIN_MACHINE])
  }

  async tick(): Promise<void> {
    this.look()
    this.tell()
    if (!this.machine) return this.stop()
    if (agentUpdating(this.paths) || connecting(this.paths) || updating(this.paths)) return
    // Its agent may not even run: nothing to wait for.
    if (unseen(this.paths)) return this.run([])
    const saved = read(this.paths)
    if (saved?.version === versionIn(PROGRAMS) && (saved.failed === 'switch' || (saved.failed === 'download' && Date.now() - Date.parse(saved.at) < RETRY_DOWNLOAD_MS))) return
    if (!downloaded(this.paths)) return this.run(['--download'])
    if (this.atWork()) return
    return this.run(['--when-idle'])
  }

  /** The owner does not want to wait: what the agent works on ends. Or he tries again: new versions that are not here are got first, and wait like any. */
  async now(): Promise<void> {
    this.look()
    if (!this.machine) throw new HttpError(409, 'The agent has its new version.')
    if (agentUpdating(this.paths) || connecting(this.paths) || updating(this.paths)) throw new HttpError(409, 'An update is running already.')
    await this.run(downloaded(this.paths) || unseen(this.paths) ? [] : ['--download'])
    // The answer says what the job does: it writes that within moments.
    for (let i = 0; i < 40 && !agentUpdating(this.paths); i++) await new Promise((resolve) => setTimeout(resolve, 200))
  }

  // The owner's page hears how a job goes, and how it ended.
  private async run(flags: string[]) {
    await this.begin(flags)
    if (this.following) clearInterval(this.following)
    const began = performance.now()
    this.following = setInterval(() => {
      const over = !agentUpdating(this.paths) && performance.now() - began > this.beginsMs
      if (over) {
        clearInterval(this.following!)
        this.following = null
        this.look()
        // They are here: an agent that rests gets them now, not at the next look. A job that never came that far waits for that one.
        if (flags.includes('--download') && downloaded(this.paths)) void this.tick().catch(() => {})
      }
      this.tell()
    }, 1000).unref()
  }

  protected async begin(flags: string[]) {
    if (loadConfig(this.paths)) await updateApart(this.paths, flags)
  }
}
