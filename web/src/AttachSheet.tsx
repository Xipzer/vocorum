// The + sheet on a phone, as Discord's on iPhone: it opens under the message box, in the
// keyboard's place, and the chat stays in view above it. A grid of the phone's recent photos
// with the camera first, and a bar of actions floating over it. A tap on a photo ticks it and
// adds it to the message; another tap takes it out again.
//
// The grid needs the photo library, which only the iPhone app can read (photos.ts). Camera is the
// grid's first tile and never in the bar, as on Discord (his ruling); with no library to show
// (no access yet, or turned down) the camera tile stands alone above the note. Without the
// library at all (a browser) the sheet is the bar alone, and Photos (the system's picker, which
// offers the camera too) is the way to a new picture. Camera and Photos are the system's own,
// through file inputs: what they give is a file, attached as any other.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { longPress } from './gesture.ts'
import { swallowRelease } from './Sheet.tsx'
import { Icon, Tick, type IconName } from './icons.tsx'
import { THUMB, type Photo, type PhotoAccess, type PhotoLibrary } from './photos.ts'
import { keyboardOverlay, keyboardStandIn } from './keyboard.ts'
import { haptic } from './haptics.ts'
import { passDown } from './pass-down.ts'
import { handling, listen, mark } from './perf.ts'
import { settleAtOnce } from './motion.ts'

export type AttachAction = { key: string; label: string; icon: IconName; run: () => void }

const PAGE = 60
const length = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.floor(secs) % 60).padStart(2, '0')}`
// The library's first page as last listed, and the access it was listed with, kept while the page
// lives: the grid opens with it, as Discord's does, and is listed again behind it. Listed afresh on
// each opening, it opened on the camera alone for 300 to 430 ms every time (his recording, item 69).
let kept: { library: PhotoLibrary; access: PhotoAccess; photos: Photo[] } | null = null
const same = (a: Photo[], b: Photo[]) => a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.created === b[i]!.created)
const taken = (p: Photo) => (p.created ? new Date(p.created).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '')

export function AttachSheet({
  id,
  library,
  height,
  phase,
  keyboard,
  actions,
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
  /** The library's photos that are in the message. */
  picked: ReadonlySet<string>
  onToggle: (photo: Photo) => void
  /** A hold opens the same preview as the thumbnail in the draft. */
  onPreview: (photo: Photo, from: DOMRect) => void
  /** Chosen in iOS's own picker: added as photos from the library, ticked in the grid or not. */
  onPicked: (photos: Photo[]) => void
  onFiles: (files: FileList) => void
  onClose: () => void
  /** In place of the photos and the bar: the emoji picker opened from the box (Composer). It is a
   *  drawer of two heights as the photo grid is, and scrolls in its own list. */
  content?: ReactNode
}) {
  // A drawer that can be drawn up to full height: the photo grid's, or the content's.
  const tall = Boolean(library) || Boolean(content)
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
  const granted = useRef<PhotoAccess>('granted')
  const [photos, setPhotos] = useState<Photo[]>(ours?.photos ?? [])
  const [more, setMore] = useState((ours?.photos.length ?? 0) >= PAGE)
  // The latest listing wins: an older page that arrives after a fresh start is dropped.
  const listing = useRef(0)
  const loading = useRef(false)

  const list = async () => {
    if (!library) return
    const mine = ++listing.current
    loading.current = true
    try {
      const first = await library.recent({ limit: PAGE })
      if (mine !== listing.current) return
      // The same page as shown is left as it is: nothing is drawn again. Otherwise the tiles shown
      // are kept (by their photo) and the new ones join them.
      setPhotos((shown) => (same(shown.slice(0, first.length), first) ? shown : first))
      setMore(first.length >= PAGE)
      kept = { library, access: granted.current, photos: first }
    } catch {
      if (mine === listing.current) setMore(false)
    } finally {
      if (mine === listing.current) loading.current = false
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
    granted.current = a
    if (a === 'granted' || a === 'limited') void list()
    else {
      setPhotos([])
      if (library) kept = { library, access: a, photos: [] }
    }
  }
  // Listed as the sheet opens and again when the app comes back to the front: the library says
  // nothing when it changes. The system's prompt is shown on first use, where the photos are
  // about to appear, as the system expects.
  useEffect(() => {
    if (!library) return
    let live = true
    const look = async (ask: boolean) => {
      let a = await library.status().catch((): PhotoAccess => 'denied')
      if (ask && a === 'undetermined') a = await library.request().catch((): PhotoAccess => 'denied')
      if (live) allowed(a)
    }
    void look(true)
    const front = () => { if (document.visibilityState === 'visible') void look(false) }
    document.addEventListener('visibilitychange', front)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', front)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library])

  // A drawer with two heights, as Discord's: half (in the keyboard's place, where it opens) and,
  // with the photo grid, full (from under the header to the bottom of the screen, over the chat
  // and the box). It follows the finger 1:1 from anywhere on it; let go, it settles at the nearest
  // height, or, flicked, at the next one in that direction, and pulled down past half it goes.
  // In the grid a finger scrolls the photos when the drawer is full or the photos are scrolled;
  // otherwise it moves the drawer: up from half to full, and down from the photos' top. A tap is
  // always the photo's or the button's. The keyboard does not come back.
  const panel = useRef<HTMLDivElement>(null)
  // `p`: where the drawer's top is, above its half height (negative: on its way down to close).
  const drag = useRef<{ y: number; x: number; p: number; on: boolean; last: { y: number; t: number }; v: number } | null>(null)
  // Lifting, it starts below the screen with no room and rises from there; going, it goes back
  // there. Both are a transition of its room, so a turn taken halfway carries on from where it is.
  const [placed, setPlaced] = useState(phase !== 'lift')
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
  const [held, setHeld] = useState(false)
  const at = useRef(0)
  // While a finger moves it, where it is is the finger's, not the last render's.
  if (!drag.current?.on) at.current = pos
  // How far above half the full height is: the drawer's top on the header's bottom edge. With the
  // photo grid the drawer is always its full height, laid out once, and stands lower by a
  // transform: at half by this much, its foot below the screen. So a finger moving it, and its
  // settling, lay nothing out: the grid is slid, not sized again at each move. Worked out from
  // the chat's own edges, which a move under way does not change.
  const [limit, setLimit] = useState(0)
  const top = useRef(0)
  const fullAt = () => top.current
  const measure = () => {
    const el = panel.current
    const chat = el?.closest('.chat')
    if (!el || !chat || !tall) return (top.current = 0)
    const header = chat.querySelector('.chat-header')?.getBoundingClientRect().bottom ?? 0
    const next = Math.max(0, Math.round(chat.getBoundingClientRect().bottom - height - header))
    // Where it rests at half is put there at once, not slid: drawn first before this was known (no
    // room above its half), it would otherwise stand at its full height and slide down to half as
    // it opened, overshooting. Only a move between its heights is slid.
    if (next !== top.current || el.style.getPropertyValue('--attach-limit') !== `${next}px`) {
      const p = at.current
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
  }, [tall, height])
  // It stands in for as long as it is open, and again each time it opens: + tapped again while it
  // was on its way out to the keyboard opens this same drawer, and the keyboard that came up for
  // the tap before took the stand-in with it (keyboard.ts). Stood in for only once, as it was
  // first drawn, the box then went down with that keyboard to the foot of the screen, the open
  // drawer under it off the screen, and the next tap aimed at + landed on the chat (his film of
  // 12 Dec, 17:16:47, item 110).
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
  // How far down from its full height the drawer stands (`limit` at half, more on its way out),
  // written on the drawer itself: the bar and the shade at its foot take it from there and stay
  // at the foot of what shows.
  const down = (p: number) => `${limit - p}px`
  const show = (p: number) => panel.current && passDown(panel.current, '--attach-down', `${top.current - p}px`)
  const full = pos > 0 && pos >= limit - 2
  // A touch tablet (an iPad), as Discord's there: the drawer runs the whole width of the screen,
  // under the channel list too, not only the chat's column.
  const [reach, setReach] = useState(0)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || window.matchMedia('(max-width: 767px)').matches) return
    // As far again as it still stands in from the screen's left edge.
    const fit = () => {
      setReach((r) => Math.max(0, Math.round(r + el.getBoundingClientRect().left)))
      // And as far down as the screen's foot, whatever room is left under it. Measured in the
      // drawer's own terms (without the transform a drag or a slide puts on it).
      el.style.removeProperty('--attach-foot')
      const r = el.getBoundingClientRect(), moved = new DOMMatrix(getComputedStyle(el).transform).m42
      el.style.setProperty('--attach-foot', `${Math.max(0, Math.round(window.innerHeight - (r.bottom - moved)))}px`)
    }
    fit()
    // Again once it has come to rest (it rises from below the screen).
    const settle = window.setTimeout(fit, 400)
    window.addEventListener('resize', fit)
    return () => { window.clearTimeout(settle); window.removeEventListener('resize', fit) }
  }, [])
  // --attach-down is passed down to the parts that take it (pass-down.ts), not left to the style
  // prop alone: in WebKit the dock kept the half height's value once the drawer was drawn up.
  const downAt = tall ? down(pos) : null
  useLayoutEffect(() => { if (panel.current) passDown(panel.current, '--attach-down', downAt) }, [downAt])
  const place = (tall
    ? { '--attach-kb': `${keyboard}px`, '--attach-h': `${height}px`, '--attach-limit': `${limit}px`, '--attach-down': down(pos), '--attach-reach': `${reach}px` }
    : { '--attach-kb': `${keyboard}px`, '--attach-reach': `${reach}px`, ...(pos < 0 && { transform: `translateY(${-pos}px)` }) }) as unknown as React.CSSProperties
  // Speed is read from the events' own times (when the finger moved), never from when they are
  // handled, so a busy page reads a flick as a flick; and where the drawer is, from the last move
  // itself, not from the last frame drawn.
  const begin = (y: number, x: number, t: number) => {
    measure()
    drag.current = { y, x, p: at.current, on: false, last: { y, t }, v: 0 }
  }
  const follow = (y: number, t: number) => {
    const d = drag.current!
    if (t > d.last.t) d.v = (y - d.last.y) / (t - d.last.t)
    d.last = { y, t }
    at.current = Math.min(fullAt(), d.p - (y - d.y))
    // Straight to the drawer, not through a render: one property, each move.
    show(at.current)
  }
  const letGo = (e: { timeStamp: number }) => {
    const d = drag.current
    drag.current = null
    setHeld(false)
    if (!d?.on) return
    const top = fullAt(), now = at.current
    const fresh = e.timeStamp - d.last.t < 100 ? d.v : 0
    const heights = tall ? [0, top] : [0]
    let to: number | 'close'
    if (fresh > 0.5) to = now > 2 ? (heights.filter((h) => h < now - 2).at(-1) ?? 0) : 'close'
    else if (fresh < -0.5) to = heights.find((h) => h > now + 2) ?? heights.at(-1)!
    else to = now < -70 ? 'close' : heights.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))
    // Written here too: a render does not write a place it believes the drawer already has.
    const end = to === 'close' ? 0 : to
    // A light tap as it settles at its other height (a detent), as iOS's sheets.
    if (to !== 'close' && Math.abs(to - d.p) > 2) haptic('light')
    at.current = end
    show(end)
    setPos(end)
    if (to === 'close') onClose()
  }
  useEffect(() => {
    const el = panel.current
    if (!el) return
    // A drag ended other than by its finger lifting (the system took the touch, or a second finger
    // landed) settles at the nearer of its heights. Dropped where it was, it stayed there, over the box.
    const cancel = () => { if (drag.current?.on) { const end = Math.max(0, at.current) > fullAt() / 2 ? fullAt() : 0; setHeld(false); at.current = end; show(end); setPos(end) } drag.current = null }
    const start = (e: TouchEvent) => {
      const f = e.touches[0]
      if (e.touches.length !== 1 || !f) return cancel()
      begin(f.clientY, f.clientX, e.timeStamp)
    }
    const move = (e: TouchEvent) => {
      const d = drag.current, f = e.touches[0]
      if (!d || !f) return
      const dy = f.clientY - d.y, dx = f.clientX - d.x
      if (!d.on) {
        if (Math.abs(dy) <= 6 && Math.abs(dx) <= 6) return
        if (Math.abs(dx) >= Math.abs(dy)) return void (drag.current = null)
        const grid = (e.target as Element).closest?.('.attach-photos, .emoji-scroll')
        const atTop = !grid || grid.scrollTop <= 0
        const isFull = d.p > 0 && d.p >= fullAt() - 2
        // The photos' own scroll: down while scrolled, up while full.
        if (grid && ((dy > 0 && !atTop) || (dy < 0 && isFull))) return void (drag.current = null)
        // Up with nothing higher to go to (no grid): nothing to do.
        if (dy < 0 && (!tall || isFull)) return void (drag.current = null)
        d.on = true
        d.y = f.clientY
        setHeld(true)
      }
      e.preventDefault()
      follow(f.clientY, e.timeStamp)
    }
    const offStart = listen(el, 'touchstart', start, { passive: true })
    const offMove = listen(el, 'touchmove', move, { passive: false })
    const offLetGo = listen(el, 'touchend', letGo)
    el.addEventListener('touchcancel', cancel)
    return () => {
      offStart()
      offMove()
      offLetGo()
      el.removeEventListener('touchcancel', cancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tall])
  // A mouse (a tablet's pointer) drags the handle itself.
  const grab = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'mouse') return
      begin(e.clientY, e.clientX, e.timeStamp)
      drag.current!.on = true
      setHeld(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => { if (e.pointerType === 'mouse' && drag.current?.on) follow(e.clientY, e.timeStamp) },
    onPointerUp: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') letGo(e) },
  }

  const takeFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) onFiles(e.target.files)
    e.target.value = ''
  }
  const bar: AttachAction[] = [
    // In the app, iOS's own picker, which hands back the chosen photos without reading them (a file
    // input copies every one into the page first, which hangs on a large pick); else the file input.
    { key: 'photos', label: 'Photos', icon: 'image', run: () => (library?.pick ? void library.pick().then((chosen) => { if (chosen.length) onPicked(chosen) }, () => {}) : system.current?.click()) },
    ...actions,
  ]

  return (
    <div ref={panel} id={id} data-swipe="off" className={`attach-sheet ${phase}${over ? ' over' : ''}${over || !placed || phase === 'leaving' ? ' below' : ''}${tall ? ' grid' : ''}${content ? ' content' : ''}${held ? ' held' : ''}`} data-height={full ? 'full' : 'half'} role="region" aria-label={content ? 'Emoji' : 'Add to message'} aria-hidden={phase === 'leaving' || phase === 'yielding' || undefined} inert={phase === 'leaving' || phase === 'yielding' || undefined} style={place}>
      <div className="attach-grab" {...grab} />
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
          {access === 'denied' || access === 'undetermined' ? (
            <>
            <ul className="attach-grid" aria-label="Recent photos">
              <li>
                <button className="attach-tile camera" aria-label="Camera" onClick={() => camera.current?.click()}>
                  <Icon name="camera" size={32} />
                </button>
              </li>
            </ul>
            <div className="attach-quiet">
              <p>{access === 'denied' ? 'Vocorum cannot see your photos.' : 'Your recent photos show here.'}</p>
              {access === 'denied' ? (
                <button className="button" onClick={() => void library.settings().catch(() => {})}>Settings</button>
              ) : (
                <button className="button success" onClick={() => void library.request().then(allowed, () => {})}>Allow access</button>
              )}
            </div>
            </>
          ) : (
            <ul className="attach-grid" aria-label="Recent photos">
              <li>
                <button className="attach-tile camera" aria-label="Camera" onClick={() => camera.current?.click()}>
                  <Icon name="camera" size={32} />
                </button>
              </li>
              {access === 'limited' && (
                <li>
                  <button className="attach-tile more" onClick={() => void library.manage().then(list, () => {})}>
                    <Icon name="plus" size={24} />
                    <span>Select more photos</span>
                  </button>
                </li>
              )}
              {photos.map((p) => {
                const on = picked.has(p.id)
                return (
                  <li key={p.id}>
                    <button className={`attach-tile${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${p.kind === 'video' ? 'Video' : 'Photo'}${taken(p) ? `, ${taken(p)}` : ''}`} {...holdPhoto(p)}>
                      <img src={library.thumb(p.id, THUMB)} alt="" loading="lazy" decoding="async" draggable={false} />
                      {p.kind === 'video' && <span className="attach-length">{p.durationSecs ? length(p.durationSecs) : 'Video'}</span>}
                      <span className="attach-tick" aria-hidden="true"><Tick /></span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      <div className="attach-bar" role="toolbar" aria-label="Add to message">
        {bar.map((a) => (
          <button key={a.key} onClick={a.run}>
            <Icon name={a.icon} size={24} />
            <span>{a.label}</span>
          </button>
        ))}
      </div>
      </>}
    </div>
  )
}
