// The timeline of his devices (docs/telemetry.md, "The timeline"): when each was used, where the app was slow or away, and
// what he did, in words. Read from the files telemetry.ts keeps and answered in sums: a page never gets a file.
//
// The day is his: the page says where it begins and ends. A file is of the UTC day the hub received it, an event has the
// device's clock, so the files around the day are read and the events cut to it. Files are read one after another, long
// ones in parts, and each again only once it has changed.

import fs from 'node:fs/promises'
import { setImmediate as breathe } from 'node:timers/promises'
import { HttpError } from './auth.ts'
import { machineLabel } from './shown-name.ts'
import { samplesOf, SPEED_DAYS, SPEED_FRESH, speedCounts, speedRows, type Samples } from './telemetry-speed.ts'
import { controlWords, isControl, layerWords, placeWords, viewWords } from './telemetry-words.ts'
import type { Span, SpeedReply, TimelineCount, TimelineDay, TimelineDays, TimelineLane, TimelineLine, TimelineLines } from './telemetry-timeline-types.ts'
import type { TelemetryBatch, TelemetryEvent } from './telemetry.ts'

export const TIMELINE_FEATURE = 'telemetry-timeline'
export type RecordFile = { device: string; day: string; file: string; bytes: number; at: number }

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR
// The longest day there is: the one the clocks go back on.
const LONGEST = 25 * HOUR
/** Longer than this with nothing done, and he had stopped using it. */
const IDLE = 5 * MINUTE
const DAYS_MOST = 31, LINES = 60, MOST = 8, PART = 50
const REMOVED = 'Removed device'
// What the app tells by itself, also with nobody there.
const BY_ITSELF = new Set<string>(['network', 'resize', 'run-line', 'voice-gap', 'load-wait', 'load-error', 'line-gap', 'dead-tap', 'history-wait', 'history-landing', 'read-moved', 'read-held', 'fault', 'notice'])
// The first change of these waits for the half second of a long press.
const HELD = new Set<string>(['press-sheet', 'sheet-open'])
const GESTURES = new Set<string>([...HELD, 'mic-hold', 'mic-lock', 'mic-cancel', 'drawer-open', 'drawer-close', 'kb-dismiss-scroll', 'sheet-drag', 'list-scroll'])
// After one of these a second tap on the same spot is no sign that the first did nothing.
const ANSWERS = new Set<string>(['view', 'sheet-open', 'drawer-open', 'drawer-close', 'layer', 'keys', 'focus', 'keyboard', 'app', 'film'])

// Nobody does these from outside the app, whatever was told of it.
const HIS = new Set<string>(['tap', 'hold', 'swipe', 'scroll', 'keys', 'view'])

type Ev = TelemetryEvent & { session: string }
type Recorded = { events: Ev[]; wrong: number[] }
type Kept = { bytes: number; at: number; used?: Span[]; speed?: Samples & { wrong: number }; whole?: Recorded }

const leaves = (e: Ev) => e.k === 'app' && (e.s === 'back' || e.s === 'hidden')
/** How long the app kept him waiting there, if it was slow: a gap over 100 ms between frames, or 200 ms to answer a gesture. */
const slowMs = (e: Ev) => {
  if (e.k === 'native-touch' || e.k === 'native-keyboard') return (e.longestMs ?? 0) > 100 ? e.longestMs : undefined
  if (!GESTURES.has(e.k) || e.ms === undefined) return undefined
  const ms = HELD.has(e.k) && e.ms >= 500 ? e.ms - 500 : e.ms
  return ms > 200 ? ms : undefined
}

/** Spans in order, those less than `gap` apart as one. */
export function joined(spans: Span[], gap = 0): Span[] {
  const out: Span[] = []
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last && s.from - last.to <= gap) last.to = Math.max(last.to, s.to)
    else out.push({ ...s })
  }
  return out
}
const cut = (spans: Span[], since: number, until: number) => spans.flatMap((s) => (s.to < since || s.from >= until ? [] : [{ from: Math.max(s.from, since), to: Math.min(s.to, until) }]))
const minutes = (spans: Span[]) => Math.round(joined(spans).reduce((sum, s) => sum + s.to - s.from, 0) / MINUTE)

/** When the app was in front and he did something with it at least every five minutes. */
export function inUse(events: Ev[]): Span[] {
  const out: Span[] = []
  let now: Span | undefined
  for (const e of events) {
    if (BY_ITSELF.has(e.k)) continue
    const gone = leaves(e)
    if (now && e.t - now.to < IDLE) now.to = e.t
    else if (!gone) out.push((now = { from: e.t, to: e.t }))
    if (gone) now = undefined
  }
  return out.filter((s) => s.to - s.from >= SECOND)
}

/** From when a page lost the network until it had it back, or until the last that is known of that page. */
function offline(events: Ev[]): Span[] {
  const open = new Map<string, Span>(), out: Span[] = []
  for (const e of events) {
    const now = open.get(e.session)
    if (now) now.to = e.t
    if (e.k !== 'network') continue
    if (e.s === 'offline') { if (!now) { const span = { from: e.t, to: e.t }; open.set(e.session, span); out.push(span) } }
    else if (e.s !== 'changed') open.delete(e.session)
  }
  return joined(out)
}

/** Taps on the spot just tapped, with nothing opened, typed or scrolled between: the first may not have answered. */
function tappedAgain(events: Ev[]): string[] {
  const out: string[] = []
  let last: Ev | undefined
  for (const e of events) {
    if (e.k === 'tap') {
      const after = last ? e.t - last.t : 0
      if (last && last.n === e.n && after >= 250 && after <= 2000 && Math.abs((last.x ?? 0) - (e.x ?? 0)) < 0.03 && Math.abs((last.y ?? 0) - (e.y ?? 0)) < 0.03 && isControl(e.n)) out.push(controlWords(e.n))
      // One that turned its control was answered.
      last = e.s === 'changed' ? undefined : e
    } else if (ANSWERS.has(e.k)) last = undefined
  }
  return out
}

const upper = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1)
const counted = (all: string[]): TimelineCount[] => {
  const by = new Map<string, number>()
  for (const what of all) by.set(what, (by.get(what) ?? 0) + 1)
  return [...by].map(([what, n]) => ({ what: upper(what), n })).sort((a, b) => b.n - a.n || (a.what < b.what ? -1 : 1)).slice(0, MOST)
}

type Said = { at: number; say: (n: number) => string; key: string; n: number; tone?: TimelineLine['tone'] }
const times = (text: string) => (n: number) => (n > 1 ? `${text}, ${n} times` : text)
const PLAIN: Record<string, string> = { 'mic-live': 'Began a recording', 'mic-end': 'A recording ended by itself', 'mic-rest': 'A recording rested', 'mic-lock': 'Locked the recording', 'mic-cancel': 'Threw the recording away', film: 'Played a video', 'voice-cut': 'Spoke over an agent', 'voice-gap': 'A voice stood still', 'load-error': 'Something did not load', fault: 'Something could not be drawn' }
const NETWORK: Record<string, string> = { online: 'Back online', wifi: 'On Wi-Fi', cellular: 'On mobile data' }

/** What happened, oldest first, the same in a row as one line. */
export function told(events: Ev[], wrong: number[]): TimelineLine[] {
  const out: Said[] = []
  const add = (at: number, key: string, say: Said['say'] = times(key), n = 1, tone?: Said['tone']) => {
    const last = out.at(-1)
    if (last?.key === key) { last.n += n; last.say = say }
    else out.push({ at, key, say, n, ...(tone && { tone }) })
  }
  let away = false, layers = '', network = '', worst = 0
  const marks = [...wrong]
  const mark = (until: number) => { while (marks.length && marks[0]! <= until) { add(marks.shift()!, 'Felt wrong', times('Felt wrong'), 1, 'wrong'); worst = 0 } }
  events.forEach((e, i) => {
    mark(e.t)
    const slow = slowMs(e)
    if (slow !== undefined) {
      worst = Math.max(out.at(-1)?.key === 'slow' ? worst : 0, Math.round(slow))
      const most = worst
      add(e.t, 'slow', (n) => (n > 1 ? `Slow ${n} times, up to ${most} ms` : `Slow, ${most} ms`), 1, 'slow')
    }
    if (away && HIS.has(e.k)) { away = false; add(e.t, 'Came back') }
    if (e.k === 'tap') {
      const what = controlWords(e.n)
      // The chat that opened says it.
      if (what === 'a chat') for (let j = i + 1; j < events.length && events[j]!.t - e.t < 1500 && events[j]!.k !== 'tap'; j++) if (events[j]!.k === 'view') return
      add(e.t, `Tapped ${what}`)
    } else if (e.k === 'hold') add(e.t, `Held ${controlWords(e.n)}`)
    else if (e.k === 'swipe') add(e.t, `Swiped ${e.s ?? 'over the page'}`)
    else if (e.k === 'scroll') add(e.t, `Scrolled ${placeWords(e.n)}`)
    else if (e.k === 'view') add(e.t, `Opened ${viewWords(e.v)}`)
    else if (e.k === 'keys') add(e.t, `Typed in ${placeWords(e.n)}`, (n) => `Typed in ${placeWords(e.n)}, ${n} ${n === 1 ? 'key' : 'keys'}`, e.c ?? 1)
    else if (e.k === 'layer') {
      const now = e.n ?? ''
      // One that closes leaves those under it.
      if (now && !layers.startsWith(now)) add(e.t, `Opened ${layerWords(now)}`)
      layers = now
    } else if (e.k === 'app') {
      const gone = leaves(e), last = out.at(-1)
      if (gone === away) return
      away = gone
      // A window that lost the focus for a moment is no leaving.
      if (!gone && last?.key === 'Left the app' && last.n === 1 && e.t - last.at < 2 * SECOND) out.pop()
      else add(e.t, gone ? 'Left the app' : 'Came back')
    } else if (e.k === 'network' && e.s && e.s !== 'changed' && e.s !== network) {
      network = e.s
      if (e.s === 'offline') add(e.t, 'Went offline', undefined, 1, 'offline')
      else add(e.t, NETWORK[e.s] ?? 'The network changed')
    } else if (e.k === 'dead-tap') {
      if (!e.c) add(e.t, `Nothing came of a tap on ${controlWords(e.n)}`)
    } else if (e.k === 'notice') add(e.t, e.s === 'self' ? 'A red note by itself' : 'A red note')
    else if (PLAIN[e.k]) add(e.t, PLAIN[e.k]!)
  })
  mark(Infinity)
  return out.map(({ at, say, n, tone }) => ({ at, text: say(n), ...(tone && { tone }) }))
}

export class Timeline {
  private readonly kept = new Map<string, Kept>()

  /** `files`: the batches kept now. `names`: the hub's devices. */
  constructor(private readonly files: () => RecordFile[], private readonly names: () => Promise<Map<string, string>>) {}

  private async read(f: RecordFile): Promise<Recorded> {
    // Erased or pruned meanwhile.
    const text = await fs.readFile(f.file, 'utf8').catch(() => '')
    const out: Recorded = { events: [], wrong: [] }
    let n = 0
    for (const line of text.split('\n')) {
      if (++n % PART === 0) await breathe()
      let batch: TelemetryBatch
      try { batch = JSON.parse(line) } catch { continue }
      if (!Array.isArray(batch?.events)) continue
      // The gestures of a mark come once more with the batch they are of.
      if (batch.felt) out.wrong.push(batch.sent)
      else for (const e of batch.events) if (typeof e?.t === 'number' && typeof e.k === 'string') out.events.push(Object.assign(e, { by: undefined, session: batch.session }))
    }
    out.events.sort((a, b) => a.t - b.t)
    return out
  }

  private entry(f: RecordFile): Kept {
    let kept = this.kept.get(f.file)
    if (kept?.bytes !== f.bytes || kept.at !== f.at) this.kept.set(f.file, (kept = { bytes: f.bytes, at: f.at }))
    return kept
  }
  // What is kept of a file once it has been read: sums, so that the next page needs no second reading.
  private sum(kept: Kept, { events, wrong }: Recorded) {
    kept.used ??= inUse(events)
    kept.speed ??= { ...samplesOf(events), wrong: wrong.length }
  }
  private async summed(f: RecordFile) {
    const kept = this.entry(f)
    if (!kept.used || !kept.speed) this.sum(kept, kept.whole ?? (await this.read(f)))
    return { used: kept.used!, speed: kept.speed! }
  }

  // Devices by the name he knows them by: one paired anew under its name goes on in its lane.
  private async lanes(files: RecordFile[]) {
    const names = await this.names(), lanes = new Map<string, RecordFile[]>()
    for (const f of files) {
      const name = machineLabel(names.get(f.device)?.trim() ?? '') || REMOVED
      lanes.set(name, [...(lanes.get(name) ?? []), f])
    }
    return [...lanes].map(([name, files]) => ({ name, files })).sort((a, b) => Number(a.name === REMOVED) - Number(b.name === REMOVED) || a.name.localeCompare(b.name))
  }

  private around(files: RecordFile[], since: number, until: number) {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    // What waited on a device with no network comes a day later at most.
    return files.filter((f) => f.day >= day(since - HOUR) && f.day <= day(until + DAY))
  }
  private async whole(files: RecordFile[]): Promise<Recorded> {
    const all: Recorded[] = []
    for (const f of files) {
      const kept = this.entry(f)
      kept.whole ??= await this.read(f)
      this.sum(kept, kept.whole)
      all.push(kept.whole)
    }
    return { events: all.flatMap((r) => r.events).sort((a, b) => a.t - b.t), wrong: all.flatMap((r) => r.wrong).sort((a, b) => a - b) }
  }

  async days(edges: number[]): Promise<TimelineDays> {
    const files = this.files(), there = new Set(files.map((f) => f.file))
    for (const file of this.kept.keys()) if (!there.has(file)) this.kept.delete(file)
    const days: TimelineDays['days'] = edges.slice(0, -1).map((since) => ({ since, devices: [] }))
    for (const lane of await this.lanes(files)) {
      const used: Span[] = []
      for (const f of lane.files) used.push(...(await this.summed(f)).used)
      days.forEach((day, i) => {
        const here = cut(used, day.since, edges[i + 1]!)
        if (here.length) day.devices.push({ name: lane.name, minutes: minutes(here) })
      })
    }
    return { days }
  }

  async day(since: number, until: number): Promise<TimelineDay> {
    const files = this.around(this.files(), since, until), near = new Set(files.map((f) => f.file))
    // Only the day he looks at is held whole.
    for (const [file, kept] of this.kept) if (!near.has(file)) kept.whole = undefined
    const lanes: TimelineLane[] = [], taps: string[] = [], again: string[] = []
    for (const { name, files: own } of await this.lanes(files)) {
      const all = await this.whole(own)
      await breathe()
      const events = all.events.filter((e) => e.t >= since && e.t < until)
      const front = cut(own.flatMap((f) => this.entry(f).used ?? []), since, until), wrong = all.wrong.filter((t) => t >= since && t < until)
      if (!front.length && !wrong.length) continue
      lanes.push({
        id: own[0]!.device, name, minutes: minutes(front), used: joined(front, IDLE), offline: cut(offline(all.events), since, until), wrong,
        slow: joined(events.filter((e) => slowMs(e) !== undefined).map((e) => ({ from: e.t, to: e.t })), MINUTE),
      })
      for (const e of events) if (e.k === 'tap') taps.push(controlWords(e.n))
      again.push(...tappedAgain(events))
    }
    return { since, lanes, most: counted(taps), again: counted(again) }
  }

  async lines(device: string, since: number, until: number, skip: number): Promise<TimelineLines> {
    const lane = (await this.lanes(this.around(this.files(), since, until))).find((l) => l.files.some((f) => f.device === device))
    if (!lane) return { lines: [], total: 0 }
    const all = await this.whole(lane.files), here = (t: number) => t >= since && t <= until
    const lines = told(all.events.filter((e) => here(e.t)), all.wrong.filter(here))
    return { lines: lines.slice(skip, skip + LINES), total: lines.length }
  }

  /** The newest of the last seven days, by the day the hub received them, and what was before those. A device it no longer knows is left out. */
  async speed(now: number): Promise<SpeedReply> {
    const from = (days: number) => new Date(now - days * DAY).toISOString().slice(0, 10), week = from(SPEED_DAYS - 1), before = from(2 * SPEED_DAYS - 1), fresh = from(SPEED_FRESH - 1)
    const devices: SpeedReply['devices'] = []
    for (const { name, files } of await this.lanes(this.files().filter((f) => f.day >= before))) {
      if (name === REMOVED) continue
      const mine: Array<Samples & { wrong: number; fresh: boolean }> = [], was: Samples[] = []
      for (const f of files.toSorted((a, b) => (a.day < b.day ? -1 : 1))) { const { speed } = await this.summed(f); if (f.day >= week) mine.push({ ...speed, fresh: f.day >= fresh }); else was.push(speed) }
      const rows = speedRows(mine, was), counts = speedCounts(mine), wrong = mine.reduce((n, s) => n + s.wrong, 0)
      if (rows.length || wrong) devices.push({ name, rows, counts, wrong })
    }
    return { days: SPEED_DAYS, devices }
  }

  /** GET /client/telemetry/timeline?days=<ms>,<ms>...: where each day begins, and the end of the last. .../day?since=&until=:
   *  that day. .../lines?device=&since=&until=&skip=: what was done on it then.
   *  .../speed: how fast each device was in the last week. The owner's alone (telemetry.ts sees to it). */
  async handle(pathname: string, query: URLSearchParams): Promise<unknown | undefined> {
    const at = pathname.slice('/client/telemetry/timeline'.length)
    if (at === '') {
      const edges = (query.get('days') ?? '').split(',').map(Number)
      if (edges.length < 2 || edges.length > DAYS_MOST + 1 || !edges.every((ms, i) => Number.isFinite(ms) && ms > 0 && ms < 1e13 && (i === 0 || ms > edges[i - 1]!))) throw new HttpError(400, 'days must be times in milliseconds, one after another')
      return this.days(edges)
    }
    if (at === '/speed') return this.speed(Date.now())
    const since = Number(query.get('since')), until = Number(query.get('until'))
    if (!(since > 0 && until < 1e13 && until >= since && until - since <= LONGEST)) throw new HttpError(400, 'since and until must be times in milliseconds, a day apart at most')
    if (at === '/day') return this.day(since, until)
    if (at === '/lines') return this.lines(query.get('device') ?? '', since, until, Math.max(0, Math.floor(Number(query.get('skip')) || 0)))
    return undefined
  }
}
