// The Dashboard's live numbers per machine (CPU per core, memory, disk) and the tail of its Kimaki
// log, both from the machine's bot (docs/terminal.md).
// Numbers are sampled only while someone looks: the first GET /client/machines/live asks the bots
// to send every 10 s (MACHINE_STATS {every_s: 10} over the gateway), and they are told to stop
// (every_s: 0) 30 s after the last look. A bot sends its first numbers one interval after it is asked,
// so it is asked for them at one second, and for every ten once they are here. The hub keeps the newest
// sample of each machine in memory, and gives it out only while it is live.
// A log is asked for when the app asks (MACHINE_LOG {request, lines}) and answered by the bot with
// PUT /hub/machines/log/<request>; every line passes the secret masker.

import crypto from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'

export const STATS_FEATURE = 'machine-stats'
export const LOG_FEATURE = 'machine-log'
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
type LogLine = { at: number; level: 'info' | 'warn' | 'error'; text: string }

export class MachineLive {
  private samples = new Map<string, Sample>()
  private lastLook = 0
  private lastSaid = 0
  private on = false
  // Machines asked for their first numbers, and the look that waits for them.
  private starting = new Set<string>()
  private first: { done: Promise<void>; go: () => void; timer: NodeJS.Timeout } | null = null
  private stopper: NodeJS.Timeout | null = null
  private logs = new Map<string, { machine: string; done: (lines: LogLine[]) => void }>()

  constructor(private readonly hub: Hub) {}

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

  // A look at the Dashboard: sampling on, and off again 30 s after the last one (the looks are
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

  // A bot that says hello while the Dashboard is watched starts sending at once.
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
      const waiting = this.logs.get(params['request']!)
      if (!waiting || waiting.machine !== name) throw new HttpError(404, 'No log was asked for under that id')
      const body = await readJson(req)
      const lines = Array.isArray(body['lines']) ? body['lines'] : bad('lines must be a list')
      const levels = new Set(['info', 'warn', 'error'])
      waiting.done(lines.slice(-LOG_LINES).map((l, i) => {
        const o = l as Record<string, unknown>
        if (!o || typeof o !== 'object' || typeof o['text'] !== 'string') bad(`lines[${i}].text must be text`)
        return { at: finite(o['at']) ? (o['at'] as number) : 0, level: levels.has(o['level'] as string) ? (o['level'] as LogLine['level']) : 'info', text: maskSecrets((o['text'] as string).slice(0, 4096)) }
      }))
      return {}
    }
    throw new HttpError(404, 'Not found')
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/machines/live' && !/^\/client\/machines\/[^/]+\/log$/.test(pathname)) return undefined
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
    const request = crypto.randomBytes(9).toString('base64url')
    const answer = new Promise<LogLine[] | null>((resolve) => {
      const timer = setTimeout(() => (this.logs.delete(request), resolve(null)), LOG_MS)
      this.logs.set(request, { machine, done: (lines) => (clearTimeout(timer), this.logs.delete(request), resolve(lines)) })
    })
    if (this.dispatch(machine, 'MACHINE_LOG', { request, lines: LOG_LINES }, LOG_FEATURE) === 0) {
      this.logs.delete(request)
      throw new HttpError(409, 'The machine is offline, or its Kimaki does not send its log yet')
    }
    const lines = await answer
    if (!lines) throw new HttpError(504, 'The machine did not answer in time')
    return { lines }
  }
}

const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
const bad = (message: string): never => {
  throw new HttpError(400, message)
}
