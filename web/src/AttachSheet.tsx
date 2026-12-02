// The + sheet on a phone, as Discord's on iPhone: it opens under the message box, in the
// keyboard's place, and the chat stays in view above it. A grid of the phone's recent photos
// with the camera first, and a bar of actions floating over it. A tap on a photo ticks it and
// adds it to the message; another tap takes it out again.
//
// The grid needs the photo library, which only the iPhone app can read (photos.ts). Without it
// the sheet is the bar alone, with Camera in it. Camera and Photos are the system's own, through
// file inputs, everywhere: what they give is a file, attached as any other.

import { useEffect, useRef, useState } from 'react'
import { Icon, Tick, type IconName } from './icons.tsx'
import { THUMB, type Photo, type PhotoAccess, type PhotoLibrary } from './photos.ts'

export type AttachAction = { key: string; label: string; icon: IconName; run: () => void }

const PAGE = 60
/** How far down the sheet a finger finds its handle: a full touch target. */
const HANDLE = 44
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
  onFiles,
  onClose,
}: {
  id: string
  library: PhotoLibrary | null
  /** With the grid: as tall as the keyboard it replaces. */
  height: number
  /** Coming in the keyboard's place or lifting the box; going with the box or under the keyboard (Composer). */
  phase: 'swap' | 'lift' | 'leaving' | 'yielding'
  /** How tall the keyboard is, or was: a shorter sheet hands the box over at its height. */
  keyboard: number
  /** After Photos (and Camera, when there is no grid). */
  actions: AttachAction[]
  /** The library's photos that are in the message. */
  picked: ReadonlySet<string>
  onToggle: (photo: Photo) => void
  onFiles: (files: FileList) => void
  onClose: () => void
}) {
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

  // Pulled down by its handle, the sheet goes; the keyboard does not come back. A finger finds the
  // handle anywhere in the sheet's top 44pt, over the first row of photos too: a tap there still
  // reaches the photo, and only a drag downwards moves the sheet (never while the grid is scrolled).
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; x: number; t: number; dy: number; on: boolean } | null>(null)
  const [offset, setOffset] = useState(0)
  const letGo = () => {
    const d = drag.current
    drag.current = null
    if (!d?.on) return
    if (d.dy > 70 || d.dy / Math.max(1, performance.now() - d.t) > 0.55) onClose()
    else setOffset(0)
  }
  useEffect(() => {
    const el = panel.current
    if (!el) return
    const start = (e: TouchEvent) => {
      const f = e.touches[0]
      drag.current = e.touches.length === 1 && f && f.clientY - el.getBoundingClientRect().top <= HANDLE ? { y: f.clientY, x: f.clientX, t: performance.now(), dy: 0, on: false } : null
    }
    const move = (e: TouchEvent) => {
      const d = drag.current, f = e.touches[0]
      if (!d || !f) return
      const dy = f.clientY - d.y, dx = f.clientX - d.x
      if (!d.on) {
        const grid = (e.target as Element).closest?.('.attach-photos')
        if (dy > 6 && dy > Math.abs(dx) && !(grid && grid.scrollTop > 0)) d.on = true
        else if (Math.abs(dy) > 6 || Math.abs(dx) > 6) return void (drag.current = null)
        else return
      }
      e.preventDefault()
      d.dy = Math.max(0, dy)
      setOffset(d.dy)
    }
    const cancel = () => { if (drag.current?.on) setOffset(0); drag.current = null }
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
  }, [])
  // A mouse (a tablet's pointer) drags the handle itself.
  const grab = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'mouse') return
      drag.current = { y: e.clientY, x: e.clientX, t: performance.now(), dy: 0, on: true }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse' || !drag.current) return
      drag.current.dy = Math.max(0, e.clientY - drag.current.y)
      setOffset(drag.current.dy)
    },
    onPointerUp: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') letGo() },
  }

  const takeFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) onFiles(e.target.files)
    e.target.value = ''
  }
  const bar: AttachAction[] = [
    ...(library ? [] : [{ key: 'camera', label: 'Camera', icon: 'camera' as const, run: () => camera.current?.click() }]),
    { key: 'photos', label: 'Photos', icon: 'image', run: () => system.current?.click() },
    ...actions,
  ]

  return (
    <div ref={panel} id={id} data-swipe="off" className={`attach-sheet ${phase}${library ? ' grid' : ''}`} role="region" aria-label="Add to message" aria-hidden={phase === 'leaving' || phase === 'yielding' || undefined} inert={phase === 'leaving' || phase === 'yielding' || undefined} style={{ '--attach-kb': `${keyboard}px`, ...(library && { '--attach-h': `${height}px` }), ...(offset && { transform: `translateY(${offset}px)`, transition: 'none' }) } as React.CSSProperties}>
      <div className="attach-grab" {...grab} />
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
            <div className="attach-quiet">
              <p>{access === 'denied' ? 'Vocorum cannot see your photos.' : 'Your recent photos show here.'}</p>
              {access === 'denied' ? (
                <button className="button" onClick={() => void library.settings().catch(() => {})}>Settings</button>
              ) : (
                <button className="button" onClick={() => void library.request().then(allowed, () => {})}>Allow access</button>
              )}
            </div>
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
                    <button className={`attach-tile${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${p.kind === 'video' ? 'Video' : 'Photo'}${taken(p) ? `, ${taken(p)}` : ''}`} onClick={() => onToggle(p)}>
                      <img src={library.thumb(p.id, THUMB)} alt="" loading="lazy" decoding="async" draggable={false} />
                      {p.kind === 'video' && <span className="attach-length">{p.durationSecs ? length(p.durationSecs) : 'Video'}</span>}
                      {on && <span className="attach-tick"><Tick /></span>}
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
    </div>
  )
}
