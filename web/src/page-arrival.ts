// A page of the Workspace comes in parts, and is shown from the first of them on. Before, the frame was sent to the page's
// address: in the apps the web view is given a file only when its last byte is there, one break started it anew from
// nothing, and a question put beside it, whether it is there, was answered "no" by a line that was busy with the page.
//
// So the app asks for it here, a range at a time, and hands the words to the frame, which writes them down
// (web/public/page-frame.js). A part that does not come is asked for again, for as long as he looks; what has come
// stays. Slow is no failure and neither is a line that is gone: only the hub's own no is one.

import { useEffect, useRef, useState, type RefObject } from 'react'
import { signed, UNSIGNED } from '../../src/page-sign.ts'
import { Arrival, arrivalOf } from './arrival.ts'
import { keepWorkspacePage, readPage } from './kept-pages.ts'
import { appCan, appPlatform, native } from './native.ts'
import { onBack } from './hub-away.ts'
import type { ItemPlace } from './item-places.ts'

/** The few lines the frame begins with are asked for again after this. */
const FRAME_MS = 10_000
/** What the device kept is a help, never a thing to wait for: its storage may not answer at all. */
const KEPT_MS = 700

// Apple's player asks for every short run of a film by itself, and the app answers fast enough only for the chat's own files
// (pieces.rs); WebKit on Linux plays nothing from an app's own addresses. There the film is fetched here and handed over,
// until the app says that it answers for a page's films too.
const hands = () => native && !/^(windows|android)$/.test(appPlatform() ?? '') && !appCan('workspace-films')

/** What a page is asked for by, and where: its words without its films and pictures. */
export const wordsOf = (url: string) => `${url}${url.includes('?') ? '&' : '?'}page=1`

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
  /** To the page: `asked`, it asked for something; `sent`, that went to its agent; `answers`, what he picks in it is kept already. */
  tell: (what: 'asked' | 'sent' | 'answers') => void
  /** What he did in it is done again, and he pressed nothing in it since: what it asks for now is not his asking. */
  returns: () => boolean
}

/** The page of file `id` in `frame`. `key`: this showing of it. `url`: the file; `src`: the address it has as a page. */
export function usePageArrival(frame: RefObject<HTMLIFrameElement | null>, { key, thread, id, url, src, on, place, onBusy }: { key: string; thread: string; id: string; url: string; src: string | null; on: boolean; place: ItemPlace; onBusy: (busy: boolean) => void }): PageArrival {
  const [here, setHere] = useState(false)
  const [, changed] = useState(0)
  const [slow, setSlow] = useState(false)
  // The frame's own few lines did not come: once more, under another address.
  const [turn, setTurn] = useState(0)
  const film = useRef<Arrival | null>(null)
  const page = useRef<Arrival | null>(null)
  const began = useRef(false)
  const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const line = useRef<MessagePort | undefined>(undefined), returns = useRef(false)
  const live = useRef({ url, src, onBusy })
  live.current = { url, src, onBusy }

  useEffect(() => {
    if (!on || !src) return
    let current = true
    let feed: (() => void) | undefined
    const arrival = page.current = arrivalOf(id, wordsOf(url))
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
      const said = e.data as { vocorum?: unknown; keeps?: unknown } | null
      if (!shown || e.source !== shown) return
      if (said?.vocorum === 'own') returns.current = false
      if (said?.vocorum !== 'frame') return
      began.current = true
      clearTimeout(wait.current)
      const channel = new MessageChannel()
      port?.close()
      line.current = port = channel.port1
      films.length = 0
      nextFilm()
      shown.postMessage({ vocorum: 'page' }, '*', [channel.port2])
      const left = place.read<{ steps?: unknown[] }>('page') ?? null
      returns.current = Boolean(said.keeps && left?.steps?.length)
      port.postMessage({ place: left })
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
      port.onmessage = ({ data }: MessageEvent<{ drawn?: boolean; film?: unknown; place?: object | null; busy?: unknown }>) => {
        if (!current) return
        if (data.drawn) setHere(true)
        if (data.busy !== undefined) live.current.onBusy(data.busy === true)
        if (data.place !== undefined) place.write('page', data.place ?? undefined)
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
      line.current = undefined
      returns.current = false
      live.current.onBusy(false)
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
    coming: coming && (slow || coming.arrival.away || coming.what === 'film') ? { what: coming.what, share: coming.arrival.share, away: coming.arrival.away } : null,
    // Loaded, and not a word from it: what loaded was the refusal of a line that is gone.
    onLoad: () => { if (!began.current) anew(Math.min(FRAME_MS, 1000 * 2 ** turn)) },
    tell: (what) => line.current?.postMessage({ [what]: true }),
    returns: () => returns.current,
    retry: () => { page.current?.again(); film.current?.again(); if (!began.current) setTurn((n) => n + 1) },
  }
}
