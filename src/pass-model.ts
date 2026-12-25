// A model of the owner's, lent to a friend by a pass (passes.ts, docs/passes.md).
//
//   friend: his agent ─▶ his hub (LentDoor, as an OpenAI server) ─▶ to(pass): give… run, more…, stop
//   owner:  the pass's program ─▶ hear ─▶ LentModel ─▶ a new request, built from named fields ─▶ the model's server
//
// The owner's own work goes first: a friend is served only when the model was quiet for a minute (Card), and the moment
// anybody else wants it his request is ended. One at a time for all friends, some minutes a day for each. Nothing is run here
// for a friend: what the model writes of tools is text, and his own agent acts on it on his own computer. Of what he asks and
// is told only counts are kept, no word, and none in a log.
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import { Readable } from 'node:stream'
import { readBody } from './http.ts'
import type { Answer } from './pass-road.ts'

/** config.passes.model. An OpenAI-compatible server (`url` ends in /v1) that counts its requests under /metrics (`counts`, if
 *  elsewhere). `minutes` of it a day for each friend; `quiet`: seconds without anybody else before a friend is served;
 *  `tokens`: the longest text a friend may send, at least LENT.least: an agent's first request alone is about 17,000. `is`: words that must stand in the server's /models while it is lent, for one that
 *  loads now this model and now another under one name. */
export type ModelLent = { url: string; model: string; name?: string; keyFile?: string; counts?: string; minutes?: number; quiet?: number; tokens?: number; is?: string }
/** What was used on one day: milliseconds of the model, requests, tokens in and out. */
export type Used = { ms: number; asked: number; in: number; out: number }

// c: words, r: thinking, t: tools to call, f: why it ended, u: tokens in and out.
type Piece = { c?: string; r?: string; t?: Array<{ i: number; id?: string; n?: string; a?: string }>; f?: string; u?: [number, number] }
type Why = 'busy' | 'day' | 'late' | 'long' | 'bad' | 'away' | 'gone'
type Job = { id: string; parts: string[]; size: number; say: Piece[]; first: number; sent: number; written: number; done: Why | 'ok' | null; running: boolean; stop: AbortController; heard: number; wake: Set<() => void> }

export const LENT = { minutes: 30, quiet: 60, tokens: 100_000, least: 40_000, out: 8_000, slice: 12_000, slices: 400, written: 2_000_000, days: 30 } as const
const LOOK = 5_000, WATCH = 250, WAIT = 6_000, FORGET = 45_000, LATE = 10 * 60_000
const WHY: Record<Why, string> = {
  busy: 'is needed by its owner right now. Try again in a few minutes.', day: 'was used for as long as it is lent today. It goes on tomorrow.', late: 'was at this answer for ten minutes, the most for one. Ask for less at a time.', long: 'is lent for shorter texts than this.',
  bad: 'did not take this request.', away: 'can’t be reached right now. Try again later.', gone: 'is not lent any more.',
}

const key = (from: ModelLent): Record<string, string> => (from.keyFile ? { authorization: `Bearer ${fs.readFileSync(from.keyFile, 'utf8').trim()}` } : {})
export const today = (now = Date.now()) => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/** Whether the model is anybody else's at the moment, by its server's own counters. */
export class Card {
  private mark: number | null = null
  private since = Date.now()
  private seen = 0
  /** A friend's request is on it. */
  mine = false
  /** It is over, and its server may still count it for a moment. */
  settling = false
  constructor(private readonly from: ModelLent) {}

  /** The friend's request is over: what it added to the counters is nobody else's. */
  async over() {
    this.settling = true
    this.mine = false
    let now: Awaited<ReturnType<Card['counted']>> = null
    for (let i = 0; i < 10 && now?.open !== 0; i++) { if (i) await new Promise((r) => setTimeout(r, 150)); now = await this.counted() }
    this.mark = now?.mark ?? null
    this.seen = Date.now()
    if (now?.open !== 0) this.since = Date.now()
    this.settling = false
  }

  /** Looks once. True: somebody else is at it, or nobody can say. */
  async look(): Promise<boolean> {
    if (this.settling) return false
    const mine = this.mine, now = mine || (await this.isIt()) ? await this.counted() : null
    // It began or ended meanwhile: the next look says it.
    if (mine !== this.mine || this.settling) return false
    this.seen = Date.now()
    const other = !now || now.open > (mine ? 1 : 0) || (!mine && this.mark !== null && this.mark !== now.mark)
    if (now && !mine) this.mark = now.open > 0 ? null : now.mark
    if (other) this.since = Date.now()
    return other
  }

  get free() { return !this.settling && Date.now() - this.seen < 3 * LOOK && Date.now() - this.since >= (this.from.quiet ?? LENT.quiet) * 1000 }

  private async isIt() {
    if (!this.from.is) return true
    try {
      const r = await fetch(`${this.from.url.replace(/\/$/, '')}/models`, { headers: key(this.from), redirect: 'error', signal: AbortSignal.timeout(4_000) })
      return r.ok && (await r.text()).includes(this.from.is)
    } catch { return false }
  }

  private async counted(): Promise<{ open: number; mark: number } | null> {
    try {
      const r = await fetch(this.from.counts ?? `${this.from.url.replace(/\/v1\/?$/, '')}/metrics`, { headers: key(this.from), redirect: 'error', signal: AbortSignal.timeout(4_000) })
      if (!r.ok) return null
      let open: number | null = null, mark: number | null = null
      for (const [, name, value] of (await r.text()).matchAll(/^([a-zA-Z_:][\w:]*)(?:\{[^\n]*\})? ([\d.eE+-]+)\s*$/gm)) {
        if (/requests_(running|processing|waiting|deferred)$/.test(name!)) open = (open ?? 0) + Number(value)
        else if (/(requests_total|prompt_tokens_total|generation_tokens_total|tokens_predicted_total|start_time_seconds)$/.test(name!)) mark = (mark ?? 0) + Number(value)
      }
      return open === null || mark === null || !Number.isFinite(open + mark) ? null : { open, mark }
    } catch { return null }
  }
}

const text = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : '')
const rows = (v: unknown, most: number): Record<string, any>[] => (Array.isArray(v) ? v.slice(0, most).filter((x) => x && typeof x === 'object') : [])
const within = (v: unknown, low: number, high: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : undefined)
const NAME = /^[\w.:-]{1,128}$/

// A tool's fields, as far as they say what goes in. No rule for how a text must look: the server would work on that for him.
function shape(v: any, depth = 0): Record<string, unknown> {
  if (!v || typeof v !== 'object' || depth > 8) return {}
  const type = [v.type].flat().filter((t) => typeof t === 'string' && /^[a-z]{1,10}$/.test(t)).slice(0, 7)
  const words = (l: unknown) => (Array.isArray(l) ? l.slice(0, 200).filter((x) => ['string', 'number', 'boolean'].includes(typeof x) || x === null) : null)
  return {
    ...(type.length && { type: type.length === 1 ? type[0] : type }), ...(typeof v.description === 'string' && { description: v.description }), ...(words(v.enum) && { enum: words(v.enum) }),
    ...(v.properties && typeof v.properties === 'object' && { properties: Object.fromEntries(Object.entries(v.properties).slice(0, 100).map(([k, x]) => [k.slice(0, 128), shape(x, depth + 1)])) }),
    ...(Array.isArray(v.required) && { required: v.required.slice(0, 100).filter((x: unknown) => typeof x === 'string') }), ...(v.items && { items: shape(v.items, depth + 1) }),
    ...(Array.isArray(v.anyOf) && { anyOf: v.anyOf.slice(0, 10).map((x: unknown) => shape(x, depth + 1)) }),
  }
}

/** The request as the model gets it: named fields only, and a line of this pass's own before everything. */
export function asked(from: ModelLent, tag: string, raw: unknown): Record<string, unknown> | null {
  const q = raw as Record<string, any>
  if (!q || typeof q !== 'object') return null
  const messages = rows(q.messages, 5_000).flatMap((m) => {
    const role = m.role === 'developer' ? 'system' : m.role
    if (!['system', 'user', 'assistant', 'tool'].includes(role)) return []
    // Words alone: a picture or a file would be an address this side goes to.
    const content = typeof m.content === 'string' ? m.content : rows(m.content, 1_000).filter((p) => p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
    const calls = role === 'assistant' ? rows(m.tool_calls, 200).filter((c) => NAME.test(c.id) && NAME.test(c.function?.name)).map((c) => ({ id: c.id, type: 'function', function: { name: c.function.name, arguments: text(c.function.arguments, 1e6) } })) : []
    return [{ role, content, ...(calls.length && { tool_calls: calls }), ...(role === 'assistant' && typeof m.reasoning_content === 'string' && { reasoning_content: m.reasoning_content }), ...(role === 'tool' && NAME.test(m.tool_call_id) && { tool_call_id: m.tool_call_id }) }]
  })
  if (!messages.length) return null
  // What the server has read once it keeps for whoever begins alike, and is quicker then. So nobody's text begins like another's.
  const first = `Guest ${tag}.`
  if (messages[0]!.role === 'system') messages[0]!.content = `${first}\n${messages[0]!.content}`
  else messages.unshift({ role: 'system', content: first })
  const tools = rows(q.tools, 200).filter((t) => NAME.test(t.function?.name)).map((t) => ({ type: 'function', function: { name: t.function.name, description: text(t.function.description, 50_000), parameters: { type: 'object', ...shape(t.function.parameters) } } }))
  const heat = within(q.temperature, 0, 2), top = within(q.top_p, 0, 1)
  return {
    model: from.model, stream: true, stream_options: { include_usage: true }, messages, max_tokens: Math.round(within(q.max_tokens ?? q.max_completion_tokens, 1, LENT.out) ?? LENT.out),
    ...(tools.length && { tools }), ...(tools.length && ['auto', 'none', 'required'].includes(q.tool_choice) && { tool_choice: q.tool_choice }), ...(heat !== undefined && { temperature: heat }), ...(top !== undefined && { top_p: top }),
  }
}

// One piece of an answer, from the model's server or from the friend's side of the way: built anew from what may be in it.
function piece(v: any): Piece | null {
  const [choice] = rows(v?.choices, 1), d = choice?.['delta'] ?? {}
  const t = rows(d.tool_calls, 50).map((c) => ({ i: Math.round(within(c.index, 0, 200) ?? 0), ...(NAME.test(c.id) && { id: c.id }), ...(NAME.test(c.function?.name) && { n: c.function.name }), ...(typeof c.function?.arguments === 'string' && { a: c.function.arguments }) }))
  const think = d.reasoning_content ?? d.reasoning, ended = choice?.['finish_reason']
  const p: Piece = {
    ...(typeof d.content === 'string' && d.content && { c: d.content }), ...(typeof think === 'string' && think && { r: think }), ...(t.length && { t }),
    ...(['stop', 'length', 'tool_calls'].includes(ended) && { f: ended }), ...(v?.usage && { u: [Number(v.usage.prompt_tokens) || 0, Number(v.usage.completion_tokens) || 0] as [number, number] }),
  }
  return Object.keys(p).length ? p : null
}

/** The lines of a stream of events, as they come. */
async function* events(body: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of body) {
    rest += decoder.decode(chunk, { stream: true })
    if (rest.length > 4_000_000) throw new Error('a line without an end')
    const lines = rest.split('\n')
    rest = lines.pop()!
    for (const l of lines) if (l.startsWith('data:')) { const data = l.slice(5).trim(); if (data && data !== '[DONE]') yield JSON.parse(data) as unknown }
  }
}

/** The owner's side: what friends ask of the model, one at a time. */
export class LentModel {
  private jobs = new Map<string, Job>()
  private at: string | null = null
  private timer: NodeJS.Timeout | null = null
  readonly card: Card
  /** `spent`: adds to what a pass used today. */
  constructor(readonly from: ModelLent, private readonly spent: (pass: string, used: Used) => Promise<void>) { this.card = new Card(from) }

  get name() { return this.from.name ?? this.from.model }
  get minutes() { return this.from.minutes ?? LENT.minutes }
  get tokens() { return this.from.tokens ?? LENT.tokens }

  /** While somebody may ask, the model is looked at now and then, or nobody could say it was quiet. */
  watch(on: boolean) {
    if (on && !this.timer) { void this.card.look(); this.timer = setInterval(() => { if (!this.card.mine) void this.card.look(); this.tidy() }, LOOK); this.timer.unref() }
    if (!on && this.timer) { clearInterval(this.timer); this.timer = null }
  }

  stop() { this.watch(false); for (const pass of this.jobs.keys()) this.end(pass) }

  /** The pass ended, or its friend is gone: nothing of it goes on. */
  end(pass: string) {
    const j = this.jobs.get(pass)
    this.jobs.delete(pass)
    if (j) { this.finish(j, 'gone'); j.stop.abort() }
  }

  private finish(j: Job, why: Why | 'ok') { j.done ??= why; for (const w of j.wake) w(); j.wake.clear() }
  private tidy() { for (const [pass, j] of this.jobs) if (Date.now() - j.heard > FORGET) this.end(pass) }

  /** What his hub is told before it sends anything. */
  stands(left: number): Answer { return { ok: true, name: this.name, tokens: this.tokens, minutes: this.minutes, left: Math.max(0, left), free: this.card.free && this.at === null } }

  /** A question of the pass's program, in the pass's turn. `left`: milliseconds it may use today. */
  hear(pass: string, tag: string, q: Record<string, unknown>, left: number): Answer {
    const id = typeof q['id'] === 'string' && /^[\w-]{8,64}$/.test(q['id']) ? q['id'] : null, n = Number(q['before'])
    if (!id) return { ok: false, why: 'bad' }
    let j = this.jobs.get(pass)
    if (q['op'] === 'stop') { if (j?.id === id) this.end(pass); return { ok: true } }
    if (q['op'] === 'give') {
      if (j?.id !== id) {
        if (left <= 0) return { ok: false, why: 'day' }
        if ((!this.card.free && !this.card.settling) || (this.at !== null && this.at !== pass)) return { ok: false, why: 'busy' }
        // His hub has one at a time: a new one means that the old one is of no use any more.
        this.end(pass)
        this.jobs.set(pass, (j = { id, parts: [], size: 0, say: [], first: 0, sent: 0, written: 0, done: null, running: false, stop: new AbortController(), heard: 0, wake: new Set() }))
      }
      j.heard = Date.now()
      if (j.running || typeof q['text'] !== 'string' || !Number.isInteger(n) || n < 0 || n >= LENT.slices) return { ok: false, why: 'bad' }
      if (j.parts[n] === undefined) { j.parts[n] = q['text']; j.size += Buffer.byteLength(q['text']) }
      if (j.size > this.tokens * 5) { this.end(pass); return { ok: false, why: 'long' } }
      return { ok: true }
    }
    if (q['op'] !== 'run' || j?.id !== id) return { ok: false, why: 'gone' }
    if (j.running) return { ok: true }
    // His agent goes on right after its last answer.
    if (this.card.settling && left > 0) return { ok: false, why: 'soon' }
    if (left <= 0 || !this.card.free || this.at !== null) { this.end(pass); return { ok: false, why: left <= 0 ? 'day' : 'busy' } }
    let body: Record<string, unknown> | null = null
    try { if (n === j.parts.length && Object.keys(j.parts).length === n) body = asked(this.from, tag, JSON.parse(j.parts.join(''))) } catch { /* Not whole. */ }
    j.parts = []
    if (!body) { this.end(pass); return { ok: false, why: 'bad' } }
    j.running = true
    this.at = pass
    void this.run(pass, j, body, left)
    return { ok: true }
  }

  private async run(pass: string, j: Job, body: Record<string, unknown>, left: number) {
    const began = Date.now(), cut = (why: Why) => { this.finish(j, why); j.stop.abort() }
    const day = setTimeout(() => cut(left <= LATE ? 'day' : 'late'), Math.min(left, LATE)), watch = setInterval(() => void this.card.look().then((other) => { if (other && this.card.mine) cut('busy') }), WATCH)
    let used: [number, number] = [0, 0], whole = false
    this.card.mine = true
    try {
      const r = await fetch(`${this.from.url.replace(/\/$/, '')}/chat/completions`, { method: 'POST', redirect: 'error', signal: j.stop.signal, headers: { 'content-type': 'application/json', ...key(this.from) }, body: JSON.stringify(body) })
      if (!r.ok || !r.body) { await r.body?.cancel(); this.finish(j, r.status >= 500 || r.status === 429 ? 'away' : r.status === 413 ? 'long' : 'bad'); return }
      for await (const e of events(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream) as AsyncIterable<Buffer>)) {
        // It says so in the middle of the stream and ends it properly.
        if ((e as Record<string, unknown> | null)?.['error']) break
        const p = piece(e)
        if (!p) continue
        if (p.u) used = p.u
        if (p.f) whole = true
        this.add(j, p)
        if (j.written > LENT.written) { this.add(j, { f: 'length' }); whole = true; break }
      }
      this.finish(j, whole ? 'ok' : 'away')
    } catch {
      // Which words it was about stands in no log.
      if (!j.stop.signal.aborted) console.warn('[passes] the lent model broke off')
      this.finish(j, 'away')
    } finally {
      clearTimeout(day); clearInterval(watch)
      j.stop.abort()
      this.at = null
      const settled = this.card.over()
      await this.spent(pass, { ms: Date.now() - began, asked: 1, in: used[0], out: used[1] }).catch((error) => console.error('[passes]', error))
      await settled
    }
  }

  private add(j: Job, p: Piece) {
    j.written += JSON.stringify(p).length
    // What nobody fetched yet and is of one kind goes as one.
    const last = j.first + j.say.length > j.sent ? j.say.at(-1) : undefined, only = (x: Piece, k: 'c' | 'r') => Object.keys(x).length === 1 && x[k] !== undefined
    if (last && only(last, 'c') && only(p, 'c')) last.c += p.c!
    else if (last && only(last, 'r') && only(p, 'r')) last.r += p.r!
    else j.say.push(p)
    for (const w of j.wake) w()
    j.wake.clear()
  }

  /** What it wrote since `before`; waits a few seconds for it. Not in the pass's turn: ending it goes on meanwhile. */
  async more(pass: string, q: Record<string, unknown>): Promise<Answer> {
    const j = this.jobs.get(pass), from = Number(q['before'])
    if (!j || j.id !== q['id'] || !Number.isInteger(from)) return { ok: false, why: 'gone' }
    j.heard = Date.now()
    // Those before it have arrived.
    const had = from - j.first
    if (had < 0 || had > j.say.length) return { ok: false, why: 'bad' }
    j.say.splice(0, had)
    j.first = from
    if (!j.say.length && !j.done) await new Promise<void>((r) => { const t = setTimeout(done, WAIT); function done() { clearTimeout(t); r() } j.wake.add(done) })
    const say: Piece[] = []
    let size = 0
    for (const p of j.say) { size += JSON.stringify(p).length; if (say.length && size > 300_000) break; say.push(p) }
    const next = (j.sent = from + say.length), all = j.done !== null && say.length === j.say.length
    return { ok: true, say, next, ...(all && { done: j.done }) }
  }
}

// --- the friend's side

type Ask = (q: Record<string, unknown>) => Promise<Answer | null>
const slices = (all: string) => { const out: string[] = []; for (let i = 0; i < all.length; ) { let n: number = LENT.slice; while (Buffer.byteLength(JSON.stringify(all.slice(i, i + n))) > 15_000) n = Math.floor(n / 2); out.push(all.slice(i, i + n)); i += n } return out }

/** One request of this hub's own agent, as an OpenAI server answers it. `to` asks the friend's hub. */
async function askOne(req: http.IncomingMessage, res: http.ServerResponse, name: string, to: Ask) {
  // Busy is tried again by itself: agents wait as long as they are told. The rest is no 401 or 403, which they read as a login that ran out.
  const no = (why: string, status?: number) => {
    const known = (Object.hasOwn(WHY, why) ? why : 'away') as Why, message = `${name} ${WHY[known]}`
    if (res.headersSent) { res.end(`data: ${JSON.stringify({ error: { message, type: known } })}\n\n`); return }
    const wait = known === 'busy' || known === 'away'
    res.writeHead(status ?? (wait ? 503 : known === 'long' ? 413 : 400), { 'content-type': 'application/json', ...(wait && { 'retry-after': '60' }) })
    res.end(JSON.stringify({ error: { message, type: known } }))
  }
  const q = JSON.parse((await readBody(req, 3_000_000)).toString('utf8')) as Record<string, any>
  const { messages, tools, tool_choice, temperature, top_p, max_tokens, max_completion_tokens } = q
  const parts = slices(JSON.stringify({ messages, tools, tool_choice, temperature, top_p, max_tokens: max_tokens ?? max_completion_tokens })), id = crypto.randomBytes(12).toString('base64url')
  if (parts.length > LENT.slices) return no('long')
  let gone = false, over = false
  res.on('close', () => { gone = true; if (!over) void to({ op: 'stop', id }) })
  // The first alone: it hears at once if it is not the time.
  for (let i = 0; i < parts.length; i += i ? 4 : 1) {
    const said = await Promise.all(parts.slice(i, i + (i ? 4 : 1)).map((p, k) => to({ op: 'give', id, before: i + k, text: p })))
    const bad = said.find((a) => !a?.ok)
    if (bad !== undefined) { over = true; return no(bad?.over ? 'gone' : (bad?.why ?? 'away')) }
    if (gone) return
  }
  let begun = await to({ op: 'run', id, before: parts.length })
  for (let i = 0; i < 20 && begun?.why === 'soon' && !gone; i++) { await new Promise((r) => setTimeout(r, 200)); begun = await to({ op: 'run', id, before: parts.length }) }
  if (!begun?.ok) { over = true; return no(begun?.over ? 'gone' : (begun?.why ?? 'away')) }
  const head = { id: `lent-${id}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: name }
  const whole = { content: '', think: '', calls: [] as Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>, f: 'stop', u: [0, 0] as [number, number] }
  let from = 0, missed = 0
  for (;;) {
    const a = await to({ op: 'more', id, before: from })
    if (gone) return
    // The way may be gone for a moment: what was not fetched is still there.
    if (!a && ++missed < 4) { await new Promise((r) => setTimeout(r, 1_000)); continue }
    if (!a?.ok) { over = true; return no(a?.over ? 'gone' : (a?.why ?? 'away')) }
    missed = 0
    for (const p of rows(a['say'], 100_000) as Piece[]) {
      const t = rows(p.t, 50).filter((c) => Number.isInteger(c['i']) && c['i'] >= 0 && c['i'] < 200), c = text(p.c, 1e6), r = text(p.r, 1e6), f = ['stop', 'length', 'tool_calls'].includes(p.f!) ? p.f : null
      const u = Array.isArray(p.u) ? p.u.map((x) => Number(x) || 0) as [number, number] : null
      const calls = t.map((x) => ({ index: x['i'] as number, ...(NAME.test(x['id']) && { id: x['id'] as string, type: 'function' as const }), function: { ...(NAME.test(x['n']) && { name: x['n'] as string }), arguments: text(x['a'], 1e6) } }))
      if (u) whole.u = u
      if (f) whole.f = f
      if (!q['stream']) {
        whole.content += c; whole.think += r
        for (const x of calls) { const had = (whole.calls[x.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }); had.id ||= x.id ?? ''; had.function.name ||= x.function.name ?? ''; had.function.arguments += x.function.arguments }
        continue
      }
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      if (c || r || calls.length || f) res.write(`data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta: { ...(c && { content: c }), ...(r && { reasoning_content: r }), ...(calls.length && { tool_calls: calls }) }, finish_reason: f }] })}\n\n`)
      if (u) res.write(`data: ${JSON.stringify({ ...head, choices: [], usage: { prompt_tokens: u[0], completion_tokens: u[1], total_tokens: u[0] + u[1] } })}\n\n`)
    }
    from = Number(a['next']) || from
    if (!a['done']) continue
    over = true
    void to({ op: 'stop', id })
    if (a['done'] !== 'ok') return no(String(a['done']))
    if (q['stream']) { if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: [DONE]\n\n'); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    const calls = whole.calls.filter(Boolean)
    res.end(JSON.stringify({ ...head, object: 'chat.completion', choices: [{ index: 0, finish_reason: whole.f, message: { role: 'assistant', content: whole.content || null, ...(whole.think && { reasoning_content: whole.think }), ...(calls.length && { tool_calls: calls }) } }], usage: { prompt_tokens: whole.u[0], completion_tokens: whole.u[1], total_tokens: whole.u[0] + whole.u[1] } }))
    return
  }
}

/** An agent asks for more than one thing at a time (its answer, a name for its thread): they go one after the other. */
export class LentLine {
  private last = new Map<string, Promise<void>>()
  async ask(id: string, req: http.IncomingMessage, res: http.ServerResponse, name: string, to: Ask) {
    const before = this.last.get(id), mine = (async () => { await before?.catch(() => {}); if (!res.destroyed) await askOne(req, res, name, to) })()
    this.last.set(id, mine)
    try { await mine } finally { if (this.last.get(id) === mine) this.last.delete(id) }
  }
}
