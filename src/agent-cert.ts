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

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { hubCertificate, mendedEnv, TRUSTED, trustsAnother, type HubConfig, type HubPaths } from './config.ts'
import type { Hub } from './hub.ts'
import { ADMIN_MACHINE } from './machine-names.ts'
import { agentRuns, agentServiceName, definedFor, readEnv, restartAgent } from './platform.ts'
import { writeWhole } from './whole-file.ts'

/** `starting`: the hub is starting this one again, so one that is stopped now is not one the person stopped. */
type Noted = { reads: Record<string, string>; starting?: string }
const file = (paths: HubPaths) => path.join(paths.root, 'agent-cert.json')
const noted = (paths: HubPaths): Noted => {
  try { return { reads: {}, ...(JSON.parse(fs.readFileSync(file(paths), 'utf8')) as Partial<Noted>) } } catch { return { reads: {} } }
}
const note = (paths: HubPaths, now: Noted) => writeWhole(file(paths), JSON.stringify(now))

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
  return mendedEnv(env, config.port, his ? null : ca)
}

/** Whether this agent runs with less than it would read at a start now; null: nobody can say yet. One that does not run
 *  reads it when it starts, whoever starts it: that is noted. So it is asked before each start too. */
export async function needsStart(paths: HubPaths, config: HubConfig, machine: string): Promise<boolean | null> {
  const service = agentOf(paths, machine), ca = hubCertificate(config, paths)
  if (!ca || readEnv(service.envFile)[TRUSTED] !== ca) return false
  // Made while the hub starts.
  if (!fs.existsSync(ca)) return null
  const now = noted(paths), reads = read(ca)
  if (now.reads[machine] === reads) return false
  if (now.starting === machine) return true
  const how = definedFor(service, TRUSTED), runs = await agentRuns(service)
  if (runs === null) return null
  // An earlier version wrote it into the service alone: what that started has the certificate that was there by then.
  if (runs && !(how?.value === ca && how.at > fs.statSync(ca).mtimeMs)) return how !== null
  note(paths, { ...now, reads: { ...now.reads, [machine]: reads } })
  return false
}
const read = (ca: string) => crypto.createHash('sha256').update(ca).update(fs.readFileSync(ca)).digest('hex').slice(0, 16)

/** One of these works, or asks something: a question he has not answered is lost with its turn, so it counts as work. So
 *  does a subagent that goes on while its agent rests; a shell left running does not, one can go on for weeks. */
export function atWork(hub: Hub, machines: string[]): boolean {
  const names = machines.map((name) => name.toLowerCase())
  return hub.sessions.list().some((s) => s.machine && names.includes(s.machine.toLowerCase()) && (s.state === 'busy' || s.state === 'waiting' || s.activity?.workers))
}

export class AgentCertificates {
  private timer: NodeJS.Timeout | null = null
  private closed = false
  private looking = false
  private readonly hub: Hub
  private readonly everyMs: number

  // Written out: join-computer.ts loads this file, on Node alone.
  constructor(hub: Hub, everyMs = 60_000) {
    this.hub = hub
    this.everyMs = everyMs
  }

  /** One of them has yet to be started again. */
  get waiting() {
    return this.timer !== null
  }

  private machines() {
    return fs.readdirSync(this.hub.options.paths.root).filter((name) => name.endsWith('.env')).map((name) => name.slice(0, -4))
  }

  async start(): Promise<void> {
    const { paths, config } = this.hub.options
    for (const machine of this.machines()) {
      const at = path.join(paths.root, `${machine}.env`)
      // One it may not read, or a full disk, does not keep the hub from starting.
      try {
        const env = fs.readFileSync(at, 'utf8')
        const next = mendedFor(paths, config, machine, env, false)
        if (next !== env) writeWhole(at, next)
      } catch (error) {
        console.error(`[agents] ${at} could not be brought up to date: ${(error as Error).message}`)
      }
    }
    // Which of them work is known once they are back on the hub that has just started: started again at a later look.
    if ((await this.behind()).length && !this.closed) this.timer = setInterval(() => void this.tick(), this.everyMs).unref()
  }

  close() {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async behind(): Promise<Array<{ machine: string; known: boolean }>> {
    const { paths, config } = this.hub.options, found = []
    for (const machine of this.machines()) {
      const needs = await needsStart(paths, config, machine).catch((error: Error) => {
        console.error(`[agents] ${machine}: ${error.message}`)
        return false
      })
      if (needs !== false) found.push({ machine, known: needs !== null })
    }
    return found
  }

  async tick(): Promise<void> {
    if (!this.timer || this.looking) return
    this.looking = true
    try {
      const behind = await this.behind()
      let left = behind.length
      for (const { machine, known } of behind) if (known && await this.again(machine)) left--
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
    const { paths, config } = this.hub.options, service = agentOf(paths, machine)
    const [{ agentUpdating }, { connecting }, { updating }] = await Promise.all([import('./agent-update.ts'), import('./connect-machine.ts'), import('./updates.ts')])
    // Whoever is at it starts the agent himself, or ends the hub in the middle of this.
    if (this.closed || agentUpdating(paths) || connecting(paths) || updating(paths) || atWork(this.hub, [machine])) return false
    const reads = read(hubCertificate(config, paths)!)
    note(paths, { ...noted(paths), starting: machine })
    try {
      await restartAgent({ ...service, port: Number(readEnv(service.envFile)['KIMAKI_LOCK_PORT']) })
    } catch (error) {
      console.error(`[agents] ${machine} could not be started again, and is tried again: ${(error as Error).message}`)
      return false
    }
    const { starting: _, ...now } = noted(paths)
    note(paths, { ...now, reads: { ...now.reads, [machine]: reads } })
    console.log(`[agents] ${machine} was started again: it trusts the certificate the hub has for your devices`)
    return true
  }
}
