// The agents on the hub's own computer and the certificate the hub makes for the person's devices (ca.ts). Once those come
// in, the hub names its files by their address, and an agent that does not trust the certificate gets none of them: no
// picture, no voice note.
//
// Trust is one line in the agent's env file, NODE_EXTRA_CA_CERTS, as every way of starting it reads that file. Node reads
// the certificate when it starts, and the usual order is the agent first and the devices later, or new devices with a new
// certificate. So each start of the hub, which is also when it begins to serve another certificate, looks at both:
//
//   the env files are mended ─▶ an agent that runs since before is started again, once, when it has nothing to do
//
// agent-cert.json says which certificate each of them reads, so a hub that starts again leaves them alone.
//
// The same start gives an agent the hub's Node.js, where the computer has none that it finds (platform.ts agentAfter): at the
// end of the PATH in what starts it. An agent that runs since before that is in `older`, and one start again serves both.
// On Windows it also sees to it that this Node.js has an npm that runs there (dropScripts), which needs no start again.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { envLine, hubCertificate, isHere, mendedEnv, quotedPaths, TRUSTED, trustsAnother, type HubConfig, type HubPaths } from './config.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import type { Hub } from './hub.ts'
import { ADMIN_MACHINE } from './machine-names.ts'
import { agentRuns, agentServiceName, definedFor, defineMore, dropScripts, heldAsItWas, agentAfter, readEnv, restartAgent } from './platform.ts'
import { writeWhole } from './whole-file.ts'

/** `starting`: these are being started again, and by which process. One that is stopped now, and whose process is gone, is
 *  not one the person stopped. */
type Noted = { reads: Record<string, string>; /** Run since before what starts them was changed. */ older?: string[]; starting?: Record<string, ReturnType<typeof thisProcess> | null> }
const file = (paths: HubPaths) => path.join(paths.root, 'agent-cert.json')
const noted = (paths: HubPaths): Noted => {
  try { return { reads: {}, ...(JSON.parse(fs.readFileSync(file(paths), 'utf8')) as Partial<Noted>) } } catch { return { reads: {} } }
}
const note = (paths: HubPaths, now: Noted) => writeWhole(file(paths), JSON.stringify(now))

/** Null: nobody is starting it again. */
const startedBy = (now: Noted, machine: string): 'somebody' | 'nobody any more' | null => {
  const by = now.starting?.[machine]
  return by === undefined ? null : by && stillRuns(by) ? 'somebody' : 'nobody any more'
}

const machinesIn = (paths: HubPaths) => fs.readdirSync(paths.root).filter((name) => name.endsWith('.env')).map((name) => name.slice(0, -4))
const agentOf = (paths: HubPaths, machine: string) => {
  const admin = machine === ADMIN_MACHINE
  return { name: agentServiceName(paths, admin), pid: path.join(paths.root, admin ? 'admin-kimaki.pid' : 'kimaki.pid'), envFile: path.join(paths.root, `${machine}.env`) }
}

/** An agent's env file with what is written today. `starts`: the hub starts it with this file now. */
export function mendedFor(paths: HubPaths, config: HubConfig, machine: string, env: string, starts = true): string {
  const ca = hubCertificate(config, paths), how = definedFor(agentOf(paths, machine), TRUSTED)
  // The file wins over the service, so one the person named there would be lost. What he starts in a way of his own, with
  // this file, the hub cannot look into: he may name one there.
  const his = how ? Boolean(ca && how.value && trustsAnother(how.value, ca)) : !starts
  return mendedEnv(how || starts ? quotedPaths(env) : env, config.port, his ? null : ca)
}

/** Brings its env file up to date; what kept it from that, else null. */
function mendFile(paths: HubPaths, config: HubConfig, machine: string): string | null {
  const { envFile } = agentOf(paths, machine)
  try {
    const env = fs.readFileSync(envFile, 'utf8')
    const next = mendedFor(paths, config, machine, env, false)
    if (next !== env) writeWhole(envFile, next)
    return null
  } catch (error) {
    return `${envFile} could not be brought up to date: ${(error as Error).message}`
  }
}

const lacksNode = (paths: HubPaths, machine: string) => defineMore(agentOf(paths, machine), 'PATH', (PATH) => agentAfter(PATH))
/** What starts it gives it a Node.js from its next start on. */
async function mendPath(paths: HubPaths, machine: string): Promise<void> {
  const write = lacksNode(paths, machine)
  if (!write) return
  const now = noted(paths)
  note(paths, { ...now, older: [...new Set([...(now.older ?? []), machine])] })
  try { await write() } catch (error) {
    // What starts it cannot be written, as where a system makes such files itself: a start again gives it nothing.
    if (lacksNode(paths, machine)) note(paths, { ...now, older: now.older ?? [] })
    throw error
  }
}

/** The certificate it would read at a start now. Null: none of the hub's; undefined: that one is made while the hub starts. */
function readsNow(paths: HubPaths, config: HubConfig, machine: string): string | null | undefined {
  const ca = hubCertificate(config, paths)
  if (!ca || readEnv(agentOf(paths, machine).envFile)[TRUSTED] !== ca) return null
  return fs.existsSync(ca) ? read(ca) : undefined
}
/** As it is noted once it has started with that. */
const startedNow = (now: Noted, machine: string, reads: string | null | undefined): Noted =>
  ({ ...now, reads: reads ? { ...now.reads, [machine]: reads } : now.reads, older: (now.older ?? []).filter((name) => name !== machine) })
const upToDate = (now: Noted, machine: string, reads: string | null | undefined) => !now.older?.includes(machine) && (!reads || now.reads[machine] === reads)

/** Whether this agent runs with less than it would read at a start now; null: nobody can say yet. One that does not run
 *  reads it when it starts, whoever starts it: that is noted. So it is asked before each start too. */
export async function needsStart(paths: HubPaths, config: HubConfig, machine: string): Promise<boolean | null> {
  const service = agentOf(paths, machine), ca = hubCertificate(config, paths)
  const now = noted(paths), reads = readsNow(paths, config, machine), older = now.older?.includes(machine)
  if (reads === undefined) return null
  if (upToDate(now, machine, reads)) return false
  const by = startedBy(now, machine)
  if (by) return by === 'somebody' ? null : true
  const how = definedFor(service, TRUSTED), runs = await agentRuns(service)
  if (runs === null) return null
  // An earlier version wrote it into the service alone: what that started has the certificate that was there by then.
  if (runs && (older || !(ca && how?.value === ca && how.at > fs.statSync(ca).mtimeMs))) return how !== null
  if (!runs && older && await heldAsItWas(service)) return null
  note(paths, startedNow(noted(paths), machine, reads))
  return false
}
const read = (ca: string) => crypto.createHash('sha256').update(ca).update(fs.readFileSync(ca)).digest('hex').slice(0, 16)

/** One of these works, or its run waits for an answer: that is lost with the run. So does a subagent that goes on while
 *  its agent rests; a shell left running does not, one can go on for weeks. A question in a chat whose run is over does
 *  not either: it is still there afterwards. Where the agent does not say what it does, any open question counts. */
export function atWork(hub: Hub, machines: string[]): boolean {
  const names = machines.map((name) => name.toLowerCase())
  return hub.sessions.list().some((s) => s.machine && names.includes(s.machine.toLowerCase()) &&
    (s.state === 'busy' || s.activity?.workers || (s.state === 'waiting' && (hub.sessions.activity.get(s.machine, s.id)?.waiting ?? true))))
}

/** Whoever does one of these starts the agent himself, or ends the hub in the middle of it. */
async function underWay(paths: HubPaths): Promise<string | null> {
  const [{ agentUpdating }, { connecting }, { updating }] = await Promise.all([import('./agent-update.ts'), import('./connect-machine.ts'), import('./updates.ts')])
  if (updating(paths)) return 'Vocorum is being updated. Try again when that is done.'
  if (agentUpdating(paths)) return 'The agent is being updated. Try again when that is done.'
  return connecting(paths) ? 'This computer is being connected. Try again when that is done.' : null
}

/** Starts it again; why it could not, else null. What it is noted for keeps every other process from doing the same. */
async function startAgain(paths: HubPaths, config: HubConfig, machine: string): Promise<string | null> {
  const service = agentOf(paths, machine), reads = readsNow(paths, config, machine)
  const starting = (by: ReturnType<typeof thisProcess> | null) => {
    const now = noted(paths)
    note(paths, { ...now, starting: { ...now.starting, [machine]: by } })
  }
  starting(thisProcess())
  try {
    await restartAgent({ ...service, port: Number(readEnv(service.envFile)['KIMAKI_LOCK_PORT']) })
  } catch (error) {
    starting(null)
    return `It could not be started again: ${(error as Error).message}`
  }
  const now = noted(paths), { [machine]: _, ...others } = now.starting ?? {}
  note(paths, { ...startedNow(now, machine, reads), starting: others })
  return null
}

/** A bundle of his own may have the hub's among its certificates. */
const holds = (file: string, ca: string) => {
  const bare = (at: string) => fs.readFileSync(at, 'utf8').replace(/\s/g, '')
  try { return bare(file).includes(bare(ca)) } catch { return false }
}

export type Mended = { machine: string; started: boolean; why?: string }

/** The person pressed Repair, as an agent of this computer did not get a file: the env files are mended, and each agent that
 *  runs is started again at once. Its Kimaki alone is, so what it works on goes on. In the hub, or in a command beside it. */
export async function mendAgentTrust(paths: HubPaths, config: HubConfig): Promise<Mended[]> {
  // One this person may not read is no agent of his.
  const here = machinesIn(paths).filter((machine) => { try { return isHere(fs.readFileSync(agentOf(paths, machine).envFile, 'utf8')) } catch { return false } })
  const busy = await underWay(paths), mended: Mended[] = []
  for (const machine of here) {
    const why = busy ?? await mendNow(paths, config, machine).catch((error: Error) => error.message)
    mended.push({ machine, started: why === null, ...(why !== null && { why }) })
  }
  return mended
}

/** Why it was not started again, else null. */
async function mendNow(paths: HubPaths, config: HubConfig, machine: string): Promise<string | null> {
  const service = agentOf(paths, machine), ca = hubCertificate(config, paths)
  if (!ca) return 'The hub lets no other device in, so its files need no certificate.'
  if (!fs.existsSync(ca)) return 'The hub has not made its certificate yet. Restart the hub, then try again.'
  const how = definedFor(service, TRUSTED)
  // What he starts in a way of his own is his to change, this file too.
  const failed = how && mendFile(paths, config, machine)
  if (failed) return failed
  const named = readEnv(service.envFile)[TRUSTED] ?? how?.value
  if (named && named !== ca && !holds(named, ca)) return `It uses a certificate file of your own, ${named}, and the hub's certificate is not in it. Add what is in ${ca} to that file, then try again.`
  if (!how && named) return 'The hub did not start this agent. Stop it and start it again yourself: it then trusts the hub\'s certificate.'
  if (!how) return `The hub did not start this agent, so it changes nothing there. Have it start with ${envLine(TRUSTED, ca)}. If it names a certificate file of its own already, add what is in ${ca} to that file instead. Then start it again.`
  const runs = await agentRuns(service)
  // From here to the note that it is being started nothing else has a turn.
  const now = noted(paths), by = startedBy(now, machine)
  if (by === 'somebody') return 'It is being started again already.'
  if (by === null && runs === null) return 'This computer does not say whether the agent runs. Try again in a moment.'
  if (by === null && !runs) {
    note(paths, { ...now, reads: { ...now.reads, [machine]: read(ca) } })
    return 'It is not running. It trusts the hub\'s certificate from its next start.'
  }
  return startAgain(paths, config, machine)
}

export class AgentCertificates {
  private timer: NodeJS.Timeout | null = null
  private closed = false
  private looking = false
  private readonly hub: Hub
  private readonly everyMs: number
  private readonly settleMs: number

  // Written out: join-computer.ts loads this file, on Node alone.
  constructor(hub: Hub, everyMs = 60_000, settleMs = 2_000) {
    this.hub = hub
    this.everyMs = everyMs
    this.settleMs = settleMs
  }

  /** One of them has yet to be started again. */
  get waiting() {
    return this.timer !== null
  }

  async start(): Promise<void> {
    const { paths, config } = this.hub.options
    dropScripts()
    for (const machine of machinesIn(paths)) {
      // One it may not read, or a full disk, does not keep the hub from starting.
      const failed = mendFile(paths, config, machine)
      if (failed) console.error(`[agents] ${failed}`)
      await mendPath(paths, machine).catch((error: Error) => console.error(`[agents] ${machine} could not be given Node.js: ${error.message}`))
    }
    // Which of them work is known once they are back on the hub that has just started: started again at a later look.
    const behind = await this.behind()
    if (!behind.length || this.closed) return
    this.timer = setInterval(() => void this.tick(), this.everyMs).unref()
    for (const { machine } of behind) void this.whenBack(machine)
  }

  /** The person has just let his devices in and sends a picture from the first of them: his agent is not left without the
   *  certificate until the next look. */
  private async whenBack(machine: string) {
    // Back, and it has told what it works on, and the hub knows of its chats: after a crash that takes a while.
    const { queues, sessions } = this.hub, there = () => queues.connected(machine) && sessions.warmed && sessions.activity.get(machine, '')
    for (const until = performance.now() + this.everyMs; !there(); await pause(250, undefined, { ref: false })) if (!this.timer || performance.now() > until) return
    await pause(this.settleMs, undefined, { ref: false })
    await this.tick(machine)
  }

  close() {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async behind(): Promise<Array<{ machine: string; known: boolean }>> {
    const { paths, config } = this.hub.options, found = []
    for (const machine of machinesIn(paths)) {
      const needs = await needsStart(paths, config, machine).catch((error: Error) => {
        console.error(`[agents] ${machine}: ${error.message}`)
        return false
      })
      if (needs !== false) found.push({ machine, known: needs !== null })
    }
    return found
  }

  async tick(only?: string): Promise<void> {
    while (only && this.looking) await pause(100, undefined, { ref: false })
    if (!this.timer || this.looking) return
    this.looking = true
    try {
      const behind = await this.behind()
      let left = behind.length
      for (const { machine, known } of behind) if (known && (!only || machine === only) && await this.again(machine)) left--
      if (!left && this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    } catch (error) {
      console.error('[agents]', (error as Error).message)
    } finally {
      this.looking = false
    }
  }

  private async again(machine: string): Promise<boolean> {
    const { paths, config } = this.hub.options
    // After a crash nobody is known to work until the chats are read.
    if (await underWay(paths) || this.closed || !this.hub.sessions.warmed || atWork(this.hub, [machine])) return false
    // He may have pressed Repair since this look began.
    const now = noted(paths)
    if (upToDate(now, machine, readsNow(paths, config, machine))) return true
    if (startedBy(now, machine) === 'somebody') return false
    const failed = await startAgain(paths, config, machine)
    if (failed) console.error(`[agents] ${machine}: ${failed}`)
    else console.log(`[agents] ${machine} was started again, with what the hub gives it now`)
    return failed === null
  }
}
