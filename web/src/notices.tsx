// What the app says for a moment: a thing done, or one that failed, the one owner of both. store.notice
// and store.fail say it; it is drawn once, here, wherever he is: over the message box of the chat on
// screen, else at the head of the window, over whatever page, list or sheet he is on. A short result of a
// press (Copied) is the pill at the head. A failure looks like one, is announced as one, and has a Dismiss.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons.tsx'
import { useLayerOpen } from './layers.ts'
import { store, useStore, type Notice } from './store.ts'
import { PHONE, useMediaQuery } from './viewport.ts'

const DONE_MS = 3000
// Long enough to read why, or to press what it offers.
const FAILED_MS = 8000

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
  return <div ref={ref} className="notice-slot">{notice && !notice.pill && mine && <Snackbar notice={notice} />}</div>
}

// The foot to stand in: its own chat's, else the one he is in, else the first. Not one a phone has slid
// away or a page or dialog covers.
function footFor(chat: string | undefined, covered: boolean) {
  if (covered) return null
  const seen = [...slots.keys()].filter((el) => !el.closest('[aria-hidden=true], [inert]') && el.parentElement!.getClientRects().length)
  return seen.find((el) => slots.get(el) === chat) ?? seen.find((el) => el.closest('.chat')?.contains(document.activeElement)) ?? seen[0] ?? null
}

/** One in the app's shell: how long a notice stays, and drawing it where no chat does. */
export function Notices() {
  const notice = useStore((d) => d.notice)
  const phone = useMediaQuery(PHONE)
  const layer = useLayerOpen()
  const now = useSyncExternalStore(watch, () => feet)
  // Null until looked for, so a notice is never drawn in two places.
  const [place, setPlace] = useState<{ notice: unknown; foot: HTMLElement | null } | null>(null)
  useLayoutEffect(() => {
    const next = notice && !notice.pill ? footFor(notice.chat, layer && phone) : null
    if (next !== foot) { foot = next; changed() }
    if (place?.notice !== notice || place.foot !== next) setPlace({ notice, foot: next })
  }, [notice, phone, layer, now])
  useEffect(() => store.ownNotices(), [])
  useEffect(() => {
    if (!notice || held) return
    const timer = window.setTimeout(() => store.clearNotice(notice), !notice.pill && (notice.bad || notice.action) ? FAILED_MS : DONE_MS)
    return () => window.clearTimeout(timer)
  }, [notice, held])
  if (!notice || place?.notice !== notice || place.foot) return null
  return createPortal(notice.pill ? (
    <div role={notice.bad ? 'alert' : 'status'} className="copy-notice" data-swipe="off">
      <Icon name={notice.bad ? 'error' : 'check'} size={16} />{notice.text}
    </div>
  ) : <Snackbar notice={notice} head />, document.body)
}

function Snackbar({ notice, head }: { notice: Notice; head?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  // Either holds it: the pointer leaving does not let go of one with the focus in it.
  const on = useRef({ pointer: false, focus: false })
  const holds = (by: 'pointer' | 'focus', now: boolean) => { on.current[by] = now; hold(on.current.pointer || on.current.focus) }
  useEffect(() => () => hold(false), [])
  useLayoutEffect(() => {
    const bar = ref.current, footer = bar?.parentElement?.parentElement
    if (!bar || !footer?.classList.contains('footer')) return
    const foot = footer.parentElement!
    // The status line floats above the footer. It can wrap, grow a panel,
    // or sit partly over the upload row. Keep the notice out of its hit area
    // and clear of Jump to present without resizing the history.
    const place = () => {
      const edge = footer.getBoundingClientRect().top + footer.clientTop
      // A full-height popover needs to leave the same room above it.
      const room = `${bar.offsetHeight + 12}px`
      if (footer.style.getPropertyValue('--notice-room') !== room) footer.style.setProperty('--notice-room', room)
      let clearance = 0
      for (const el of targets) {
        const box = el.getBoundingClientRect()
        if (box.height) clearance = Math.max(clearance, edge - box.top)
      }
      bar.style.setProperty('--notice-clearance', `${clearance ? Math.ceil(clearance) + 4 : 0}px`)
    }
    const sizes = new ResizeObserver(place)
    let targets: Element[]
    const track = () => {
      targets = [...foot.querySelectorAll(':scope > .jump-dock.bottom > *, :scope > .footer > .status-line, :scope > .footer > .status-line .wait-lift')]
      sizes.disconnect()
      sizes.observe(footer)
      sizes.observe(bar)
      for (const el of targets) sizes.observe(el)
      place()
    }
    const changes = new MutationObserver(records => {
      if (records.some(({ target }) => target === footer || (target instanceof Element && target.matches('.jump-dock, .status-line, .send-strip')))) track()
    })
    changes.observe(foot, { childList: true, subtree: true })
    track()
    return () => { changes.disconnect(); sizes.disconnect(); footer.style.removeProperty('--notice-room') }
  }, [])
  return (
    <div ref={ref} className={`snackbar${notice.bad ? '' : ' ok'}${head ? ' over-layer' : ''}`} data-row-action="" data-swipe="off" role={notice.bad ? 'alert' : 'status'}
      onPointerEnter={(e) => e.pointerType === 'mouse' && holds('pointer', true)} onPointerLeave={() => holds('pointer', false)}
      onFocus={() => holds('focus', true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) holds('focus', false) }}>
      <Icon name={notice.bad ? 'error' : 'check'} size={18} />
      <span>{notice.text}</span>
      {notice.action && <button className="link-button snackbar-action" onClick={() => { store.clearNotice(notice); notice.action!.run() }}>{notice.action.label}</button>}
      {notice.bad && (
        <button className="icon-button" onClick={() => store.clearNotice(notice)} aria-label="Dismiss">
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  )
}
