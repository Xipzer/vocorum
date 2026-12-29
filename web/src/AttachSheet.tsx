// The + sheet on a phone, as Discord's on iPhone: it opens under the message box, in the
// keyboard's place, and the chat stays in view above it. A grid of the phone's recent photos
// with the camera first, and a bar of actions floating over it. A tap on a photo ticks it and
// adds it to the message; another tap takes it out again.
//
// The grid needs the photo library, which only the iPhone app can read (photos.ts). Camera is the
// grid's first tile and never in the bar, as on Discord (his ruling); with no library to show
// (no access yet, or turned down) the camera tile stands beside the note. Without the
// library at all (a browser) the sheet is the bar alone, and Photos (the system's picker, which
// offers the camera too) is the way to a new picture. Camera and Photos are the system's own,
// through file inputs: what they give is a file, attached as any other.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fingerSpeed } from './finger-speed.ts'
import { followTouch, goes, grasp, letGoOf, longPress, swallowRelease } from './gesture.ts'
import { Icon, Tick, type IconName } from './icons.tsx'
import { THUMB, type Photo, type PhotoAccess, type PhotoLibrary } from './photos.ts'
import { KEYBOARD_EVENT, keyboardHeight, keyboardOverlay, keyboardPull, keyboardPulled, keyboardStandIn, keyboardUp, liftFor } from './keyboard.ts'
import { haptic } from './haptics.ts'
import { passDown } from './pass-down.ts'
import { handling, listen, mark } from './perf.ts'
import { asSeen, settleAtOnce } from './motion.ts'

export type AttachAction = { key: string; label: string; icon: IconName; run: () => void }
import { Fetching } from './LoadingRows.tsx'
import { dateTime } from './text.ts'
import { media } from './breakpoints.ts'
import { fits } from './window-fits.ts'

const PAGE = 60
const length = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.floor(secs) % 60).padStart(2, '0')}`
// The library's first page as last listed, and the access it was listed with, kept while the page
// lives: the grid opens with it, as Discord's does, and is listed again behind it. Listed afresh on
// each opening, it opened on the camera alone for 300 to 430 ms every time (item 69).
let kept: { library: PhotoLibrary; access: PhotoAccess; photos: Photo[] } | null = null
let warmed: PhotoLibrary | null = null
/** Reads that page, and the pictures of the rows it opens on, before the sheet is asked for (the
 *  message box takes the focus, a finger comes down on +): its first opening since the app started
 *  showed the camera alone, the photos popping in after it had risen (film 1, X031). Never asks for
 *  access: only where the person has given it. Tried once: from then on the sheet knows better. */
export async function warmPhotos(library: PhotoLibrary | null) {
  if (!library || warmed === library || kept?.library === library) return
  warmed = library
  try {
    const access = await library.status()
    if (access !== 'granted' && access !== 'limited') return
    const photos = await library.recent({ limit: PAGE })
    if (kept?.library === library) return
    kept = { library, access, photos }
    for (const p of photos.slice(0, 15)) new Image().src = library.thumb(p.id, THUMB)
  } catch { /* the sheet lists them itself */ }
}
const same = (a: Photo[], b: Photo[]) => a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.created === b[i]!.created)
// In his chosen time format (Settings), as every other time.
const taken = (p: Photo) => (p.created ? dateTime(p.created) : '')

/** A picked photo's disc: a tick alone, and with others its place in the order they are sent.
 *  Unpicked (null), it goes with what it last showed. */
function PickMark({ order }: { order: number | null }) {
  const [shown, setShown] = useState(0)
  if (order !== null && order !== shown) setShown(order)
  return <span className="attach-tick" aria-hidden="true">{shown ? <span className="num">{shown}</span> : <Tick />}</span>
}

export function AttachSheet({
  id,
  library,
  height: requested,
  phase,
  keyboard,
  actions,
  sendSlot,
  picked,
  onToggle,
  onPreview,
  onPicked,
  onFiles,
  onClose,
  content,
}: {
  id: string
  library: PhotoLibrary | null
  /** With the grid: as tall as the keyboard it replaces. */
  height: number
  /** Coming in the keyboard's place or lifting the box; going with the box or under the keyboard (Composer). */
  phase: 'swap' | 'lift' | 'leaving' | 'yielding'
  /** How tall the keyboard is, or was: a shorter sheet hands the box over at its height. */
  keyboard: number
  /** After Photos. */
  actions: AttachAction[]
  /** The composer moves its own Send here while the grid covers it. */
  sendSlot?: ReactNode
  /** The library's photos that are in the message. */
  picked: ReadonlySet<string>
  onToggle: (photo: Photo) => void
  /** A hold opens the same preview as the thumbnail in the draft. */
  onPreview: (photo: Photo, from: DOMRect) => void
  /** Hand off the selection at launch, before the box or drawer can change. */
  onPicked: (selection: Promise<Photo[]>) => void
  onFiles: (files: FileList) => void
  onClose: () => void
  /** In place of the photos and the bar: the emoji picker opened from the box (Composer). It is a
   *  drawer of two heights as the photo grid is, and scrolls in its own list. */
  content?: ReactNode
}) {
  // A drawer that can be drawn up to full height: the photo grid's, or the content's.
  const emoji = Boolean(content)
  const tall = Boolean(library) || emoji
  // A photo held: it pops up over everything, from its tile, as Discord's grid does; a tap puts it back.
  // The wait is the app's one long press (gesture.ts): a second finger or a move ends it, as everywhere.
  const hold = useRef<{ off: () => void; x: number; y: number; fired: boolean } | null>(null)
  const holdPhoto = (p: Photo) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse') return
      const tile = e.currentTarget
      hold.current?.off()
      const mine = { x: e.clientX, y: e.clientY, fired: false, off: () => {} }
      hold.current = mine
      mine.off = longPress(() => {
        mine.fired = true
        // The release can click a preview action now under the finger.
        swallowRelease()
        onPreview(p, tile.getBoundingClientRect())
      }, { ms: 450, when: () => hold.current === mine && !drag.current?.on, lost: () => { if (hold.current === mine) hold.current = null } })
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = hold.current
      if (h && !h.fired && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) { h.off(); hold.current = null }
    },
    onPointerUp: () => { if (hold.current && !hold.current.fired) { hold.current.off(); hold.current = null } },
    onPointerCancel: () => { hold.current?.off(); hold.current = null },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // The tap that ends a hold is the hold's, not a tick.
    onClick: () => {
      if (hold.current?.fired) return void (hold.current = null)
      onToggle(p)
    },
  })
  const camera = useRef<HTMLInputElement>(null)
  const system = useRef<HTMLInputElement>(null)
  const ours = kept?.library === library ? kept : null
  const [access, setAccess] = useState<PhotoAccess | null>(ours?.access ?? null)
  const granted = useRef<PhotoAccess | null>(ours?.access ?? null)
  const [photos, setPhotos] = useState<Photo[]>(ours?.photos ?? [])
  const [more, setMore] = useState((ours?.photos.length ?? 0) >= PAGE)
  // The latest listing wins: an older page that arrives after a fresh start is dropped.
  const listing = useRef(0)
  const permission = useRef(0)
  const loading = useRef(false)
  const [pending, setPending] = useState(false)

  const list = async () => {
    if (!library) return
    const mine = ++listing.current
    loading.current = true
    setPending(true)
    try {
      const first = await library.recent({ limit: PAGE })
      if (mine !== listing.current) return
      // The same page as shown is left as it is: nothing is drawn again. Otherwise the tiles shown
      // are kept (by their photo) and the new ones join them.
      // Only a whole first page can have older pages behind it. A shorter one can
      // mean photos were removed or the person narrowed library access.
      setPhotos((shown) => (same(first.length === PAGE ? shown.slice(0, PAGE) : shown, first) ? shown : first))
      setMore(first.length >= PAGE)
      if (granted.current) kept = { library, access: granted.current, photos: first }
    } catch {
      if (mine === listing.current) setMore(false)
    } finally {
      if (mine === listing.current) { loading.current = false; setPending(false) }
    }
  }
  const older = async () => {
    const last = photos.at(-1)
    if (!library || loading.current || !more || !last) return
    const mine = listing.current
    loading.current = true
    try {
      const next = await library.recent({ limit: PAGE, before: last.created })
      if (mine !== listing.current) return
      setPhotos((shown) => [...shown, ...next.filter((p) => !shown.some((s) => s.id === p.id))])
      setMore(next.length >= PAGE)
    } catch {
      if (mine === listing.current) setMore(false)
    } finally {
      if (mine === listing.current) loading.current = false
    }
  }
  const allowed = (a: PhotoAccess) => {
    setAccess(a)
    if (a !== granted.current) {
      // A listing in flight must not repopulate the warm cache after access changed.
      ++listing.current
      loading.current = false
      setPending(false)
      setMore(false)
      setPhotos([])
      if (library) kept = { library, access: a, photos: [] }
    }
    granted.current = a
    if (a === 'granted' || a === 'limited') void list()
  }
  // An older status check (or the permission prompt itself) can return after
  // the foreground check. It must neither reopen access nor repopulate kept.
  const look = async (ask: boolean) => {
    if (!library) return
    const mine = ++permission.current
    let a = await library.status().catch((): PhotoAccess => 'denied')
    if (mine !== permission.current) return
    if (ask && a === 'undetermined') a = await library.request().catch((): PhotoAccess => 'denied')
    if (mine === permission.current) allowed(a)
  }
  const manage = async () => {
    if (!library) return
    const mine = permission.current
    await library.manage().catch(() => {})
    if (mine === permission.current) void look(false)
  }
  // Listed as the sheet opens and again when the app comes back to the front: the library says
  // nothing when it changes. The system's prompt is shown on first use, where the photos are
  // about to appear, as the system expects.
  useEffect(() => {
    if (!library) return
    void look(true)
    const front = () => { if (document.visibilityState === 'visible') void look(false) }
    document.addEventListener('visibilitychange', front)
    window.addEventListener('vocorum:resumed', front)
    return () => {
      ++permission.current
      ++listing.current
      loading.current = false
      document.removeEventListener('visibilitychange', front)
      window.removeEventListener('vocorum:resumed', front)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library])

  const noAccess = access === 'denied' || access === 'undetermined'
  const waiting = pending && !photos.length
  // A drawer with two heights, as Discord's: half (in the keyboard's place, where it opens) and,
  // with the photo grid, full (from under the header to the bottom of the screen, over the chat
  // and the box). It follows the finger 1:1 from anywhere on it; let go, it settles at the nearest
  // height, or, flicked, at the next one in that direction, and pulled down past half it goes.
  // In the grid a finger scrolls the photos when the drawer is full or the photos are scrolled;
  // otherwise it moves the drawer: up from half to full, and down from the photos' top. A tap is
  // always the photo's or the button's. The keyboard does not come back.
  const panel = useRef<HTMLDivElement>(null)
  // `p`: where the drawer's top is, above its half height (negative: on its way down to close).
  const drag = useRef<{
    y: number; x: number; p: number; on: boolean; last: { y: number; t: number }; speed: ReturnType<typeof fingerSpeed>
    grid: HTMLElement | null; scroll: number; native: boolean; caught?: boolean; fromFull: boolean
    width: number; height: number; free?: () => void
  } | null>(null)
  // Lifting, it starts below the screen with no room and rises from there; going, it goes back
  // there. Both are a transition of its room, so a turn taken halfway carries on from where it is.
  const [placed, setPlaced] = useState(phase !== 'lift')
  // It went down for a keyboard that did not come: only its room is still to be given back.
  const sank = useRef(false)
  if (phase !== 'leaving') sank.current = phase === 'yielding'
  useLayoutEffect(() => mark('drawer-open', { shown: true }), [])
  useLayoutEffect(() => { if (phase !== 'leaving' && phase !== 'yielding') return () => mark('drawer-close', { shown: true }) }, [phase])
  useLayoutEffect(() => {
    if (placed) return
    panel.current?.getBoundingClientRect()
    setPlaced(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Where the keyboard lies over the page (the iPhone app's overlay) the sheet never takes room:
  // it hangs under the box, and the box is lifted over it as it is over the keyboard (keyboard.ts).
  const over = keyboardOverlay()
  // On its way out (to the keyboard, or down), or here.
  const open = phase !== 'leaving' && phase !== 'yielding'
  const [pos, setPos] = useState(0)
  const at = useRef(0)
  // While a finger moves it, where it is is the finger's, not the last render's.
  if (!drag.current?.on) at.current = pos
  // How far above half the full height is: the drawer's top on the header's bottom edge. With the
  // photo grid the drawer is always its full height, laid out once, and stands lower by a
  // transform: at half by this much, its foot below the screen. So a finger moving it, and its
  // settling, lay nothing out: the grid is slid, not sized again at each move. Worked out from
  // the chat's own edges, which a move under way does not change.
  const [limit, setLimit] = useState(0)
  const [room, setRoom] = useState(window.innerHeight)
  // A short landscape photo drawer leaves room for a row of selected files. Search
  // and the access action need that space themselves, clear of the floating bar.
  const preferred = Math.max(requested, emoji || noAccess ? 198 : 0)
  const height = Math.min(room, preferred)
  const top = useRef(0)
  const fullAt = () => top.current
  const measure = () => {
    const el = panel.current
    const chat = el?.closest('.chat')
    if (!el || !chat || !tall) return (top.current = 0)
    const header = chat.querySelector('.chat-header')?.getBoundingClientRect().bottom ?? 0
    const available = chat.getBoundingClientRect().bottom - header
    // The card the drawer stands after in a wider window, or a phone's box in the bar it stands in itself. Asked of where it
    // stands, not of the window: as that turns wide the drawer is still in the bar, and would be measured with itself.
    const card = chat.querySelector('.footer')
    const box = (card?.contains(el) ? card.querySelector('.composer-box') : card)?.getBoundingClientRect().height ?? 58
    // Leave the gap below the box and the chat's minimum 32px above it.
    const space = Math.max(116, Math.floor(available - box - 42))
    setRoom(space)
    const next = Math.max(0, Math.round(available - Math.min(space, preferred)))
    // Where it rests at half is put there at once, not slid: drawn first before this was known (no
    // room above its half), it would otherwise stand at its full height and slide down to half as
    // it opened, overshooting. Only a move between its heights is slid.
    // A contact belongs to the viewport it started in. A keyboard notification can
    // leave both dimensions alone, while a width-only turn can keep the same limit.
    const d = drag.current
    const interrupted = d && (d.width !== window.innerWidth || d.height !== window.innerHeight)
    if (interrupted) {
      d.free?.()
      drag.current = null
      if (low.current) keyboardPull(null)
      low.current = false
      hold.current?.off()
      hold.current = null
      el.removeAttribute('data-dragging')
    }
    if (interrupted || next !== top.current || el.style.getPropertyValue('--attach-limit') !== `${next}px`) {
      // Preserve the detent, not a pixel distance from the old orientation.
      const wasFull = interrupted ? d.fromFull : top.current > 0 && at.current >= top.current - 2
      const p = wasFull ? next : interrupted ? 0 : Math.min(at.current, next)
      if (interrupted || p !== at.current) {
        at.current = p
        setPos(p)
      }
      settleAtOnce(el, () => {
        el.style.setProperty('--attach-limit', `${next}px`)
        passDown(el, '--attach-down', `${next - p}px`)
      })
    }
    top.current = next
    setLimit(next)
    return next
  }
  useLayoutEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tall, height, preferred])
  // It stands in for as long as it is open, and again each time it opens: + tapped again while it
  // was on its way out to the keyboard opens this same drawer, and the keyboard that came up for
  // the tap before took the stand-in with it (keyboard.ts). Stood in for only once, as it was
  // first drawn, the box then went down with that keyboard to the foot of the screen, the open
  // drawer under it off the screen, and the next tap aimed at + landed on the chat
  // (item 110).
  useLayoutEffect(() => {
    if (!over || !open || !panel.current) return
    // Its half height: what the box stands over, whatever height the drawer is drawn up to. Less
    // the room above its half as just measured (above), not the render's `limit`: on the first
    // render that is still 0, and the box was lifted to the full height, put down and lifted again.
    const drawer = panel.current
    keyboardStandIn(drawer.offsetHeight - (tall ? top.current : 0), drawer)
    return () => keyboardStandIn(0, drawer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over, tall, height, open])
  // On its way out it takes no input, and still holds a finger that comes down on it: a tap meant
  // for it does not land on the chat behind it.
  useLayoutEffect(() => {
    if (open || !panel.current) return
    letGoOf(panel.current)
    return goes(panel.current)
  }, [open])
  // How far down from its full height the drawer stands (`limit` at half, more on its way out),
  // written on the drawer itself: the bar and the shade at its foot take it from there and stay
  // at the foot of what shows.
  const down = (p: number) => `${limit - p}px`
  // Drawn down past its half height, the box over it comes along and carries it (keyboard.ts), where it hangs under
  // the box: moved by itself it left the box behind, and a gap that closed only after the finger was gone.
  const low = useRef(false)
  const write = (p: number) => panel.current && passDown(panel.current, '--attach-down', `${top.current - (over ? Math.max(0, p) : p)}px`)
  const show = (p: number) => {
    if (over && (p < 0 || low.current)) {
      low.current = true
      keyboardPull(Math.max(0, -p))
    }
    write(p)
  }
  /** Let go of, to stand at `p`: the box goes back up from where the finger had it. */
  const stands = (p: number) => {
    write(p)
    if (low.current) keyboardPull(null)
    low.current = false
  }
  const full = pos > 0 && pos >= limit - 2
  // An app keyboard covers the page. The footer already rises by the larger of
  // the drawer and keyboard, so only compensate the excess at the top. Leave
  // the search results and category row above the real keyboard at the foot.
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !emoji) return
    const fit = () => {
      if (!over || !keyboardUp()) el.style.removeProperty('--attach-cover')
      else if (el.contains(document.activeElement)) el.style.setProperty('--attach-cover', `${keyboardHeight()}px`)
    }
    const search = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLInputElement)) return
      setPos(fullAt())
      fit()
    }
    fit()
    window.addEventListener(KEYBOARD_EVENT, fit)
    el.addEventListener('focusin', search)
    return () => {
      window.removeEventListener(KEYBOARD_EVENT, fit)
      el.removeEventListener('focusin', search)
      el.style.removeProperty('--attach-cover')
    }
  }, [over, emoji])
  // A touch tablet (an iPad), as Discord's there: the drawer runs the whole width of the window, over the
  // channel list too, down to the screen's foot, whatever room is left under it. Measured in the
  // drawer's own terms (without the transform a drag or a slide puts on it).
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || fits(media('(--phone)'))) return
    const fit = () => {
      // Out to the window's edges from the box's room in the footer, whatever its insets there.
      const room = el.parentElement
      if (room) {
        const b = room.getBoundingClientRect(), s = getComputedStyle(room)
        el.style.setProperty('--attach-in-left', `${Math.round(b.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft))}px`)
        el.style.setProperty('--attach-in-right', `${Math.round(window.innerWidth - b.right + parseFloat(s.borderRightWidth) + parseFloat(s.paddingRight))}px`)
      }
      el.style.removeProperty('--attach-foot')
      const r = el.getBoundingClientRect(), moved = new DOMMatrix(getComputedStyle(el).transform).m42
      // During a keyboard trade the foot can still be lifted by the old keyboard,
      // or just starting to rise. Measure against the drawer's resting lift.
      const foot = el.closest('.chat-foot')
      const lift = over && foot ? -(parseFloat(getComputedStyle(foot).translate.split(' ')[1] ?? '') || 0) : 0
      const rest = over && foot ? liftFor(foot, el.offsetHeight - top.current) : 0
      el.style.setProperty('--attach-foot', `${Math.max(0, Math.round(window.innerHeight - (r.bottom - moved + lift - rest)))}px`)
    }
    fit()
    // Again as it comes to rest: where its room grows with it, the foot is only then where it stays.
    const rested = (e: TransitionEvent) => { if (e.target === el) fit() }
    el.addEventListener('transitionend', rested)
    window.addEventListener('resize', fit)
    return () => { el.removeEventListener('transitionend', rested); window.removeEventListener('resize', fit) }
  }, [over, placed])
  // --attach-down is passed down to the parts that take it (pass-down.ts), not left to the style
  // prop alone: in WebKit the dock kept the half height's value once the drawer was drawn up.
  const downAt = tall ? down(phase === 'leaving' ? 0 : pos) : null
  useLayoutEffect(() => { if (panel.current) passDown(panel.current, '--attach-down', downAt) }, [downAt])
  const place = (tall
    ? { '--attach-kb': `${keyboard}px`, '--attach-h': `${height}px`, '--attach-limit': `${limit}px`, '--attach-down': downAt }
    : { '--attach-kb': `${keyboard}px`, ...(pos < 0 && { transform: `translateY(${-pos}px)` }) }) as unknown as React.CSSProperties
  // Speed is read from the events' own times (when the finger moved), never from when they are
  // handled, so a busy page reads a flick as a flick; and where the drawer is, from the last move
  // itself, not from the last frame drawn.
  const begin = (y: number, x: number, t: number, grid: HTMLElement | null = null) => {
    measure()
    const scroll = Math.max(0, grid?.scrollTop ?? 0)
    const speed = fingerSpeed()
    speed.start(y, t)
    drag.current = { y, x, p: at.current, on: false, last: { y, t }, speed, grid, scroll, native: false,
      fromFull: at.current > 0, width: window.innerWidth, height: window.innerHeight }
  }
  // A settling drawer's displayed transform can still be far from the destination in React.
  const displayed = () => (tall && panel.current
    ? fullAt() - asSeen(panel.current, (style) => new DOMMatrix(style.transform).m42)
    : at.current) - (over ? keyboardPulled() : 0)
  const take = (p: number) => {
    const d = drag.current!
    d.on = true
    at.current = d.p = p
    panel.current?.setAttribute('data-dragging', '')
    show(p)
  }
  const follow = (y: number, t: number) => {
    const d = drag.current!
    const step = d.last.y - y, top = fullAt()
    d.speed.add(y, t)
    d.last = { y, t }
    let next = at.current + step
    // One continuous stroke. Only a stroke on a grid can spend the travel left over at full
    // height on scrolling; spend it back before lowering the drawer on the way down.
    if (d.grid && (next > top || (at.current === top && d.scroll > 0))) {
      const excess = next - top + d.scroll
      d.scroll = Math.max(0, Math.min(d.grid.scrollHeight - d.grid.clientHeight, excess))
      d.grid.scrollTop = d.scroll
      next = top + Math.min(0, excess)
    }
    at.current = Math.min(top, next)
    // Straight to the drawer, not through a render: one property, each move.
    show(at.current)
  }
  // To rest at `end`, from where it rested before.
  const rest = (end: number, from: number) => {
    if (end === 0) panel.current?.querySelector<HTMLInputElement>('.emoji-drawer input:focus')?.blur()
    // A light tap as it settles at its other height (a detent), as iOS's sheets.
    if (Math.abs(end - from) > 2) haptic('light')
    at.current = end
    setPos(end)
  }
  const letGo = (e: { type?: string; timeStamp: number }) => {
    const d = drag.current
    drag.current = null
    if (!d?.on) {
      // A tap or horizontal swipe lets the drawer continue to its original height.
      if (d?.caught) {
        panel.current?.removeAttribute('data-dragging')
        stands(at.current)
      }
      return
    }
    panel.current?.removeAttribute('data-dragging')
    // Only a lift commits the stroke. An interruption restores the original height,
    // even if the finger caught the drawer partway through a return.
    if (e.type !== 'touchend' && e.type !== 'pointerup') {
      at.current = d.fromFull ? fullAt() : 0
      stands(at.current)
      return
    }
    // Caught below half on its way up there and drawn up: the way to half was its own, only the finger's is counted.
    const top = fullAt(), now = d.p < -2 && at.current > d.p ? at.current - d.p : at.current
    const fresh = d.speed.at(e.timeStamp)
    const heights = tall ? [0, top] : [0]
    let to: number | 'close'
    if (d.scroll > 0 && now === top) to = top
    else if (fresh > 0.5) to = now > 2 || (d.p > 2 && now >= -2) ? 0 : 'close'
    else if (fresh < -0.5) to = heights.find((h) => h > now + 2) ?? heights.at(-1)!
    else to = now < -70 ? 'close' : heights.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))
    // Written here too: a render does not write a place it believes the drawer already has.
    const end = to === 'close' ? 0 : to
    rest(end, to === 'close' ? end : d.p)
    // Closing measures the footer to start its descent. Do that before resetting the drawer's
    // transform, or that measurement paints the old half height between the pull and the exit.
    if (to === 'close') {
      low.current = false
      onClose()
    }
    stands(end)
  }
  useEffect(() => {
    const el = panel.current
    if (!el) return
    // followTouch listens on the starting node, even when that node leaves the page.
    let free: (() => void) | null = null
    const start = (e: TouchEvent) => {
      const f = e.touches[0]
      if (e.touches.length !== 1 || !f) return
      // A slide from Send chooses delivery; the drawer must not also move.
      if (e.target instanceof Element && e.target.closest('.attach-quick')) return
      begin(f.clientY, f.clientX, e.timeStamp, (e.target as Element).closest?.<HTMLElement>('.attach-photos, .emoji-scroll'))
      // Catch the detent transition at contact, before the finger chooses an axis.
      // The keyboard exchange runs its own animations and keeps its own clock.
      if (!el.matches('.leaving, .yielding') && ((tall && el.getAnimations().some(a => 'transitionProperty' in a && a.transitionProperty === 'transform')) || (over && keyboardPulled() > 1))) {
        const d = drag.current!
        d.p = displayed()
        d.caught = true
        grasp(d.p - at.current)
        el.setAttribute('data-dragging', '')
        show(d.p)
      }
      free = followTouch(e, { move, end: letGo, goes: () => Boolean(drag.current?.on || drag.current?.caught), card: el })
      drag.current!.free = free
    }
    const move = (e: TouchEvent) => {
      const d = drag.current, f = e.touches[0]
      if (!d || !f) return
      const dy = f.clientY - d.y, dx = f.clientX - d.x
      if (!d.on) {
        if (!d.native && Math.abs(dy) <= 6 && Math.abs(dx) <= 6) return
        if (!d.native && Math.abs(dx) >= Math.abs(dy)) return letGo(e)
        if (d.caught) take(d.p)
      }
      if (!d.on) {
        const p = d.native ? d.p : displayed(), isFull = p > 0 && p >= fullAt() - 2
        if (d.grid) {
          const step = f.clientY - d.last.y
          // Keep ordinary scrolling and inertia native. Stay with this touch: the move that
          // reaches the first row can also have a remainder for the drawer. Count from the
          // starting offset: the compositor can already have applied this move to scrollTop.
          if (step <= 0 ? isFull || d.native : step < d.scroll) {
            d.scroll = Math.min(d.grid.scrollHeight - d.grid.clientHeight, d.scroll - step)
            d.native = true
            d.last = { y: f.clientY, t: e.timeStamp }
            return
          }
          if (step > 0 && d.scroll) {
            d.grid.scrollTop = 0
            d.last.y += d.scroll
            d.scroll = 0
          }
        } else if (dy < 0 && (!tall || isFull)) return void (drag.current = null)
        take(d.native ? displayed() : p)
      }
      if (e.cancelable) e.preventDefault()
      follow(f.clientY, e.timeStamp)
    }
    const offStart = listen(el, 'touchstart', start, { passive: true })
    return () => {
      offStart()
      // Taken away in the middle of a drag: it settles from where it is.
      free?.()
      if (drag.current) letGo({ timeStamp: performance.now() })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tall])
  // A tap on the handle (a finger's, a screen reader's, a key's) takes it to its other height, as
  // iOS's own. The click a mouse makes at the end of a drag of it does not.
  const other = () => {
    const to = full ? 0 : fullAt()
    rest(to, at.current)
    show(to)
  }
  // A mouse (a tablet's pointer) drags the handle itself.
  const pulled = useRef(false)
  const grab = {
    onPointerDown: (e: React.PointerEvent) => {
      pulled.current = false
      if (e.pointerType !== 'mouse') return
      begin(e.clientY, e.clientX, e.timeStamp)
      take(displayed())
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse' || !drag.current?.on) return
      if (Math.abs(e.clientY - drag.current.y) > 6) pulled.current = true
      follow(e.clientY, e.timeStamp)
    },
    onPointerUp: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') letGo(e) },
  }

  const takeFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) onFiles(e.target.files)
    e.target.value = ''
  }
  const bar: AttachAction[] = [
    // In the app, iOS's own picker, which hands back the chosen photos without reading them (a file
    // input copies every one into the page first, which hangs on a large pick); else the file input.
    { key: 'photos', label: 'Photos', icon: 'image', run: () => (library?.pick ? onPicked(library.pick()) : system.current?.click()) },
    ...actions,
  ]

  return (
    <div ref={panel} id={id} data-swipe="off" className={`attach-sheet ${phase}${phase === 'leaving' && sank.current ? ' sunk' : ''}${over ? ' over' : ''}${over || !placed || phase === 'leaving' ? ' below' : ''}${tall ? ' grid' : ''}${content ? ' content' : ''}`} data-height={full ? 'full' : 'half'} role="region" aria-label={content ? 'Emoji' : 'Add to message'} style={place}>
      {tall
        ? <button type="button" className="attach-grab" aria-label={full ? 'Collapse' : 'Expand'} {...grab} onClick={() => { if (!pulled.current) other() }} />
        : <div className="attach-grab" {...grab} />}
      {content ?? <>
      <input ref={camera} type="file" accept="image/*,video/*" capture hidden onChange={takeFiles} />
      <input ref={system} type="file" accept="image/*,video/*" multiple hidden onChange={takeFiles} />
      {library && (
        <div
          className="attach-photos"
          onScroll={handling('scroll', (e) => {
            const el = e.currentTarget
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) void older()
          })}
        >
            <ul className="attach-grid" aria-label="Recent photos" aria-busy={waiting || undefined}>
              <li>
                <button className="attach-tile camera" aria-label="Camera" onClick={() => camera.current?.click()}>
                  <Icon name="camera" size={32} full />
                </button>
              </li>
              {noAccess && (
                <li className="attach-quiet">
                  <p>{access === 'denied' ? 'Vocorum cannot see your photos.' : 'Your recent photos show here.'}</p>
                  {access === 'denied' ? (
                    <button className="button" onClick={() => void library.settings().catch(() => {})}>Settings</button>
                  ) : (
                    <button className="button success" onClick={() => void look(true)}>Allow access</button>
                  )}
                </li>
              )}
              {access === 'limited' && (
                <li>
                  <button className="attach-tile more" onClick={() => void manage()}>
                    <Icon name="plus" size={24} />
                    <span>Select more photos</span>
                  </button>
                </li>
              )}
              {waiting && !noAccess && Array.from({ length: 15 }, (_, i) => <li key={`loading-${i}`} className="attach-tile" aria-hidden="true" />)}
              {!noAccess && photos.map((p) => {
                const on = picked.has(p.id), order = on && picked.size > 1 ? [...picked].indexOf(p.id) + 1 : 0
                return (
                  <li key={p.id}>
                    <button className={`attach-tile${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${p.kind === 'video' ? 'Video' : 'Photo'}${taken(p) ? `, ${taken(p)}` : ''}`} aria-description={order ? `${order} of ${picked.size}` : undefined} {...holdPhoto(p)}>
                      <img src={library.thumb(p.id, THUMB)} alt="" loading="lazy" decoding="async" draggable={false} />
                      {p.kind === 'video' && <span className="attach-length">{p.durationSecs ? length(p.durationSecs) : 'Video'}</span>}
                      <PickMark order={on ? order : null} />
                    </button>
                  </li>
                )
              })}
              {!noAccess && more && photos.length > 0 && <li key={`more-${photos.length}`} className="fetching-room"><Fetching /></li>}
            </ul>
        </div>
      )}
      {library && full && sendSlot}
      <div className="attach-bar" role="toolbar" aria-label="Add to message">
        {bar.map((a) => (
          <button key={a.key} onClick={a.run}>
            <Icon name={a.icon} size={24} full />
            <span>{a.label}</span>
          </button>
        ))}
      </div>
      </>}
    </div>
  )
}
