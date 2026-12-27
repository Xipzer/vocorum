// Machines' live numbers per machine (CPU per core, memory, disk) and the tail of its Kimaki
// log, both from the machine's bot (docs/terminal.md).
// Numbers are sampled only while someone looks: the first GET /client/machines/live asks the bots
// to send every 10 s (MACHINE_STATS {every_s: 10} over the gateway), and they are told to stop
// (every_s: 0) 30 s after the last look. A bot sends its first numbers one interval after it is asked,
// so it is asked for them at one second, and for every ten once they are here. The hub keeps the newest
// sample of each machine in memory, and gives it out only while it is live.
// A log is asked for when the app asks (MACHINE_LOG {request, lines}) and answered by the bot with
// PUT /hub/machines/log/<request>; every line passes the secret masker.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { MachineAsk } from './machine-ask.ts'
import { maskSecrets } from './mask-secrets.ts'
import type { ServiceStatus } from './services.ts'

export const STATS_FEATURE = 'machine-stats'
export const LOG_FEATURE = 'machine-log'
export const MACHINE_SERVICES_FEATURE = 'machine-services'
const EVERY_S = 10
const WATCH_MS = 30_000
// Three intervals without a word: these are not the machine's numbers any more.
const LIVE_MS = 3 * EVERY_S * 1000
// How long the first look waits for the first numbers.
const FIRST_MS = 2_500
// While watched the hub says so again this often, and a bot stops by itself 60 s after the last:
// a hub that stopped or crashed never leaves a machine sampling.
const RESAY_MS = 30_000
const LOG_MS = 5_000
const LOG_LINES = 200

type Sample = { cpu: number[]; mem: { used: number; total: number }; disk: { used: number; total: number }; at: number }
/** A service of another machine, to look at. */
export type MachineService = { unit: string; description: string; status: ServiceStatus; since: string | null; memory: number | null; restarts: number; error: string | null }
const SERVICES_MS = 10_000, MOST_SERVICES = 300
/** Its agent answered that it cannot tell, as on Windows: not one that is away, or slow. */
class CannotTell extends HttpError {
  readonly reason = 'cannot_tell'
}
export type LogLine = { at: number; level: 'info' | 'warn' | 'error'; text: string }

export class MachineLive {
  private samples = new Map<string, Sample>()
  private lastLook = 0
  private lastSaid = 0
  private on = false
  // Machines asked for their first numbers, and the look that waits for them.
  private starting = new Set<string>()
  private first: { done: Promise<void>; go: () => void; timer: NodeJS.Timeout } | null = null
  private stopper: NodeJS.Timeout | null = null
  private readonly log: MachineAsk<LogLine[]>
  private readonly services: MachineAsk<MachineService[] | null>

  constructor(private readonly hub: Hub) {
    this.log = new MachineAsk(hub, { event: 'MACHINE_LOG', feature: LOG_FEATURE, waitMs: LOG_MS, away: { status: 409, message: 'The machine is offline, or its Kimaki does not send its log yet' } })
    this.services = new MachineAsk(hub, { event: 'MACHINE_SERVICES', feature: MACHINE_SERVICES_FEATURE, waitMs: SERVICES_MS, away: { status: 409, message: 'The machine is offline, or its Kimaki does not send its services yet' } })
  }

  stop() {
    if (this.stopper) clearTimeout(this.stopper)
    this.stopper = null
    this.started()
  }

  private start(machine: string) {
    if (this.dispatch(machine, 'MACHINE_STATS', { every_s: 1 }, STATS_FEATURE)) this.starting.add(machine)
  }

  private started() {
    if (!this.first) return
    clearTimeout(this.first.timer)
    this.first.go()
    this.first = null
  }

  private dispatch(machine: string | null, t: string, d: Record<string, unknown>, feature: string) {
    return this.hub.queues.dispatch(machine, t, d, feature)
  }

  // A look at Machines: sampling on, and off again 30 s after the last one (the looks are
  // timed on the monotonic clock).
  private watched() {
    this.lastLook = performance.now()
    if (!this.on) {
      this.on = true
      this.lastSaid = this.lastLook
      for (const machine of new Set([...this.hub.botTokens.values()].map((m) => m.toLowerCase()))) this.start(machine)
      if (this.starting.size) {
        const { promise: done, resolve: go } = Promise.withResolvers<void>()
        this.first = { done, go, timer: setTimeout(() => this.started(), FIRST_MS) }
      }
    } else if (this.lastLook - this.lastSaid >= RESAY_MS) {
      this.lastSaid = this.lastLook
      this.starting.clear()
      this.dispatch(null, 'MACHINE_STATS', { every_s: EVERY_S }, STATS_FEATURE)
    }
    if (this.stopper) clearTimeout(this.stopper)
    this.stopper = setTimeout(() => this.unwatched(), WATCH_MS)
    this.stopper.unref()
  }

  private unwatched() {
    this.stopper = null
    if (performance.now() - this.lastLook < WATCH_MS) return
    this.on = false
    this.starting.clear()
    this.dispatch(null, 'MACHINE_STATS', { every_s: 0 }, STATS_FEATURE)
  }

  // A bot that says hello while Machines is watched starts sending at once.
  helloed(machine: string) {
    if (this.on) this.start(machine.toLowerCase())
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const name = machine.toLowerCase()
    if (pathname === '/hub/machines/stats' && req.method === 'PUT') {
      const body = await readJson(req)
      const pair = (value: unknown, field: string) => {
        const o = value as { used?: unknown; total?: unknown } | null
        if (!o || typeof o !== 'object' || !finite(o.used) || !finite(o.total) || (o.total as number) < 0 || (o.used as number) < 0) throw new HttpError(400, `${field} is {used, total} in bytes`)
        return { used: o.used as number, total: o.total as number }
      }
      const cpu = Array.isArray(body['cpu']) && body['cpu'].length <= 1024 && body['cpu'].every((c) => finite(c) && (c as number) >= 0 && (c as number) <= 100) ? (body['cpu'] as number[]) : bad('cpu is a list of percentages, one per core')
      this.samples.set(name, { cpu, mem: pair(body['mem'], 'mem'), disk: pair(body['disk'], 'disk'), at: Date.now() })
      if (this.starting.delete(name)) {
        if (this.on) this.dispatch(name, 'MACHINE_STATS', { every_s: EVERY_S }, STATS_FEATURE)
        if (!this.starting.size) this.started()
      }
      return { every_s: this.on ? EVERY_S : 0 }
    }
    let params: Record<string, string> | null
    if ((params = match('/hub/machines/log/:request', pathname)) && req.method === 'PUT') {
      const done = this.log.asked(params['request']!, name)
      const body = await readJson(req)
      const lines = Array.isArray(body['lines']) ? body['lines'] : bad('lines must be a list')
      const levels = new Set(['info', 'warn', 'error'])
      done(lines.slice(-LOG_LINES).map((l, i) => {
        const o = l as Record<string, unknown>
        if (!o || typeof o !== 'object' || typeof o['text'] !== 'string') bad(`lines[${i}].text must be text`)
        return { at: finite(o['at']) ? (o['at'] as number) : 0, level: levels.has(o['level'] as string) ? (o['level'] as LogLine['level']) : 'info', text: maskSecrets((o['text'] as string).slice(0, 4096)) }
      }))
      return {}
    }
    if ((params = match('/hub/machines/services/:request', pathname)) && req.method === 'PUT') {
      const done = this.services.asked(params['request']!, name)
      const body = await readJson(req)
      if (body['error'] !== undefined) return done(null), {}
      done((Array.isArray(body['services']) ? body['services'] : bad('services must be a list')).slice(0, MOST_SERVICES).map(serviceIn))
      return {}
    }
    throw new HttpError(404, 'Not found')
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/machines/live' && !/^\/client\/machines\/[^/]+\/(?:log|services)$/.test(pathname)) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees the machines')
    if (req.method !== 'GET') throw new HttpError(405, 'GET only')
    if (pathname === '/client/machines/live') {
      this.watched()
      await this.first?.done
      // By the machine's own spelling ("Studio"), as every list of machines has it; samples are kept by the lower-cased name.
      const names = new Map([...this.hub.botTokens.values()].map((m) => [m.toLowerCase(), m]))
      return { every_s: EVERY_S, machines: [...names].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([key, name]) => {
        const sample = this.samples.get(key)
        return sample && Date.now() - sample.at < LIVE_MS ? [{ name, ...sample }] : []
      }) }
    }
    const machine = decodeURIComponent(pathname.split('/')[3]!).toLowerCase()
    if (pathname.endsWith('/services')) {
      const services = await this.services.ask(machine, {})
      if (!services) throw new CannotTell(409, 'The machine cannot tell its services')
      return { services }
    }
    return { lines: await this.log.ask(machine, { lines: LOG_LINES }) }
  }
}

const STATUSES = new Set(['running', 'waiting', 'stopped', 'failed', 'restarting', 'starting'])
const said = (value: unknown, most: number) => (typeof value === 'string' && value.trim() ? maskSecrets(value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 4096)).slice(0, most) : '')
/** A service as a machine's bot says it: only the fields known here, its words masked. */
function serviceIn(value: unknown, i: number): MachineService {
  const o = value as Record<string, unknown>
  if (!o || typeof o !== 'object' || typeof o['unit'] !== 'string' || !/^[\w@.:-]{1,256}$/.test(o['unit']) || !STATUSES.has(o['status'] as string)) throw new HttpError(400, `services[${i}] needs a unit and a status`)
  const since = typeof o['since'] === 'string' ? Date.parse(o['since']) : NaN
  return {
    unit: o['unit'], status: o['status'] as ServiceStatus, description: said(o['description'], 200), error: said(o['error'], 200) || null,
    since: Number.isNaN(since) ? null : new Date(since).toISOString(), memory: finite(o['memory']) && (o['memory'] as number) > 0 ? (o['memory'] as number) : null, restarts: finite(o['restarts']) ? (o['restarts'] as number) : 0,
  }
}

const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
const bad = (message: string): never => {
  throw new HttpError(400, message)
}
