// What went wrong outside the text chat (a page, Settings, a dialog): one small red pill, the connection's own look
// (styles/53-offline-skeleton-gaps.css), a round Retry in it where it can be tried again. It floats at the foot of the card or
// page it belongs to, above that card's buttons, so nothing moves as it comes or goes. An error in the text chat is
// ErrorNote.tsx; what could not be loaded is NotLoaded.tsx. What lasts (an update that is held back) is no pill: the
// heading says it and the grey line under it says why.
//
// One at a time, the newest. While the app says that the hub is away there is none: that pill says it. With Retry it stays
// until it is pressed or put away by a tap; without, it goes by itself, not while the pointer rests on it.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAwaySaid } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { restsAt } from './layers.ts'
import { useFades } from './LineParts.tsx'
import { Waits } from './WaitRing.tsx'

const SAID_MS = 8000

type Said = { words: ReactNode; retry?: () => void; busy?: boolean; detail?: string; at: HTMLElement }
let said: Said[] = []
const told = new Set<() => void>()
const tell = () => { for (const heard of told) heard() }
const watch = (heard: () => void) => { told.add(heard); return () => void told.delete(heard) }
const newest = () => said.at(-1) ?? null

export function ErrorPill({ children, retry, busy, detail }: {
  /** What went wrong, in one short sentence. */
  children: ReactNode
  /** Tries it again. */
  retry?: () => void
  /** Retry is under way: its button waits. */
  busy?: boolean
  /** A raw reason, for a pointer resting on it only. */
  detail?: string
}) {
  const mark = useRef<HTMLSpanElement>(null), mine = useRef<Said | null>(null), again = useRef(retry)
  again.current = retry
  const tries = Boolean(retry)
  useLayoutEffect(() => {
    const now: Said = { words: children, busy, detail, at: mark.current!, ...(tries && { retry: () => again.current?.() }) }
    const was = mine.current
    // The same one with a turning ring is no newer than it was; one he put away comes back when it has failed again.
    said = was && said.includes(was) ? said.map((s) => (s === was ? now : s)) : busy || (was?.words === children && !was?.busy) ? said : [...said, now]
    mine.current = now
    tell()
  }, [children, busy, detail, tries])
  useLayoutEffect(() => () => { said = said.filter((s) => s !== mine.current); mine.current = null; tell() }, [])
  return <span ref={mark} hidden />
}

const putAway = (one: Said) => { said = said.filter((s) => s !== one); tell() }

/** The card it belongs to: a dialog, a sheet, Settings; else the window. */
const cardOf = (at: HTMLElement) => at.closest<HTMLElement>('[role=dialog]') ?? document.body

/** One in the app: draws the newest. */
export function ErrorPills() {
  const away = useAwaySaid()
  const newestSaid = useSyncExternalStore(watch, newest)
  const now = away ? null : newestSaid
  const pill = useRef<HTMLDivElement>(null)
  const last = useRef<{ one: Said; card: HTMLElement } | null>(null)
  if (now && last.current?.one !== now) last.current = { one: now, card: cardOf(now.at) }
  const shown = useFades(Boolean(now), pill)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!now || now.retry || held) return
    const timer = window.setTimeout(() => putAway(now), SAID_MS)
    return () => window.clearTimeout(timer)
  }, [now, held])
  const card = last.current?.card
  useLayoutEffect(() => {
    const el = pill.current
    if (!el || !card || !now) return
    const page = now.at.closest<HTMLElement>('.settings-main') ?? card
    const place = () => {
      const whole = restsAt(card), over = restsAt(page)
      const foot = [...card.querySelectorAll<HTMLElement>('.modal-footer, .sheet-scroll + *')].find((bar) => card !== document.body && bar.offsetHeight)
      el.style.left = `${(over.left + over.right) / 2 - whole.left}px`
      el.style.setProperty('--pill-foot', foot ? `${whole.bottom - restsAt(foot).top + 8}px` : '0px')
    }
    place()
    const sizes = new ResizeObserver(place)
    sizes.observe(card)
    if (page !== card) sizes.observe(page)
    return () => sizes.disconnect()
  }, [card, now])
  if (!shown || !last.current) return null
  const { one } = last.current, gone = !now
  return createPortal(
    <div ref={pill} className="error-pill" role={gone ? undefined : 'alert'} title={one.detail} data-swipe="off" data-gone={gone || undefined} aria-hidden={gone || undefined} onClick={() => putAway(one)}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHeld(true)} onPointerLeave={() => setHeld(false)}>
      <Icon name="error" size={16} />
      <span>{one.words}</span>
      {one.retry && <button type="button" className="offline-act round" aria-label="Retry" title="Retry" aria-disabled={one.busy || undefined} onClick={(e) => { e.stopPropagation(); if (!one.busy) one.retry!() }}><Waits on={!!one.busy} failed={null} soon icon="retry" size={14} /></button>}
    </div>, last.current.card)
}
