// Tooltips for chrome controls: a dark label above the control, at once on hover as Discord's
// header icons (sidebar rows after a short delay), and at once on keyboard focus. It takes over native `title`s on controls inside the app
// chrome (icon buttons, the search bar, rail icons, sidebar thread rows) and on messages' times, so the two
// never show together.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from './text.ts'
import { listen } from './perf.ts'
import { raises, rests, ringed } from './last-input.ts'
import { placeTip } from './place.ts'
import { Avatar } from './Avatar.tsx'
import { Icon } from './icons.tsx'
import { callersIn, nameOfUser, useStore } from './store.ts'

const SCOPE = '.icon-button:not([data-tip-off]), .user-audio button, .panel-head button:is([title], [data-tip]), .start-who-member, .accent-swatch, .swatches > .settings-theme, .silent-mark, .recording-mark, [data-tip-wide], .search-field, .rail-item, .message-actions > button, .row-gear, .message .message-time, .message .row-time, .channel-list .channel[data-nav], .channel-list .linked-row, .used-command, .tally'
// Beside the control, as Discord does: server icons and sidebar rows, whose tooltip
// above would cover the rows over them.
const BESIDE = '.rail-item, .channel-list .channel'
/** The keyboard is on it, or on the radio it is the picture of. */
const reached = (el: Element) => ringed(el.querySelector(':scope > input[type="radio"]') ?? el)
// Sidebar rows wait, so running the pointer down the list stays quiet.
const ROW_DELAY = 400

/** `wide`: a sentence, not a control's label (`data-tip-wide` on what it explains): it may be wider than a label's 190px. */
type Tip = { text: string; anchor: HTMLElement; beside: boolean; out?: boolean; wide: boolean }

/** The nearest text under the pointer that its column cuts short, unless what it is in says it already. */
function cutText(target: Element): HTMLElement | null {
  let el = target
  for (let up = 0; up < 3 && el instanceof HTMLElement; up++, el = el.parentElement!) {
    const style = getComputedStyle(el)
    const cut = style.textOverflow === 'ellipsis' ? el.scrollWidth > el.clientWidth : style.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 2
    if (cut) return el.closest('[title], input, textarea') ? null : el
  }
  return null
}

function label(el: HTMLElement): string {
  const title = el.getAttribute('title')
  if (title) {
    el.dataset['tip'] = title
    el.removeAttribute('title')
  }
  return el.dataset['tip'] ?? el.getAttribute('aria-label') ?? ''
}

// A control held on a touch screen says what a mouse's hover and a keyboard's focus say: the
// control's own long press (usePress) asks for it here, so the three ways give one explanation.
const EXPLAIN = 'vocorum-explain'
const SAID_MS = 3000
export function explain(el: HTMLElement | null) {
  if (el) window.dispatchEvent(new CustomEvent(EXPLAIN, { detail: el }))
}

// Under a server's name, as Discord's: who is in a call there. As they come and go while it is up, too.
const FACES = 4
function InCall({ guild }: { guild: string }) {
  const people = useStore((d) => (d.state ? callersIn(d.state, guild).join(' ') : '')).split(' ').filter(Boolean)
  if (!people.length) return null
  const shown = people.length > FACES + 1 ? people.slice(0, FACES) : people
  return (
    <span className="tip-call">
      <Icon name="speaker" size={16} />
      {shown.map((id) => <Avatar key={id} id={id} name={nameOfUser(id) ?? ''} size="inline" immediate />)}
      {shown.length < people.length && <span>+{people.length - shown.length}</span>}
    </span>
  )
}

export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const placed = useRef<HTMLElement | null>(null)
  // The portal's frame excludes window chrome and safe areas. Intersect it with what is
  // visible when zoomed or when a keyboard covers the foot of the window.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !tip) return
    // Hidden before it was ever drawn (a press right as the pointer arrives): it has no place yet,
    // and would fade out in the window's corner, or over the control that had a label before it.
    if (tip.out) return el.dataset['side'] && placed.current === tip.anchor ? undefined : setTip(null)
    placed.current = tip.anchor
    const frame = el.parentElement!
    const view = window.visualViewport
    const place = () => {
      const anchor = tip.anchor.getBoundingClientRect()
      if (!anchor.width && !anchor.height) return setTip(null)
      const r = frame.getBoundingClientRect()
      const keyboard = parseFloat(document.documentElement.style.getPropertyValue('--kb-height')) || 0
      const room = {
        top: Math.max(r.top, view?.offsetTop ?? 0), left: Math.max(r.left, view?.offsetLeft ?? 0),
        right: Math.min(r.right, view ? view.offsetLeft + view.width : innerWidth),
        bottom: Math.min(r.bottom, innerHeight - keyboard, view ? view.offsetTop + view.height : innerHeight),
      }
      el.style.setProperty('--tip-room', `${room.right - room.left}px`)
      // Layout sizes ignore the entrance scale and include wrapped lines and shortcut caps.
      const at = placeTip(anchor, el.offsetWidth, el.offsetHeight, room, tip.beside)
      el.dataset['side'] = at.side
      el.style.left = `${at.left}px`
      el.style.top = `${at.top}px`
      el.style.setProperty('--arrow', `${at.arrow}px`)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(frame)
    watch.observe(el)
    watch.observe(tip.anchor)
    // A popout can set its new coordinates *after* the viewport resize without changing
    // the size of either the button or the label. Follow its positioning box too.
    const move = new MutationObserver(place)
    if (tip.anchor.offsetParent) move.observe(tip.anchor.offsetParent, { attributeFilter: ['style'] })
    view?.addEventListener('resize', place)
    const off = view && listen(view, 'scroll', place)
    window.addEventListener('vocorum:viewport', place)
    return () => {
      watch.disconnect()
      move.disconnect()
      view?.removeEventListener('resize', place)
      off?.()
      window.removeEventListener('vocorum:viewport', place)
    }
  }, [tip])
  // A control can become another under its tip (the microphone is Send while it records, and the microphone again when
  // it could not start): the tip says what the control is now.
  const named = tip && !tip.out && tip.anchor.matches(SCOPE) ? tip.anchor : null
  useLayoutEffect(() => {
    if (!named) return
    const words = new MutationObserver(() => {
      const text = label(named)
      setTip((t) => (t?.anchor === named && t.text !== text ? (text ? { ...t, text } : null) : t))
    })
    words.observe(named, { attributeFilter: ['title', 'aria-label', 'data-tip'] })
    return () => words.disconnect()
  }, [named])
  useEffect(() => {
    let timer = 0
    let gone = 0
    // On the steady clock: a time sync stepping the wall clock must not change the hand-off.
    let lastHidden = -Infinity
    let current: HTMLElement | null = null
    // A tip on screen or on its way out: with none, a hide (every scroll of anything) does nothing.
    let up = false
    const show = (el: HTMLElement, now: boolean, text = label(el)) => {
      // A control with nothing to say (a thread row has its own card) ends the last one's tip.
      if (!text) return hide()
      current = el
      clearTimeout(timer)
      const place = () => {
        if (current !== el || !el.isConnected) return
        up = true
        setTip({ text, anchor: el, beside: el.matches(BESIDE), wide: 'tipWide' in el.dataset || !el.matches(SCOPE) })
      }
      // Moving between controls keeps the tooltip up without waiting again.
      if (now || !el.matches('.channel-list *') || performance.now() - lastHidden < 600) place()
      else timer = window.setTimeout(place, ROW_DELAY)
    }
    // Discord's settles in ~100 ms and goes in ~70 (filmed; --tip-in, --tip-out).
    const hide = () => {
      clearTimeout(timer)
      if (!up && !current) return
      up = false
      if (current) lastHidden = performance.now()
      current = null
      setTip((t) => (t && !t.out ? { ...t, out: true } : t))
      clearTimeout(gone)
      gone = window.setTimeout(() => setTip((t) => (t?.out ? null : t)), motion() === 'auto' ? 0 : 70)
    }
    let offMove: (() => void) | undefined
    const over = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      const el = (e.target as HTMLElement).closest<HTMLElement>(SCOPE)
      if (el ? el === current : current?.contains(e.target as Node)) return
      if (el && raises(el)) return show(el, false)
      if (current && !reached(current)) hide()
      // Text cut short says the whole of itself once the pointer rests on it. Nothing is measured before.
      clearTimeout(timer)
      if (el || !raises(e.target as Element)) return
      // Where the text came to a pointer at rest (what he pressed there went away), not before that moves.
      if (e.type === 'pointerover' && rests(e)) return void (offMove = listen(window, 'pointermove', over, { once: true, passive: true }))
      timer = window.setTimeout(() => {
        const cut = e.target instanceof Element && !current && cutText(e.target)
        const text = cut ? cut.innerText.trim() : ''
        // A whole message under a two line preview is for opening, not for a tip.
        if (cut && text.length <= 600) show(cut, true, text)
      }, ROW_DELAY)
    }
    const focus = (e: FocusEvent) => {
      const el = (e.target as HTMLElement).closest?.<HTMLElement>(SCOPE)
      if (el && reached(el)) show(el, true)
    }
    // Asked for by a held control: shown at once, and gone by itself (the next touch hides it sooner).
    let said = 0
    const told = (e: Event) => {
      const el = (e as CustomEvent<HTMLElement>).detail
      show(el, true)
      clearTimeout(said)
      // Long enough to read: a sentence stays longer than a label.
      said = window.setTimeout(() => current === el && hide(), Math.max(SAID_MS, label(el).length * 60))
    }
    window.addEventListener(EXPLAIN, told)
    window.addEventListener('pointerover', over)
    window.addEventListener('pointerdown', hide, true)
    window.addEventListener('focusin', focus)
    window.addEventListener('focusout', hide)
    // A resize can move the page under a stationary pointer and scroll the chat behind a
    // dropdown. Neither should dismiss the label of a keyboard-focused button in it.
    const offHide = listen(window, 'scroll', e => {
      if (current && reached(current) && e.target instanceof Element && !e.target.contains(current)) return
      hide()
    }, true)
    return () => {
      window.removeEventListener(EXPLAIN, told)
      clearTimeout(said)
      window.removeEventListener('pointerover', over)
      offMove?.()
      window.removeEventListener('pointerdown', hide, true)
      window.removeEventListener('focusin', focus)
      window.removeEventListener('focusout', hide)
      offHide()
      clearTimeout(timer)
      clearTimeout(gone)
    }
  }, [])
  if (!tip) return null
  // Only a real shortcut in brackets becomes a key hint ("Search (Ctrl+F)"), not a name.
  const m = / \(((?:Ctrl|Alt|Shift|Esc|Enter|⌘|⌥|⇧)[^)]*)\)$/.exec(tip.text)
  const [main, keys] = m ? [tip.text.slice(0, m.index), m[1]] : [tip.text, undefined]
  return createPortal(
    <div className="tip-layer">
      <div ref={ref} className={`tip${tip.beside ? ' beside' : ''}${tip.wide ? ' wide' : ''}${tip.out ? ' out' : ''}`} dir="auto" role="tooltip">
        {main}
        {keys && <span className="tip-keys">{keys.split(/\s*\+\s*|\s+/).map((key, i) => <kbd key={i}>{key}</kbd>)}</span>}
        {tip.anchor.dataset['server'] && <InCall guild={tip.anchor.dataset['server']} />}
      </div>
    </div>,
    document.body,
  )
}
