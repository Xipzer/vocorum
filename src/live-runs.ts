// What a thread's agent is doing right now, as it happens: its reasoning text and its tools, sent by
// the machine's hub bot as often as they change (docs/live-runs.md). Kept in memory for the run
// only: nothing is stored, and the thread's messages are untouched (the finished run's own lines
// stay as the bot posts them). The windows that show the thread get each change as THREAD_LIVE.

import type http from 'node:http'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { readBody, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './workspace-board.ts'

export const LIVE_FEATURE = 'live'
const TOOL_STATES = new Set(['running', 'done', 'failed'])
// A run the bot stopped telling about (it crashed, or lost its connection) is let go.
const STALE_MS = 10 * 60_000
const ID = /^[A-Za-z0-9_.:-]{1,128}$/

type Tool = { id: string; name: string; title: string | null; status: string; progress: string | null }
type Live = { machine: string; seq: number; run: string; block: string | null; raw: string; shown: string; tools: Tool[]; at: number }
// What a reader is sent: the reasoning from `offset` on replaces what it has from there.
export type LiveView = { thread_id: string; run: string; seq: number; reasoning: { block: string; offset: number; text: string } | null; tools: Tool[] } | { thread_id: string; run: null }

const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const str = (value: unknown, name: string, max = 4096) => (typeof value === 'string' && value.length <= max ? value : bad(`${name} must be text`))
const commonPrefix = (a: string, b: string) => {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

export class LiveRuns {
  private readonly live = new Map<string, Live>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly hub: Hub) {}

  start() {
    this.timer = setInterval(() => {
      for (const [thread, entry] of this.live) if (Date.now() - entry.at > STALE_MS) this.clear(thread)
    }, 60_000)
    this.timer.unref()
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  // The whole state, for a reader that opens the thread mid-run.
  read(thread: string): LiveView {
    const entry = this.live.get(thread)
    if (!entry) return { thread_id: thread, run: null }
    return { thread_id: thread, run: entry.run, seq: entry.seq, reasoning: entry.block === null ? null : { block: entry.block, offset: 0, text: entry.shown }, tools: entry.tools }
  }

  // A machine's bot lost its connection: its runs are no longer live.
  machineGone(machine: string) {
    for (const [thread, entry] of this.live) if (entry.machine === machine) this.clear(thread)
  }

  private clear(thread: string) {
    if (!this.live.delete(thread)) return
    this.hub.events.send('THREAD_LIVE', { thread_id: thread, run: null }, { channelId: thread, live: thread })
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const thread = /^\/hub\/live\/(\d{1,20})$/.exec(pathname)?.[1]
    if (!thread || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { type: true, guildId: true } })
    if (!channel || !THREAD_TYPES.has(channel.type) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    // Another machine's thread: only the machine whose agent works there says what it does.
    const owner = this.hub.sessions.summaryOf(thread)?.machine
    if (owner && owner !== machine) throw new HttpError(403, 'This thread is another machine\'s')
    let body: Record<string, unknown>
    try {
      const raw = await readBody(req, TEXT_LIMIT)
      body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, 'Invalid JSON')
    }
    if (!body || typeof body !== 'object') bad('body must be an object')
    const seq = Number.isSafeInteger(body['seq']) && (body['seq'] as number) >= 0 ? (body['seq'] as number) : bad('seq must be a whole number')
    const run = str(body['run'], 'run', 128)
    if (!ID.test(run)) bad('run must be an id')
    const before = this.live.get(thread)
    if (before && before.machine !== machine) throw new HttpError(409, 'Another machine runs this thread')
    // Out of order: the newer state is already there.
    if (before && before.run === run && seq <= before.seq) return { seq: before.seq, length: before.raw.length, stale: true }

    const reasoning = body['reasoning']
    const toolsIn = Array.isArray(body['tools']) ? body['tools'] : body['tools'] === undefined ? (before?.run === run ? null : []) : bad('tools must be a list')
    if (reasoning === null && Array.isArray(toolsIn) && toolsIn.length === 0) {
      this.clear(thread)
      return { seq, length: 0 }
    }
    const same = before?.run === run ? before : null
    let block = same?.block ?? null
    let raw = same?.raw ?? ''
    if (reasoning !== undefined) {
      if (reasoning === null) {
        block = null
        raw = ''
      } else {
        if (!reasoning || typeof reasoning !== 'object') bad('reasoning must be an object or null')
        const r = reasoning as Record<string, unknown>
        const id = str(r['block'], 'reasoning.block', 128)
        const offset = Number.isSafeInteger(r['offset']) && (r['offset'] as number) >= 0 ? (r['offset'] as number) : 0
        const text = typeof r['text'] === 'string' ? r['text'] : bad('reasoning.text must be text')
        const current = id === block ? raw : ''
        // A delta that does not follow what the hub has: the bot sends the whole text again.
        if (offset > current.length) throw new HttpError(409, `reasoning.offset is past the text the hub has (${current.length} characters): send it whole`)
        block = id
        raw = current.slice(0, offset) + text
      }
    }
    const tools: Tool[] =
      toolsIn === null
        ? (same?.tools ?? [])
        : toolsIn.map((t, i) => {
            if (!t || typeof t !== 'object') bad(`tools[${i}] must be an object`)
            const o = t as Record<string, unknown>
            const status = str(o['status'], `tools[${i}].status`, 16)
            if (!TOOL_STATES.has(status)) bad(`tools[${i}].status is running, done or failed`)
            return {
              id: str(o['id'], `tools[${i}].id`, 128),
              name: str(o['name'], `tools[${i}].name`, 128),
              title: o['title'] === undefined || o['title'] === null ? null : maskSecrets(str(o['title'], `tools[${i}].title`)),
              status,
              progress: o['progress'] === undefined || o['progress'] === null ? null : maskSecrets(str(o['progress'], `tools[${i}].progress`)),
            }
          })
    // Masked as a whole each time, so a secret split across two deltas is still found; readers get
    // the masked text from where it first differs from what they were sent.
    const shown = block === null ? '' : maskSecrets(raw)
    const was = same && same.block === block ? same.shown : ''
    const offset = commonPrefix(was, shown)
    this.live.set(thread, { machine, seq, run, block, raw, shown, tools, at: Date.now() })
    const d: LiveView = { thread_id: thread, run, seq, reasoning: block === null ? null : { block, offset, text: shown.slice(offset) }, tools }
    this.hub.events.send('THREAD_LIVE', d, { channelId: thread, live: thread })
    return { seq, length: raw.length }
  }
}
