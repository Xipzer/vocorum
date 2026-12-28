// What went wrong outside the text chat (a page, Settings, a dialog): one small red pill, the connection's own look
// (styles/53-offline-skeleton-gaps.css), a round Retry in it where it can be tried again. Nothing moves as it comes or goes.
// Over a dialog's or a sheet's card it stands just above that card, on the dim; where there is no room, over the card's title
// row, between its buttons. On a page and in Settings it floats at the foot; where the field he types in or the page's own
// button is there, at its head. The first screens (first/First.tsx) have one place for it on a phone: the row of the way back.
// It lives in what it is about, so it has the middle of that, goes where that goes and lies under what comes over it. An error
// in the text chat is ErrorRow.tsx, or this pill over the box (store.fail); what could not be loaded is NotLoaded.tsx.
// What lasts (an update that is held back, a folder that is gone) is no pill: grey words say it where it stands.
//
// One at a time, the newest. While the app says that the hub is away there is none: that pill says it. With something to
// press it stays until that is pressed or it is put away by a tap; without, it goes by itself, not while the pointer rests on it.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { saidAlone } from './failure.ts'
import { useAwaySaid } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { clearFoot } from './keyboard.ts'
import { restsAt } from './layers.ts'
import { useFades } from './LineParts.tsx'
import { redNote } from './red-notes.ts'
import { isPhone } from './viewport.ts'
import { Waits } from './WaitRing.tsx'

const SAID_MS = 8000
const LEAST_WIDE = 200

type Said = { of: ReactNode; words: string; noted?: string; retry?: () => void; act?: string; press: () => void; away: () => void; busy?: boolean; detail?: string; at: HTMLElement }
let said: Said[] = []
const told = new Set<() => void>()
const tell = () => { for (const heard of told) heard() }
const watch = (heard: () => void) => { told.add(heard); return () => void told.delete(heard) }
const newest = () => said.at(-1) ?? null

export function ErrorPill({ children, retry, act, busy, detail, onDismiss }: {
  /** What went wrong, in one short sentence. */
  children: ReactNode
  /** Tries it again. */
  retry?: (() => void) | undefined
  /** What else can be done about it, in a word or two. */
  act?: { label: string; run: () => void } | undefined
  /** Retry is under way: its button waits. */
  busy?: boolean
  /** A raw reason, for a pointer resting on it only. */
  detail?: string
  /** Put away, by him or by itself: for one of a list of failures. */
  onDismiss?: () => void
}) {
  const mark = useRef<HTMLSpanElement>(null), mine = useRef<Said | null>(null), live = useRef({ retry, act, onDismiss })
  live.current = { retry, act, onDismiss }
  const tries = Boolean(retry), label = act?.label
  useLayoutEffect(() => {
    const now: Said = { of: children, words: mark.current!.textContent, busy, detail, at: mark.current!, act: label, press: () => live.current.act?.run(), away: () => live.current.onDismiss?.(), ...(tries && { retry: () => live.current.retry?.() }) }
    const was = mine.current
    // The same one with a turning ring is no newer than it was; one he put away comes back when it has failed again.
    if (was && said.includes(was)) now.noted = was.noted
    said = was && said.includes(was) ? said.map((s) => (s === was ? now : s)) : busy || (was?.of === children && !was?.busy) ? said : [...said, now]
    mine.current = now
    tell()
  }, [children, busy, detail, tries, label])
  useLayoutEffect(() => () => { said = said.filter((s) => s !== mine.current); mine.current = null; tell() }, [])
  // The words themselves, where they belong and once in the page: a screen reader hears them there, inside its dialog. The
  // pill, which may be drawn outside of that, only shows them.
  return <span ref={mark} role="alert" className="visually-hidden">{children}</span>
}

const putAway = (one: Said) => { said = said.filter((s) => s !== one); tell(); one.away() }

/** The parts of the window with a middle and a foot of their own. */
const PAGES = '.settings-main, .side-panel, .voice-main, .chat'
/** What stands at the foot of one and is pressed or written in there. */
const BARS = '.modal-footer, .chat .footer, .chat .archived-bar, .talk-screen-controls, .hold-sentence button, .voice-controls'
/** The title row of a card or a page. */
const HEAD = '.modal-header, .sheet-head, .panel-head, .chat-header, .settings-head'

/** The card it belongs to (a dialog, a sheet, Settings; else the window), the layer that dims the app behind a card, and what
 *  it is drawn in (`within`): that layer, the card, or the part of the app it is about. */
function placeOf(at: HTMLElement) {
  const card = at.closest<HTMLElement>('.overlay > *, .sheet-layer > .sheet, [role=dialog]') ?? document.body
  const over = card.parentElement?.matches('.overlay, .sheet-layer') ? card.parentElement : null
  return { card, over, within: over ?? (card === document.body ? at.closest<HTMLElement>(PAGES) : null) ?? card }
}

/** One in the app: draws the newest. */
export function ErrorPills() {
  const away = useAwaySaid()
  const newestSaid = useSyncExternalStore(watch, newest)
  const now = away ? null : newestSaid
  const pill = useRef<HTMLDivElement>(null)
  const last = useRef<({ one: Said } & ReturnType<typeof placeOf>) | null>(null)
  if (now && last.current?.one !== now) last.current = { one: now, ...placeOf(now.at) }
  const shown = useFades(Boolean(now), pill)
  // Told as it comes up: not again as its ring turns, or as a newer one over it has gone.
  useEffect(() => {
    if (!now || now.noted === now.words) return
    now.noted = now.words
    redNote(now.words)
  }, [now])
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!now || now.retry || now.act || held) return
    const timer = window.setTimeout(() => putAway(now), SAID_MS)
    return () => window.clearTimeout(timer)
  }, [now, held])
  const card = last.current?.card, layer = last.current?.over, within = last.current?.within
  useLayoutEffect(() => {
    const el = pill.current
    if (!el || !card || !within || !now) return
    const page = now.at.closest<HTMLElement>(PAGES) ?? card
    const sizes = new ResizeObserver(() => place())
    const say = (name: string, px: number) => el.style.setProperty(name, `${px}px`)
    const place = () => {
      const whole = restsAt(within), over = restsAt(page), middle = (over.left + over.right) / 2
      // The bars of the device are the window's: a part of the app can begin under them, and end over the lower one on a keyboard.
      const all = card === document.body ? restsAt(card) : whole
      const most = (px: number) => {
        say('--pill-most', px)
        // More than two lines beside its button: the button goes under the words.
        el.removeAttribute('data-under')
        const words = el.querySelector<HTMLElement>('[data-words]')!
        el.toggleAttribute('data-under', words.offsetHeight > 2.5 * parseFloat(getComputedStyle(words).lineHeight) && Boolean(el.querySelector('button')))
      }
      // In the part it is about it keeps the middle by itself, also as that grows or gives way.
      el.style.left = within === page ? '' : `${middle - whole.left}px`
      most(over.right - over.left - 24)
      const first = !layer && isPhone() ? now.at.closest('.first') : null
      el.toggleAttribute('data-head', Boolean(layer ?? first))
      // On a first screen beside the way back, over the middle of what he reads as long as it fits there, and as high where
      // there is none.
      if (first) {
        const box = first.querySelector<HTMLElement>('.login-card')!, css = getComputedStyle(box), back = first.querySelector<HTMLElement>('.first-head button')
        const read = restsAt(first.querySelector<HTMLElement>('.first-side')!), from = back ? restsAt(back).right + 8 : over.left + 12, to = over.right - 12
        most(to - from)
        const half = el.offsetWidth / 2
        el.style.left = `${Math.min(Math.max((read.left + read.right) / 2, from + half), to - half)}px`
        return say('--pill-top', restsAt(box).top + parseFloat(css.paddingTop) + (parseFloat(css.getPropertyValue('--header')) - el.offsetHeight) / 2)
      }
      if (!layer) {
        // At the foot, clear of the bar that the page keeps there and of a keyboard over it.
        const found = [...page.querySelectorAll<HTMLElement>(BARS)]
        for (const bar of found) sizes.observe(bar)
        const bars = found.filter((bar) => bar.offsetHeight).map(restsAt).filter((bar) => Math.abs((bar.left + bar.right) / 2 - middle) < (bar.right - bar.left + el.offsetWidth) / 2)
        say('--pill-foot', whole.bottom - Math.min(over.bottom - 16, clearFoot() - 12, ...bars.map((bar) => bar.top - 8)))
        say('--pill-up', all.bottom - whole.bottom)
        // Over the field that has his words, or the button the page is about: then at the page's head.
        const spot = restsAt(el), typing = document.activeElement?.matches('input, textarea, [contenteditable]') ? [document.activeElement] : []
        const covers = [...typing, ...page.querySelectorAll('.button:is(.primary, .success, .danger), button[type=submit]')].some((it) => {
          const r = it.getBoundingClientRect()
          return page.contains(it) && r.width && r.top < spot.bottom && r.bottom > spot.top && r.left < middle + el.offsetWidth / 2 && r.right > middle - el.offsetWidth / 2
        })
        if (!covers) return
        el.toggleAttribute('data-head', true)
      }
      // A phone's sheet rises with the keyboard, its layer with it: the top of the screen is that much lower in there.
      say('--pill-lift', layer?.matches('.sheet-layer.phone') ? parseFloat(getComputedStyle(layer).getPropertyValue('--kb-up')) || 0 : all.top - whole.top)
      say('--pill-top', -9999)
      const highest = el.offsetTop, above = over.top - whole.top - 12 - el.offsetHeight
      if (layer && above >= highest) return say('--pill-top', above)
      const head = page.querySelector<HTMLElement>(HEAD)
      if (!head?.offsetHeight) return say('--pill-top', over.top - whole.top + 8)
      const row = restsAt(head), sides = [...head.querySelectorAll('button')].filter((b) => b.offsetHeight).map(restsAt)
      const room = Math.min(...sides.map((b) => 2 * Math.max(b.left - middle, middle - b.right) - 16))
      // Between buttons that leave it no width for words it goes under the row.
      if (room < LEAST_WIDE) return say('--pill-top', row.bottom - whole.top + 8)
      most(Math.min(over.right - over.left - 24, room))
      say('--pill-top', (row.top + row.bottom - el.offsetHeight) / 2 - whole.top)
    }
    place()
    sizes.observe(card)
    if (page !== card) sizes.observe(page)
    if (layer) sizes.observe(layer)
    const keyboard = new MutationObserver(place)
    keyboard.observe(document.documentElement, { attributeFilter: ['data-kb', 'data-kb-rest'] })
    document.addEventListener('focusin', place)
    return () => {
      sizes.disconnect()
      keyboard.disconnect()
      document.removeEventListener('focusin', place)
    }
  }, [card, layer, within, now])
  if (!shown || !last.current) return null
  const { one } = last.current, gone = !now
  return createPortal(
    <div ref={pill} className="error-pill" title={one.detail} data-swipe="off" data-gone={gone || undefined} aria-hidden={gone || undefined} onClick={() => putAway(one)}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHeld(true)} onPointerLeave={() => setHeld(false)}>
      <Icon name="error" size={16} />
      <span aria-hidden data-words={saidAlone(one.words)} />
      {one.act && <button type="button" className="offline-act" onClick={(e) => { e.stopPropagation(); putAway(one); one.press() }}>{one.act}</button>}
      {one.retry && <button type="button" className="offline-act round" aria-label="Retry" title="Retry" aria-disabled={one.busy || undefined} onClick={(e) => { e.stopPropagation(); if (!one.busy) one.retry!() }}><Waits on={!!one.busy} failed={null} soon icon="retry" size={14} /></button>}
    </div>, last.current.within)
}
