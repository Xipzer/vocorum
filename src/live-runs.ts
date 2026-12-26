// What a thread's agent is doing right now, as it happens: its reasoning text and its tools, sent by
// the machine's hub bot as often as they change (docs/live-runs.md). Kept in memory for the run
// only: nothing is stored, and the thread's messages are untouched (the finished run's own lines
// stay as the bot posts them). The windows that show the thread get each change as THREAD_LIVE.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { readBody, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { MaskedText, maskSecrets } from './mask-secrets.ts'

export const LIVE_FEATURE = 'live'
const TOOL_STATES = new Set(['running', 'done', 'failed'])
// A run the bot stopped telling about (it crashed, or lost its connection) is let go.
const STALE_MS = 10 * 60_000
const ID = /^[A-Za-z0-9_.:-]{1,128}$/

type Tool = { id: string; name: string; title: string | null; status: string; progress: string | null }
// `toolTexts`: the titles and progress of the tools as the bot last sent them, and each as it was masked.
type Live = { machine: string; seq: number; run: string; block: string | null; text: MaskedText; tools: Tool[]; toolTexts: Map<string, string>; at: number; answer: Answer; held?: true }
// The reply the agent is writing (talk rooms speak it as it grows). `told`: the block the Talk bot has
// had from its start, so a room that opens mid-reply is sent the whole text first.
type Answer = { block: string | null; text: MaskedText; told: string | null }
const NO_ANSWER: Answer = { block: null, text: MaskedText.empty, told: null }
// The machine whose own bot is the Talk bot (talk-post.ts).
const TALK_MACHINE = 'talk'
// What a reader is sent: the reasoning from `offset` on replaces what it has from there.
export type LiveView = { thread_id: string; run: string; seq: number; reasoning: { block: string; offset: number; text: string } | null; tools: Tool[] } | { thread_id: string; run: null }

// Readers are told of the tools that run: one that is over stands in the chat as its own step line.
const running = (tools: Tool[]) => tools.filter((t) => t.status === 'running')
const asBefore = (a: Tool[], b: Tool[]) => a.length === b.length && a.every((t, i) => t.id === b[i]!.id && t.name === b[i]!.name && t.title === b[i]!.title && t.progress === b[i]!.progress)

const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const str = (value: unknown, name: string, max = 4096) => (typeof value === 'string' && value.length <= max ? value : bad(`${name} must be text`))

export class LiveRuns {
  private readonly live = new Map<string, Live>()
  // A terminal update has no live payload, but its sequence still fences
  // progress already in flight. Keep only the number for a bounded interval.
  private readonly ended = new Map<string, { machine: string; seq: number; at: number }>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly hub: Hub) {}

  start() {
    this.timer = setInterval(() => {
      for (const [thread, entry] of this.live) if (performance.now() - entry.at > STALE_MS) this.clear(thread)
      for (const [thread, end] of this.ended) if (performance.now() - end.at > STALE_MS) this.ended.delete(thread)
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
    return { thread_id: thread, run: entry.run, seq: entry.seq, reasoning: entry.block === null ? null : { block: entry.block, offset: 0, text: entry.text.shown }, tools: running(entry.tools) }
  }

  // Over a restart of the hub (carried.ts): the masked text alone goes to the disk. Where nothing in it was masked it is
  // the bot's own, and its next words follow it; else the block gets another name, so the bot sends it whole.
  leave() {
    return [...this.live].map(([thread, e]) => ({ thread, machine: e.machine, run: e.run, seq: e.seq, block: e.block, text: e.text.shown, whole: e.text.clear, tools: e.tools }))
  }
  hold(runs: ReturnType<LiveRuns['leave']>) {
    for (const { thread, whole, block, text, ...e } of runs) {
      this.live.set(thread, { ...e, block: block !== null && !whole ? `${block}~` : block, text: MaskedText.empty.write(0, text).text, toolTexts: new Map(), at: performance.now(), answer: NO_ANSWER, held: true })
    }
  }
  /** What nobody spoke of since: gone, unless its machine says that it runs. */
  over() {
    for (const [thread, e] of this.live) if (e.held && !this.hub.sessions.activity.get(e.machine, thread)?.running) this.clear(thread)
  }

  // A machine's bot lost its connection: its runs are no longer live.
  machineGone(machine: string) {
    for (const [thread, entry] of this.live) if (entry.machine === machine) this.clear(thread)
    for (const [thread, end] of this.ended) if (end.machine === machine) this.ended.delete(thread)
  }

  private clear(thread: string) {
    const entry = this.live.get(thread)
    if (!this.live.delete(thread)) return
    if (entry?.answer.told !== null) this.toTalk(thread, { thread_id: thread, run: null })
    this.hub.sessions.liveChanged(thread)
    this.hub.events.send('THREAD_LIVE', { thread_id: thread, run: null }, { channelId: thread, history: true, live: thread })
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const thread = /^\/hub\/live\/(\d{1,20})$/.exec(pathname)?.[1]
    if (!thread || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { id: true, type: true, guildId: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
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
    // The bot sequences across runs, not just within one. A delayed update
    // must not replace the successor or revive a run after its own end.
    if (before && !before.held && seq <= before.seq) return { seq: before.seq, length: before.run === run ? before.text.length : 0, stale: true }
    const ended = this.ended.get(thread)
    if (ended?.machine === machine && seq <= ended.seq) return { seq: ended.seq, length: 0, stale: true }

    const reasoning = body['reasoning']
    const answerIn = body['answer']
    const toolsIn = Array.isArray(body['tools']) ? body['tools'] : body['tools'] === undefined ? (before?.run === run ? null : []) : bad('tools must be a list')
    if (reasoning === null && Array.isArray(toolsIn) && toolsIn.length === 0) {
      // Different runs can have PUTs in flight at the same time. A retry of a
      // terminal update is an acknowledgement of that run only.
      if (before && before.run !== run) return { seq, length: 0, stale: true }
      this.ended.set(thread, { machine, seq, at: performance.now() })
      if (!before) return { seq, length: 0, stale: true }
      this.clear(thread)
      return { seq, length: 0 }
    }
    const same = before?.run === run ? before : null
    let block = same?.block ?? null
    let text = same?.text ?? MaskedText.empty
    // Readers get the masked text from where it first differs from what they were sent. A secret
    // split across two deltas is still found: the line a delta adds to is masked whole again.
    let from = text.shown.length, rest = ''
    if (reasoning !== undefined) {
      if (reasoning === null) {
        block = null
        text = MaskedText.empty
      } else {
        if (!reasoning || typeof reasoning !== 'object') bad('reasoning must be an object or null')
        const r = reasoning as Record<string, unknown>
        const id = str(r['block'], 'reasoning.block', 128)
        const offset = Number.isSafeInteger(r['offset']) && (r['offset'] as number) >= 0 ? (r['offset'] as number) : 0
        const delta = typeof r['text'] === 'string' ? r['text'] : bad('reasoning.text must be text')
        const current = id === block ? text : MaskedText.empty
        // A delta that does not follow what the hub has: the bot sends the whole text again.
        if (offset > current.length) throw new HttpError(409, `reasoning.offset is past the text the hub has (${current.length} characters): send it whole`)
        block = id
        const written = current.write(offset, delta)
        text = written.text
        from = written.from
        rest = written.rest
      }
    }
    // The bot sends every tool of the run again when one of them changes: a title or progress
    // that reads as it did in the last list was masked then, and is not masked again.
    const toolTexts = toolsIn === null ? (same?.toolTexts ?? new Map<string, string>()) : new Map<string, string>()
    const masked = (value: string) => {
      const safe = same?.toolTexts.get(value) ?? maskSecrets(value)
      toolTexts.set(value, safe)
      return safe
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
              title: o['title'] === undefined || o['title'] === null ? null : masked(str(o['title'], `tools[${i}].title`)),
              status,
              progress: o['progress'] === undefined || o['progress'] === null ? null : masked(str(o['progress'], `tools[${i}].progress`)),
            }
          })
    // The reply being written: kept like reasoning, and sent only to the Talk bot of a talk room
    // open on this thread (devices see the reply when it is posted).
    let answer = same?.answer ?? NO_ANSWER
    let answerFrom = answer.text.shown.length, answerRest = ''
    if (answerIn !== undefined) {
      if (answerIn === null) answer = NO_ANSWER
      else {
        if (!answerIn || typeof answerIn !== 'object') bad('answer must be an object or null')
        const a = answerIn as Record<string, unknown>
        const id = str(a['block'], 'answer.block', 128)
        const offset = Number.isSafeInteger(a['offset']) && (a['offset'] as number) >= 0 ? (a['offset'] as number) : 0
        const delta = typeof a['text'] === 'string' ? a['text'] : bad('answer.text must be text')
        const current = id === answer.block ? answer.text : MaskedText.empty
        if (offset > current.length) throw new HttpError(409, `answer.offset is past the text the hub has (${current.length} characters): send it whole`)
        const written = current.write(offset, delta)
        answer = { block: id, text: written.text, told: id === answer.block ? answer.told : null }
        answerFrom = written.from
        answerRest = written.rest
      }
    }
    if (answerIn !== undefined && answer.block !== null) {
      if (this.talkRoomOpen(thread)) {
        const whole = answer.told !== answer.block
        this.toTalk(thread, { thread_id: thread, run, block: answer.block, offset: whole ? 0 : answerFrom, text: whole ? answer.text.shown : answerRest })
        answer = { ...answer, told: answer.block }
      } else answer = { ...answer, told: null }
    }
    this.ended.delete(thread)
    this.live.set(thread, { machine, seq, run, block, text, tools, toolTexts, at: performance.now(), answer })
    if (!same) this.hub.sessions.liveChanged(thread)
    const answered = { seq, length: text.length, ...(answerIn !== undefined && { answer_length: answer.text.length }) }
    const now = running(tools)
    // Most updates change nothing a reader sees: the reply as it grows, a tool that is over or not called yet.
    if (same && block === same.block && from === same.text.shown.length && !rest && asBefore(now, running(same.tools))) return answered
    const d: LiveView = { thread_id: thread, run, seq, reasoning: block === null ? null : { block, offset: from, text: rest }, tools: now }
    this.hub.events.send('THREAD_LIVE', d, { channelId: thread, history: true, live: thread })
    return answered
  }

  private talkRoomOpen(thread: string): boolean {
    return this.hub.voice.talkOwner(thread) !== undefined
  }

  // THREAD_ANSWER to the Talk bot's gateway: {thread_id, run, block, offset, text} (replace from offset),
  // or {thread_id, run: null} when the run ended.
  private toTalk(thread: string, d: Record<string, unknown>) {
    for (const [token, machine] of this.hub.botTokens) if (machine.toLowerCase() === TALK_MACHINE) this.hub.twin.sendToGatewayToken(token, 'THREAD_ANSWER', d)
  }
}
