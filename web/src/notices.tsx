// What the app says for a moment: a thing done, or one that failed, the one owner of both. store.notice
// and store.fail say it; it is drawn once, here, wherever he is. One rule for where: never on words he reads.
// What is done, with nothing to press, is the pill on the head bar; a tap puts it away. A failure, or what offers
// something to press, stands over the message box of the chat on screen, which gives it room as it gives a reply's
// bar; else on the head bar, over whatever page, list or sheet he is on, with Back beside it on a phone. A failure
// is announced as one and has a Dismiss: over the message box it is the red pill (styles/08-composer.css),
// on the head bar the red pill (ErrorPill.tsx). Each goes as it came.
// What is done to a row of a panel or page (dismissed, with Undo) is said there, by PanelNotice, on room of its own at
// the foot: the list ends above it.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useAloud } from './aloud.ts'
import { ErrorPill } from './ErrorPill.tsx'
import { saidAlone } from './failure.ts'
import { placeInFoot } from './foot-grows.ts'
import { Icon } from './icons.tsx'
import { useLayerOpen } from './layers.ts'
import { useFades } from './LineParts.tsx'
import { focusHome } from './live-rows.ts'
import { motionAt } from './motion.ts'
import { store, useStore, type Notice } from './store.ts'
import { WaitLine } from './WaitRing.tsx'
import { PHONE, useMediaQuery } from './viewport.ts'

const DONE_MS = 3000
// Long enough to read why, or to press what it offers.
const FAILED_MS = 8000

const isPill = (notice: Notice) => Boolean(notice.pill || (!notice.bad && !notice.action))

/** What was said stands there until it has gone (`gone`: on its way out, no longer his to press). */
function useSaid(now: Notice | null, el: RefObject<HTMLElement | null>) {
  const last = useRef(now)
  if (now) last.current = now
  return useFades(Boolean(now), el) && last.current ? { notice: last.current, gone: !now } : null
}

// Where the top of what stands over a message box is, null while nothing does: the card of a new message, bottom right on
// a computer, stands clear of it, whose Undo is at that end.
let overBox: number | null = null
const overTold = new Set<() => void>()
const setOverBox = (top: number | null) => {
  if (top === overBox) return
  overBox = top
  for (const tell of overTold) tell()
}
export const useOverBox = () => useSyncExternalStore((tell) => { overTold.add(tell); return () => void overTold.delete(tell) }, () => overBox)

// The chats' feet, where a notice stands while its chat is on screen.
const slots = new Map<HTMLElement, string>()
const told = new Set<() => void>()
let feet = 0
const changed = () => { feet++; for (const tell of told) tell() }
// It waits while the pointer is on it or the focus in it.
let held = false
// The foot the notice stands in: one answer for every chat, looked for once the page is laid out.
let foot: HTMLElement | null = null
const hold = (on: boolean) => { if (held !== on) { held = on; changed() } }
const watch = (tell: () => void) => { told.add(tell); return () => void told.delete(tell) }

/** In a chat's foot: a notice is drawn here, over the box. */
export function NoticeSlot({ chat }: { chat: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    slots.set(el, chat)
    changed()
    return () => {
      slots.delete(el)
      changed()
      if (![...slots.values()].includes(chat)) store.leftChat(chat)
    }
  }, [chat])
  // Drawn by the chat itself, so its footer gets the focus when a notice held by the keyboard goes.
  const notice = useStore((d) => d.notice)
  const mine = useSyncExternalStore(watch, () => foot !== null && foot === ref.current)
  const bar = useRef<HTMLDivElement>(null)
  const said = useSaid(notice && !isPill(notice) && mine ? notice : null, bar)
  return <div ref={ref} className="notice-slot">{said && <Snackbar bar={bar} {...said} />}</div>
}

// Whether a panel lies over the place of a notice in this foot: the Inbox, a search, the Workspace over the chat. It was
// cut off by it. A menu or a tip is gone in a moment and moves nothing.
function under(el: HTMLElement) {
  const r = el.parentElement!.getBoundingClientRect(), chat = el.closest('.chat')
  return [r.left + 16, r.left + r.width / 2, r.right - 16].some((x) => {
    const over = document.elementFromPoint(x, r.top - 20)
    return Boolean(over && chat && !chat.contains(over) && !over.contains(chat) && !over.closest('.sheet-layer, .menu-pop, [role=menu], [role=tooltip]'))
  })
}

// The foot to stand in: its own chat's, else the one he is in, else the first. Not one a phone has slid
// away or a page or dialog covers.
function footFor(chat: string | undefined, covered: boolean) {
  if (covered) return null
  const seen = [...slots.keys()].filter((el) => !el.closest('[aria-hidden=true], [inert]') && el.parentElement!.getClientRects().length)
  const free = seen.filter((el) => !under(el))
  return free.find((el) => slots.get(el) === chat) ?? free.find((el) => el.closest('.chat')?.contains(document.activeElement)) ?? free[0] ?? null
}

/** One in the app's shell: how long a notice stays, and drawing it where no chat does. */
export function Notices() {
  const notice = useStore((d) => d.notice)
  const phone = useMediaQuery(PHONE)
  const layer = useLayerOpen()
  // With nothing to say it is all the same where the feet are.
  const now = useSyncExternalStore(watch, () => (store.data.notice ? feet : 0))
  // Null until looked for, so a notice is never drawn in two places.
  const [place, setPlace] = useState<{ notice: unknown; foot: HTMLElement | null } | null>(null)
  useLayoutEffect(() => {
    const next = notice && !isPill(notice) ? footFor(notice.chat, layer && phone) : null
    if (next !== foot) { foot = next; changed() }
    if (place?.notice !== notice || place.foot !== next) setPlace({ notice, foot: next })
  }, [notice, phone, layer, now])
  useEffect(() => store.ownNotices(), [])
  // A chat comes to the front, or goes from it, by these marks: the notice goes with it (it stayed at the head over the
  // chat a phone had just slid in, which was still marked as away when its foot was first there).
  useEffect(() => {
    if (!notice || isPill(notice)) return
    const marks = new MutationObserver(changed)
    marks.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-hidden', 'inert'] })
    // A panel opened over it, or closed, carries no such mark; it may still be moving when it is there.
    const look = window.setInterval(() => { if (footFor(notice.chat, layer && phone) !== foot) changed() }, 200)
    return () => { marks.disconnect(); window.clearInterval(look) }
  }, [notice, layer, phone])
  useEffect(() => {
    if (!notice || held) return
    const timer = window.setTimeout(() => store.clearNotice(notice), !notice.pill && (notice.bad || notice.action) ? FAILED_MS : DONE_MS)
    return () => window.clearTimeout(timer)
  }, [notice, held])
  // A failure is an alert where it stands, which every reader says.
  useAloud(notice && !notice.bad ? [saidAlone(notice.text), notice.action?.label].filter(Boolean).join('. ') : null)
  const el = useRef<HTMLDivElement>(null)
  const said = useSaid(notice && place?.notice === notice && !place.foot ? notice : null, el)
  if (!said) return null
  const { notice: shown, gone } = said
  return createPortal(isPill(shown) ? (
    <div ref={el} role={gone ? undefined : shown.bad ? 'alert' : 'status'} aria-live={shown.bad ? undefined : 'off'} className={`copy-notice${shown.bad || shown.going ? '' : ' ok'}`} data-swipe="off" data-gone={gone || undefined} aria-hidden={gone || undefined} onClick={() => store.clearNotice(shown)}>
      {shown.going ? <WaitLine>{saidAlone(shown.text)}</WaitLine> : <>{!shown.plain && <Icon name={shown.bad ? 'error' : 'check'} size={16} />}{saidAlone(shown.text)}</>}
    </div>
  ) : <Snackbar bar={el} notice={shown} gone={gone} head />, document.body)
}

function Snackbar({ bar: ref, notice, gone, head }: { bar: RefObject<HTMLDivElement | null>; notice: Notice; gone: boolean; head?: boolean }) {
  // Either holds it: the pointer leaving does not let go of one with the focus in it.
  const on = useRef({ pointer: false, focus: false, mic: false })
  const holds = (by: 'pointer' | 'focus' | 'mic', now: boolean) => { on.current[by] = now; hold(on.current.pointer || on.current.focus || on.current.mic) }
  useEffect(() => () => hold(false), [])
  useLayoutEffect(() => {
    const bar = ref.current, footer = bar?.closest('.notice-slot')?.parentElement, foot = footer?.parentElement
    if (!bar || !footer || !foot) return
    // The chat ends above it (media.css .jump-dock.bottom), and Jump to present with it, until it has gone.
    // The status line floats above the footer. It can wrap, grow a panel,
    // or sit partly over the upload row. Keep the notice out of its hit area.
    const place = () => {
      const edge = footer.getBoundingClientRect().top + footer.clientTop
      // A full-height popover needs to leave the same room above it.
      const room = `${bar.offsetHeight + 12}px`
      if (foot.style.getPropertyValue('--notice-room') !== room) foot.style.setProperty('--notice-room', room)
      let clearance = 0, line = 0
      for (const el of targets) {
        const box = placeInFoot(el)
        if (!box.height) continue
        clearance = Math.max(clearance, edge - box.top)
        if (el.matches('.status-line')) line = clearance
      }
      // What the chat gives up: the notice and the line under it, not the panel he opened from that line.
      foot.style.setProperty('--notice-keep', `${Math.ceil(bar.offsetHeight + 12 + line)}px`)
      bar.style.setProperty('--notice-clearance', `${clearance ? Math.ceil(clearance) + 4 : 0}px`)
      // As it is laid out: it may still be sliding in.
      if (bar.offsetParent) setOverBox(Math.round(bar.offsetParent.getBoundingClientRect().top + bar.offsetTop))
    }
    const sizes = new ResizeObserver(place)
    let targets: Element[]
    const track = () => {
      targets = [...foot.querySelectorAll(':scope > .footer > .status-line, :scope > .footer > .status-line .wait-lift')]
      sizes.disconnect()
      sizes.observe(footer)
      sizes.observe(bar)
      for (const el of targets) sizes.observe(el)
      place()
    }
    // While the microphone is held its hint and its lock stand in this place: the notice waits, its time with it.
    const heldMic = () => {
      const now = footer.querySelector('.rec-tip') !== null
      if (now === on.current.mic) return
      bar.toggleAttribute('data-waits', now)
      holds('mic', now)
    }
    const changes = new MutationObserver(records => {
      heldMic()
      if (records.some(({ target }) => target === footer || (target instanceof Element && target.matches('.status-line, .send-strip')))) track()
    })
    changes.observe(foot, { childList: true, subtree: true })
    track()
    heldMic()
    return () => { changes.disconnect(); sizes.disconnect(); setOverBox(null); foot.style.removeProperty('--notice-room'); foot.style.removeProperty('--notice-keep') }
  }, [])
  return (
    <div ref={ref} className={`snackbar${notice.bad ? ' bad' : ' ok'}${head ? ' over-layer' : ''}`} data-row-action="" data-swipe="off" data-gone={gone || undefined} aria-hidden={gone || undefined} role={gone ? undefined : notice.bad ? 'alert' : 'status'} aria-live={notice.bad ? undefined : 'off'}
      onPointerEnter={(e) => e.pointerType === 'mouse' && holds('pointer', true)} onPointerLeave={() => holds('pointer', false)}
      onFocus={() => holds('focus', true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) holds('focus', false) }}>
      {!notice.going && !notice.plain && <Icon name={notice.bad ? 'error' : 'check'} size={notice.bad ? 16 : 18} />}
      <span>{notice.going ? <WaitLine>{saidAlone(notice.text)}</WaitLine> : saidAlone(notice.text)}</span>
      {[notice.action, notice.also].map((a) => a && <button key={a.label} className={notice.bad ? 'offline-act' : `link-button snackbar-action${a.danger ? ' soft-danger' : ''}`} onClick={() => { store.clearNotice(notice); a.run() }}>{a.label}</button>)}
      {notice.bad && (
        <button className="offline-act round" onClick={() => store.clearNotice(notice)} aria-label="Dismiss">
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  )
}

/** As wide as its words, in the middle: with others it opens or closes to both sides from the width it had, and what stands
 *  at its ends goes along. */
function useOpens(bar: RefObject<HTMLElement | null>, text: string) {
  const last = useRef({ text, box: null as DOMRect | null })
  // Read before the new words are in it, and on its way too.
  if (last.current.text !== text) last.current = { text, box: bar.current?.getBoundingClientRect() ?? null }
  const run = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = bar.current, { box } = last.current
    if (!el || !box) return
    run.current?.cancel()
    el.removeAttribute('data-opens')
    const { ms, ease } = motionAt(el, '--move', '--ease-out'), now = el.getBoundingClientRect()
    if (!ms || document.hidden || Math.abs(now.width - box.width) < 1 || now.height !== box.height) return
    el.toggleAttribute('data-opens', true)
    const mine = run.current = el.animate([{ width: `${box.width}px` }, { width: `${now.width}px` }], { duration: ms, easing: ease })
    mine.onfinish = mine.oncancel = () => { if (run.current === mine) el.removeAttribute('data-opens') }
  }, [bar, text])
}

/** What was done to a row here, with Undo: the last child of the panel or page, under its list. `offer`: useOffer's. */
export function PanelNotice({ text, bad, undo, busy, offer }: { text: string; bad?: boolean; undo?: () => void; busy?: boolean; offer: object }) {
  const bar = useRef<HTMLDivElement>(null)
  useOpens(bar, text)
  if (bad) return <ErrorPill>{text}</ErrorPill>
  return (
    <div ref={bar} className="snackbar cm-toast ok" {...focusHome} {...offer} data-row-action="" role="status">
      <Icon name="check" size={18} />
      <span>{saidAlone(text)}</span>
      {undo && <button className="link-button snackbar-action" disabled={busy} onClick={undo}>Undo</button>}
    </div>
  )
}
