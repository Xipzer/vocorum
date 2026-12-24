// A page of the Workspace comes in parts, and is shown from the first of them on. Before, the frame was sent to the page's
// address: in the apps the web view is given a file only when its last byte is there, one break started it anew from
// nothing, and a question put beside it, whether it is there, was answered "no" by a line that was busy with the page.
//
// So the app asks for it here, a range at a time, and hands the words to the frame, which writes them down
// (web/public/page-frame.js). A part that does not come is asked for again, for as long as he looks; what has come
// stays. Slow is no failure and neither is a line that is gone: only the hub's own no is one.

import { useEffect, useRef, useState, type RefObject } from 'react'
import { signed, UNSIGNED } from '../../src/page-sign.ts'
import { keepWorkspacePage, readPage } from './kept-pages.ts'
import { originalProblem } from './media-export.tsx'
import { appPlatform, native } from './native.ts'
import { onBack } from './outbox.ts'
import { store } from './store.ts'

const FIRST = 64 * 1024
const PART = 256 * 1024
const LEAST = 32 * 1024
/** Nothing of a part for so long: it is asked for again, a smaller one. */
const LATE_MS = 25_000
/** The few lines the frame begins with are asked for again after this. */
const FRAME_MS = 10_000
/** What the device kept is a help, never a thing to wait for: its storage may not answer at all. */
const KEPT_MS = 700
/** Two at a time: the next is on its way while one comes, and what else is asked of the hub still has its turn. */
const ASKED = 2

/** A file on its way, in parts. It goes on where it was, whoever asks for it next. */
class Arrival {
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
  constructor(public url: string) {}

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
    for (const ask of this.asks) ask.abort()
    this.asks.clear()
    this.early.clear()
    this.next = this.got
  }
  private go() {
    if (this.done || this.problem || !this.heard.size) return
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
    let late = false
    const timer = setTimeout(() => { late = true; ask.abort() }, LATE_MS)
    try {
      // A header of our own: the app hands such a request on as it is, and does not take it for a film that plays.
      const answer = await fetch(this.url, { credentials: 'same-origin', signal: ask.signal, headers: { range: `bytes=${from}-${to - 1}`, 'x-vocorum-part': '1' } })
      const no = answer.status === 401 || answer.status === 403 || answer.status === 404 || answer.status === 410
      if (no) {
        this.problem = originalProblem(answer) ?? null
        this.rest()
        return this.tell()
      }
      if (answer.status !== 206 && answer.status !== 200) throw new Error(String(answer.status))
      const bytes = new Uint8Array(await answer.arrayBuffer())
      if (ask.signal.aborted) return
      this.type = answer.headers.get('content-type') ?? ''
      const total = Number(/\/(\d+)$/.exec(answer.headers.get('content-range') ?? '')?.[1] ?? (answer.status === 200 ? bytes.length : NaN))
      if (Number.isNaN(total) || (answer.status === 206 && !bytes.length)) throw new Error('No such part')
      if (answer.status === 200 && from) throw new Error('Not in parts')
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
      this.go()
      this.tell()
    } catch {
      if (ask.signal.aborted && !late) return
      if (late) this.size = Math.max(LEAST, this.size / 2)
      this.rest()
      this.failures++
      // One that went wrong is nothing to tell: the next is under way.
      if (this.failures > 1 && !this.away) { this.away = true; this.tell() }
      this.timer = setTimeout(() => this.go(), Math.min(8000, 250 * 2 ** this.failures))
    } finally {
      clearTimeout(timer)
      this.asks.delete(ask)
    }
  }
}

/** The pages looked at last, so a look at another and back starts nothing again. */
const recent = new Map<string, Arrival>()
const RECENT = 6
store.onViewerChange(() => recent.clear())
function arrivalOf(id: string, url: string) {
  const arrival = recent.get(id) ?? new Arrival(url)
  arrival.url = url
  recent.delete(id)
  recent.set(id, arrival)
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!)
  return arrival
}

// Apple's player asks for every short run of a film by itself, and the app answers fast enough only for the chat's own files
// (pieces.rs); WebKit on Linux plays nothing from an app's own addresses. There the film is fetched here and handed over.
const hands = () => native && !/^(windows|android)$/.test(appPlatform() ?? '')

export type PageArrival = {
  /** Where the frame begins. */
  src: string | null
  /** There is something of it to see. */
  here: boolean
  problem: string | null
  /** What is still coming, once that takes a moment: how much of it is here, 0 to 1. */
  coming: { what: 'page' | 'film'; share: number; away: boolean } | null
  onLoad: () => void
  retry: () => void
}

/** The page of file `id` in `frame`. `key`: this showing of it. `url`: the file; `src`: the address it has as a page. */
export function usePageArrival(frame: RefObject<HTMLIFrameElement | null>, { key, thread, id, url, src, on }: { key: string; thread: string; id: string; url: string; src: string | null; on: boolean }): PageArrival {
  const [here, setHere] = useState(false)
  const [, changed] = useState(0)
  const [slow, setSlow] = useState(false)
  // The frame's own few lines did not come: once more, under another address.
  const [turn, setTurn] = useState(0)
  const film = useRef<Arrival | null>(null)
  const page = useRef<Arrival | null>(null)
  const began = useRef(false)
  const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const live = useRef({ url, src })
  live.current = { url, src }

  useEffect(() => {
    if (!on || !src) return
    let current = true
    let feed: (() => void) | undefined
    const small = `${url}${url.includes('?') ? '&' : '?'}page=1`
    const arrival = page.current = arrivalOf(id, small)
    const tell = () => { if (current) { feed?.(); changed((n) => n + 1) } }
    let leave = () => {}
    // What this device has kept is there before a question is asked.
    void Promise.race([arrival.got ? null : readPage(id), new Promise<null>((answer) => setTimeout(answer, KEPT_MS, null))]).then((kept) => {
      if (!current) return
      if (kept && !arrival.got) arrival.give(kept)
      leave = arrival.watch(tell)
      tell()
    })
    const slowly = setTimeout(() => setSlow(true), 1000)

    let port: MessagePort | undefined
    const films: Array<{ n: string; arrival: Arrival }> = []
    let noFilm = () => {}
    // The one asked for last is the one he wants to see.
    const nextFilm = () => {
      noFilm()
      const wanted = films.at(-1)
      film.current = wanted?.arrival ?? null
      if (!wanted) return void (noFilm = () => {})
      const listen = () => {
        if (!current) return
        const { arrival: a, n } = wanted
        if (a.done || a.problem) {
          films.splice(films.indexOf(wanted), 1)
          port?.postMessage({ film: n, file: a.done ? new Blob(a.parts, { type: a.type }) : null })
          queueMicrotask(nextFilm)
        }
        changed((x) => x + 1)
      }
      noFilm = wanted.arrival.watch(listen)
    }

    const onMessage = (e: MessageEvent) => {
      const shown = frame.current?.contentWindow
      if (!shown || e.source !== shown || (e.data as { vocorum?: unknown } | null)?.vocorum !== 'frame') return
      began.current = true
      clearTimeout(wait.current)
      const line = new MessageChannel()
      port?.close()
      port = line.port1
      films.length = 0
      nextFilm()
      shown.postMessage({ vocorum: 'page' }, '*', [line.port2])
      if (hands()) port.postMessage({ hand: true })
      const sign = new URL(src, location.href).search.slice(1)
      const words = new TextDecoder()
      let at = 0, held = '', ended = false
      feed = () => {
        let text = held
        for (; at < arrival.parts.length; at++) text += words.decode(arrival.parts[at], { stream: true })
        // A mark may lie across two parts.
        const keep = arrival.done ? 0 : Math.min(text.length, UNSIGNED.length - 1)
        const ready = signed(text, sign)
        // Marks that were whole are filled in, and the same length: the tail is still the tail.
        held = keep ? ready.slice(-keep) : ''
        if (ready.length > keep) port!.postMessage({ words: ready.slice(0, ready.length - keep) })
        if (!arrival.done || ended) return
        ended = true
        port!.postMessage({ end: true })
        void keepWorkspacePage(thread, id, arrival.parts)
      }
      port.onmessage = ({ data }: MessageEvent<{ drawn?: boolean; film?: unknown }>) => {
        if (!current) return
        if (data.drawn) setHere(true)
        if (typeof data.film === 'string' && /^\d{1,4}$/.test(data.film)) {
          const { url: file } = live.current, n = data.film
          const again = films.findIndex((f) => f.n === n)
          films.push(...(again < 0 ? [{ n, arrival: new Arrival(`${file}${file.includes('?') ? '&' : '?'}part=${n}`) }] : films.splice(again, 1)))
          nextFilm()
        }
      }
      feed()
    }
    window.addEventListener('message', onMessage)
    const back = onBack(() => {
      if (!arrival.done && !arrival.problem) arrival.again()
      film.current?.again()
      port?.postMessage({ again: true })
      if (!began.current) setTurn((n) => n + 1)
    })
    return () => {
      current = false
      began.current = false
      clearTimeout(slowly)
      clearTimeout(wait.current)
      window.removeEventListener('message', onMessage)
      back()
      leave()
      noFilm()
      port?.close()
      film.current = null
      setHere(false)
      setSlow(false)
    }
  }, [key, on]) // eslint-disable-line react-hooks/exhaustive-deps

  const anew = (ms: number) => {
    clearTimeout(wait.current)
    wait.current = setTimeout(() => { if (!began.current) setTurn((n) => n + 1) }, ms)
  }
  // A web view need not say that a frame did not load.
  useEffect(() => { if (on && src && !began.current) anew(FRAME_MS) }, [key, on, turn]) // eslint-disable-line react-hooks/exhaustive-deps

  const arrival = page.current
  const coming = film.current && !film.current.done ? { what: 'film' as const, arrival: film.current } : arrival && !arrival.done && !arrival.problem ? { what: 'page' as const, arrival } : null
  return {
    src: src && `${src.replace(/(?=\?|$)/, '/frame')}${turn ? `${src.includes('?') ? '&' : '?'}again=${turn}` : ''}`,
    here,
    problem: arrival?.problem ?? null,
    coming: coming && (slow || coming.arrival.away || coming.what === 'film') ? { what: coming.what, share: coming.arrival.total ? coming.arrival.got / coming.arrival.total : 0, away: coming.arrival.away } : null,
    // Loaded, and not a word from it: what loaded was the refusal of a line that is gone.
    onLoad: () => { if (!began.current) anew(Math.min(FRAME_MS, 1000 * 2 ** turn)) },
    retry: () => { page.current?.again(); film.current?.again(); if (!began.current) setTurn((n) => n + 1) },
  }
}
