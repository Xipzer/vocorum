// A file of the hub's comes in parts: asked for a range at a time, each asked for again until it is here, for as long as he
// looks. What has come stays. Slow is no failure and neither is a line that is gone: only the hub's own no is one.

import { useEffect, useState } from 'react'
import { asking, FIRST_MS, keptFiles, whenQuiet } from './api.ts'
import { originalProblem } from './media-export.tsx'
import { onBack } from './hub-away.ts'
import { native } from './native.ts'
import { store } from './store.ts'

export const FIRST = 64 * 1024
/** A part is what comes in about a second: a small question asked meanwhile waits no longer than that. */
const PART_MS = 1000
const PART = 128 * 1024, MOST = 1024 * 1024
/** Smaller only where one did not come at all: on a far line small parts are mostly waiting. */
const LEAST = 32 * 1024
/** Nothing of a part for so long: it is asked for again, a smaller one. */
const LATE_MS = 25_000
/** Two at a time: the next is on its way while one comes. */
const ASKED = 2

/** The hub's own no: he may not see it, or it is gone. */
export class Refused extends Error {}
class Late extends Error {}

/** One range of a file, asked for once. `packs`: the hub may pack one of a text, and says so by its type. Such a range is named in
 *  the address and, in a browser, nowhere else: asked for one by a header it cuts that out of the answer it kept, which is packed.
 *  An app keeps none, and its page may be newer than the hub: the header too, for a hub that knows nothing of the other. */
export async function askPart(url: string, from: number, to: number, signal: AbortSignal, packs = false) {
  signal.throwIfAborted()
  const own = new AbortController(), end = () => own.abort()
  let late = false
  const timer = setTimeout(() => { late = true; end() }, LATE_MS)
  signal.addEventListener('abort', end)
  try {
    // A header of our own: the app hands such a request on as it is, and does not take it for a film that plays.
    const named = packs && typeof DecompressionStream !== 'undefined'
    const answer = await fetch(named ? `${url}${url.includes('?') ? '&' : '?'}packed=${from}-${to - 1}` : url, { credentials: 'same-origin', signal: own.signal, headers: { 'x-vocorum-part': '1', ...((!named || native) && { range: `bytes=${from}-${to - 1}` }) } })
    if ([401, 403, 404, 410].includes(answer.status)) throw new Refused(originalProblem(answer))
    // Of nothing there is no part.
    const none = answer.status === 416 && answer.headers.get('content-range') === 'bytes */0'
    if (answer.status !== 206 && answer.status !== 200 && !none) throw new Error(String(answer.status))
    const part = answer.status === 206 || (named && answer.headers.has('content-range')), whole = !part
    const packed = named && part && answer.headers.get('content-type') === PACKED
    const body = none ? new ArrayBuffer() : await answer.arrayBuffer()
    const bytes = new Uint8Array(packed ? await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : body)
    const total = whole ? bytes.length : Number(/\/(\d+)$/.exec(answer.headers.get('content-range') ?? '')?.[1] ?? NaN)
    if (Number.isNaN(total) || (!whole && !bytes.length)) throw new Error('No such part')
    return { bytes, total, type: packed ? '' : answer.headers.get('content-type') ?? '', whole }
  } catch (e) {
    const kept = !(e instanceof Refused) && !signal.aborted && (await keptFiles.read(url))
    if (kept) return { bytes: new Uint8Array(await kept.slice(from, to).arrayBuffer()), total: kept.size, type: kept.type, whole: false }
    throw late ? new Late() : e
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', end)
  }
}
/** The type of an answer the page unpacks for itself (src/http.ts). */
const PACKED = 'application/gzip'
const pause = (failures: number) => Math.min(8000, 250 * 2 ** failures)

/** What may take several tries on a weak line, or `tries` of them. `told`: whether the line does not answer. */
export async function patiently<T>(ask: () => Promise<T>, signal: AbortSignal, tries = Infinity, told?: (away: boolean) => void): Promise<T> {
  for (let failures = 1; ; failures++) {
    try {
      const here = await ask()
      told?.(false)
      return here
    } catch (e) {
      if (e instanceof Refused || signal.aborted || failures >= tries) throw e
      if (failures > 1) told?.(true)
      await new Promise<void>((go) => {
        const on = () => { clearTimeout(timer); back(); signal.removeEventListener('abort', on); go() }
        const timer = setTimeout(on, pause(failures)), back = onBack(on)
        signal.addEventListener('abort', on)
      })
      signal.throwIfAborted()
    }
  }
}

/** A file on its way, in parts. It goes on where it was, whoever asks for it next. */
export class Arrival {
  readonly parts: Uint8Array<ArrayBuffer>[] = []
  got = 0
  total: number | null = null
  type = ''
  problem: string | null = null
  /** The line does not answer. It is asked again by itself. */
  away = false
  private readonly early = new Map<number, Uint8Array<ArrayBuffer>>()
  private readonly heard = new Set<() => void>()
  private readonly asks = new Set<AbortController>()
  private size = PART
  private next = 0
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private turn: (() => void) | undefined
  constructor(public url: string) {}

  /** How much of it is here, 0 to 1. */
  get share() { return this.total ? this.got / this.total : 0 }
  get done() { return this.total !== null && this.got === this.total }

  /** Hears of every change until it lets go; with nobody left to hear, nothing more is asked for. */
  watch(listener: () => void) {
    this.heard.add(listener)
    this.go()
    return () => {
      this.heard.delete(listener)
      if (!this.heard.size) this.rest()
    }
  }
  /** Asks at once, also after a refusal. */
  again() {
    this.problem = null
    this.rest()
    this.failures = 0
    this.go()
    this.tell()
  }
  give(bytes: Uint8Array<ArrayBuffer>) {
    this.parts.push(bytes)
    this.got = this.total = this.next = bytes.length
  }

  private tell() { for (const each of [...this.heard]) each() }
  private rest() {
    clearTimeout(this.timer)
    this.turn?.()
    this.turn = undefined
    for (const ask of this.asks) ask.abort()
    this.asks.clear()
    this.early.clear()
    this.next = this.got
  }
  private go(waited = false) {
    if (this.done || this.problem || !this.heard.size || this.turn) return
    // The first is what he waits for himself.
    if (!waited && this.total !== null && asking()) {
      this.turn = whenQuiet(() => { this.turn = undefined; this.go(true) }, FIRST_MS)
      return
    }
    // How long it is comes with the first.
    const most = this.total === null || this.failures ? 1 : ASKED
    while (this.asks.size < most && (this.total === null || this.next < this.total)) {
      const from = this.next
      const to = from + (this.total === null ? Math.min(FIRST, this.size) : this.size)
      this.next = this.total === null ? to : Math.min(to, this.total)
      void this.ask(from, this.next)
    }
  }
  private async ask(from: number, to: number) {
    const ask = new AbortController()
    this.asks.add(ask)
    const began = performance.now()
    try {
      const { bytes, total, type, whole } = await askPart(this.url, from, to, ask.signal, true)
      if (ask.signal.aborted) return
      this.type = type
      // Never more than twice what was tried: a short part says little of a long one.
      const second = bytes.length / Math.max(performance.now() - began, 1) * PART_MS
      this.size = Math.round(Math.max(Math.min(PART, this.size * 2), Math.min(MOST, second, bytes.length * 2)))
      if (whole && from) throw new Error('Not in parts')
      this.total = total
      if (this.next > total) this.next = total
      this.early.set(from, bytes)
      for (let part = this.early.get(this.got); part; part = this.early.get(this.got)) {
        this.early.delete(this.got)
        this.parts.push(part)
        this.got += part.length
      }
      // Fewer bytes than asked for: the rest of them is next.
      if (from + bytes.length < Math.min(to, total)) this.rest()
      this.failures = 0
      this.away = false
      this.asks.delete(ask)
      if (this.done) keptFiles.keep(this.url, new Blob(this.parts, { type }))
      this.go()
      this.tell()
    } catch (e) {
      if (ask.signal.aborted) return
      if (e instanceof Refused) {
        this.problem = e.message
        this.rest()
        return this.tell()
      }
      if (e instanceof Late) this.size = Math.max(LEAST, this.size / 2)
      this.rest()
      this.failures++
      // One that went wrong is nothing to tell: the next is under way.
      if (this.failures > 1 && !this.away) { this.away = true; this.tell() }
      this.timer = setTimeout(() => this.go(), pause(this.failures))
    } finally {
      this.asks.delete(ask)
    }
  }
}

/** The files looked at last, so a look at another and back starts nothing again. */
const recent = new Map<string, Arrival>()
const RECENT = 6
store.onViewerChange(() => recent.clear())
export function arrivalOf(id: string, url: string) {
  const arrival = recent.get(id) ?? new Arrival(url)
  arrival.url = url
  recent.delete(id)
  recent.set(id, arrival)
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!)
  return arrival
}

/** Asks for a file before it is shown. Resolves once it is here, or is not coming. */
export function askAhead(id: string, url: string, signal: AbortSignal) {
  const arrival = arrivalOf(id, url)
  return new Promise<void>((resolve) => {
    let leave = () => {}
    const look = () => { if (arrival.done || arrival.problem || signal.aborted) { leave(); resolve() } }
    leave = arrival.watch(look)
    signal.addEventListener('abort', look, { once: true })
    look()
  })
}

/** So much of what nobody looks at any more stays in memory. */
const MOST_KEPT = 8_000_000

/** The file at `url` for as long as this is on screen. Its link may be signed anew meanwhile: it is the same file. */
export function useArrival(url: string | null): Arrival | null {
  const file = url?.split('?')[0] ?? null
  const [state, setState] = useState<{ file: string; arrival: Arrival } | null>(null)
  const there = file && recent.get(file)
  const arrival = state && state.file === file ? state.arrival : there && there.done ? there : null
  useEffect(() => {
    if (!file) return
    const now = arrivalOf(file, url!)
    const leave = now.watch(() => setState({ file, arrival: now }))
    setState({ file, arrival: now })
    const back = onBack(() => { if (!now.done) now.again() })
    return () => {
      back()
      leave()
      if (now.got > MOST_KEPT) recent.delete(file)
    }
  }, [file]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!arrival || !url || arrival.url === url) return
    arrival.url = url
    if (arrival.problem) arrival.again()
  }, [arrival, url])
  return arrival
}
