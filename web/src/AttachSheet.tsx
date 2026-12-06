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
import { createPortal } from 'react-dom'
import { useLayer } from './layers.ts'
import { Icon, Tick, type IconName } from './icons.tsx'
import { THUMB, type Photo, type PhotoAccess, type PhotoLibrary } from './photos.ts'
import { keyboardOverlay, keyboardStandIn } from './keyboard.ts'

export type AttachAction = { key: string; label: string; icon: IconName; run: () => void }

const PAGE = 60
const length = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.floor(secs) % 60).padStart(2, '0')}`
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
  const [peek, setPeek] = useState<{ photo: Photo; from: DOMRect } | null>(null)
  const hold = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null)
  const holdPhoto = (p: Photo) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse') return
      const tile = e.currentTarget
      window.clearTimeout(hold.current?.timer)
      hold.current = { x: e.clientX, y: e.clientY, fired: false, timer: window.setTimeout(() => {
        if (!hold.current || drag.current?.on) return
        hold.current.fired = true
        setPeek({ photo: p, from: tile.getBoundingClientRect() })
      }, 450) }
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = hold.current
      if (h && !h.fired && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) { window.clearTimeout(h.timer); hold.current = null }
    },
    onPointerUp: () => { if (hold.current && !hold.current.fired) { window.clearTimeout(hold.current.timer); hold.current = null } },
    onPointerCancel: () => { window.clearTimeout(hold.current?.timer); hold.current = null },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // The tap that ends a hold is the hold's, not a tick.
    onClick: () => {
      if (hold.current?.fired) return void (hold.current = null)
      onToggle(p)
    },
  })
  const camera = useRef<HTMLInputElement>(null)
  const system = useRef<HTMLInputElement>(null)
  const [access, setAccess] = useState<PhotoAccess | null>(null)
  const [photos, setPhotos] = useState<Photo[]>([])
  const [more, setMore] = useState(false)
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
      setPhotos(first)
      setMore(first.length >= PAGE)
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
    if (a === 'granted' || a === 'limited') void list()
    else setPhotos([])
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
  useLayoutEffect(() => {
    if (placed) return
    panel.current?.getBoundingClientRect()
    setPlaced(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Where the keyboard lies over the page (the iPhone app's overlay) the sheet never takes room:
  // it hangs under the box, and the box is lifted over it as it is over the keyboard (keyboard.ts).
  const over = keyboardOverlay()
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
    top.current = Math.max(0, Math.round(chat.getBoundingClientRect().bottom - height - header))
    setLimit(top.current)
    return top.current
  }
  useLayoutEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tall, height])
  useLayoutEffect(() => {
    if (!over || !panel.current) return
    // Its half height: what the box stands over, whatever height the drawer is drawn up to.
    keyboardStandIn(panel.current.offsetHeight - (tall ? limit : 0))
    return () => keyboardStandIn(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over, tall, height, limit])
  // How far down from its full height the drawer stands (`limit` at half, more on its way out),
  // written on the drawer itself: the bar and the shade at its foot take it from there and stay
  // at the foot of what shows.
  const down = (p: number) => `${limit - p}px`
  const show = (p: number) => panel.current?.style.setProperty('--attach-down', `${top.current - p}px`)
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
    at.current = end
    show(end)
    setPos(end)
    if (to === 'close') onClose()
  }
  useEffect(() => {
    const el = panel.current
    if (!el) return
    const start = (e: TouchEvent) => {
      const f = e.touches[0]
      if (e.touches.length !== 1 || !f) return void (drag.current = null)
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
    const cancel = () => { if (drag.current?.on) { const end = Math.max(0, at.current) > fullAt() / 2 ? fullAt() : 0; setHeld(false); at.current = end; show(end); setPos(end) } drag.current = null }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', letGo)
    el.addEventListener('touchcancel', cancel)
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', letGo)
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
          onScroll={(e) => {
            const el = e.currentTarget
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) void older()
          }}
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
      {peek && library && <Peek photo={peek.photo} from={peek.from} src={library.thumb(peek.photo.id, 512)} placeholder={library.thumb(peek.photo.id, THUMB)} on={picked.has(peek.photo.id)} onClose={() => setPeek(null)} />}
    </div>
  )
}

// The held photo, popped up: grown from its tile to the middle of the screen over a dimmed page,
// a transform and an opacity only, and back into the tile as it goes.
const PEEK_MOVE = { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }
function Peek({ photo, from, src, placeholder, on, onClose }: { photo: Photo; from: DOMRect; src: string; placeholder: string; on: boolean; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)
  const going = useRef(false)
  // Where it stands: as large as fits in 92% of the width and 70% of the height, kept to its shape.
  const ratio = photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 1
  const maxW = window.innerWidth * 0.92, maxH = window.innerHeight * 0.7
  const w = Math.min(maxW, maxH * ratio), h = w / ratio
  const box = { left: (window.innerWidth - w) / 2, top: (window.innerHeight - h) / 2, w, h }
  const fromTransform = () => `translate(${from.left + from.width / 2 - (box.left + w / 2)}px, ${from.top + from.height / 2 - (box.top + h / 2)}px) scale(${Math.max(from.width / w, from.height / h)})`
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  useLayoutEffect(() => {
    if (still()) return
    card.current?.animate([{ transform: fromTransform(), opacity: 0.6 }, { transform: 'none', opacity: 1 }], PEEK_MOVE)
    shade.current?.animate([{ opacity: 0 }, { opacity: 1 }], PEEK_MOVE)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const close = () => {
    if (going.current) return
    going.current = true
    if (still() || !card.current) return onClose()
    card.current.animate([{ transform: 'none', opacity: 1 }, { transform: fromTransform(), opacity: 0 }], { ...PEEK_MOVE, fill: 'forwards' })
    shade.current?.animate([{ opacity: 1 }, { opacity: 0 }], { ...PEEK_MOVE, fill: 'forwards' }).finished.then(onClose, onClose)
  }
  useLayer(true, close)
  // The finger that held the photo lifts over the preview: its click is not a tap to put it back.
  const pressed = useRef(false)
  return createPortal(
    <div className="attach-peek" role="dialog" aria-label={`${photo.kind === 'video' ? 'Video' : 'Photo'} preview`} onPointerDown={() => (pressed.current = true)} onClick={() => pressed.current && close()}>
      <div ref={shade} className="attach-peek-shade" />
      <div ref={card} className={`attach-peek-card${on ? ' on' : ''}`} style={{ left: box.left, top: box.top, width: w, height: h }}>
        <img src={src} alt="" draggable={false} style={{ backgroundImage: `url("${placeholder}")` }} />
        {photo.kind === 'video' && <span className="attach-length">{photo.durationSecs ? length(photo.durationSecs) : 'Video'}</span>}
      </div>
    </div>,
    document.body,
  )
}
