// A call on a phone as a round face floating over the other screens (Discord's call tile, round).
// It follows the finger anywhere and, let go, springs to the nearer side of the screen (thrown,
// the side it was thrown to), clear of the status bar, the header, the message box, the keyboard
// and the home bar, at the height it was left at; this device remembers both. The first tap fans
// mute, deafen and hang up out beside it, toward the middle; they fold after a few idle seconds
// or a tap elsewhere. A second tap while they are out returns to the call. A ring round the face
// is the room's voice, read every frame and drawn with transform and opacity only. A call may bring
// its own buttons (a thread's talk: mute or hold to talk, speaker, open the thread, stop).

import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { CallBubbleAction, CallBubbleSpec } from './extensions.tsx'
import { Icon } from './icons.tsx'
import { leave, setDeaf, setMute, useVoice } from './voice.ts'
import { FOOT, keyboardLift, keyboardOverlay } from './keyboard.ts'
import { listen } from './perf.ts'
import { ringed } from './last-input.ts'
import { fingerSpeed } from './finger-speed.ts'
import { moved, reducedMotion } from './motion.ts'

const SIZE = 64
const EDGE = 12 // from the sides, the status bar and the home bar
const AROUND = 8 // more, for a room that draws round its face
const CLEAR = 8 // from the header and the message box
const NEW_BAR = 45 // under the header, whether it is there or not: the bar of what is new, which ends in its X (media.css)
const SLOP = 6 // a tap moves less than this
const IDLE_MS = 3000
const HOLD_MS = 300 // a press held this long is a hold, not a click
const KEY = 'voice:bubble'
// The spring: a little overshoot, settled in about a third of a second.
const STIFF = 380
const DAMP = 2 * 0.8 * Math.sqrt(STIFF)

type Side = 'left' | 'right'
type Spot = { side: Side; y: number }

function remembered(): Spot {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Spot>
    if ((s.side === 'left' || s.side === 'right') && typeof s.y === 'number' && Number.isFinite(s.y)) return { side: s.side, y: s.y }
  } catch {
    // Nothing kept yet.
  }
  return { side: 'right', y: 0 }
}

// Drawn at all: a chat on its way in from the side (the phone's push) counts from the start, so
// the face is clear of its header and box when it arrives and does not move again.
const visible = (r: DOMRect) => r.width > 0 && r.height > 0

// Where the face may rest now: inside the safe area (the layer's padding), below any header at
// the top of the screen with what hangs from it, and above any message box, the keyboard and the user panel.
function room(layer: HTMLElement, edge = EDGE) {
  const pad = getComputedStyle(layer)
  const inset = (v: string) => parseFloat(v) || 0
  const w = window.innerWidth
  const h = window.innerHeight
  const vv = window.visualViewport
  let top = inset(pad.paddingTop) + edge
  // The keyboard: a shrunken visual viewport in a browser, --kb-height where the app lays it over the page.
  const kb = inset(getComputedStyle(document.documentElement).getPropertyValue('--kb-height'))
  let bottom = Math.min(h - inset(pad.paddingBottom), h - kb, vv ? vv.offsetTop + vv.height : h) - edge
  for (const el of document.querySelectorAll<HTMLElement>('.chat > :is(.chat-header, .panel-head)')) {
    const r = el.getBoundingClientRect()
    // Its margin is the room of what is docked under it: a live shell with its End.
    if (visible(r) && r.top < h / 3) top = Math.max(top, r.bottom + inset(getComputedStyle(el).marginBottom) + NEW_BAR + CLEAR)
  }
  // Where the app lays the keyboard over the page, the message box rises over it by a transform
  // that has only just set off: the room is counted to where the box will stand, so the face
  // moves once, with the box, and not again when the box has arrived.
  for (const el of document.querySelectorAll<HTMLElement>('.footer, .user-panel')) {
    const r = el.getBoundingClientRect()
    if (!visible(r) || r.bottom <= h / 2) continue
    // A chat's message box is moved with the chat's foot, which holds it (or is it).
    const foot = el.closest(`.chat > ${FOOT}`)
    const moved = foot && keyboardOverlay() ? parseFloat(getComputedStyle(foot).translate.split(' ')[1] ?? '0') || 0 : 0
    bottom = Math.min(bottom, r.top - moved - (foot ? keyboardLift(foot) : 0) - CLEAR)
  }
  return { left: inset(pad.paddingLeft) + edge, right: w - inset(pad.paddingRight) - edge - SIZE, top, bottom: Math.max(top, bottom - SIZE) }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function CallBubble({ spec, onOpen }: { spec: CallBubbleSpec; onOpen: () => void }) {
  const voice = useVoice()
  const layer = useRef<HTMLDivElement>(null)
  const node = useRef<HTMLDivElement>(null)
  const ring = useRef<HTMLSpanElement>(null)
  const level = useRef(spec.level)
  level.current = spec.level
  const around = useRef(Boolean(spec.around))
  around.current = Boolean(spec.around)
  const [open, setOpen] = useState(false)
  const [poke, setPoke] = useState(0)
  // Motion lives in refs, the element's style and its animations: no render per frame.
  const m = useRef({ x: 0, y: 0, vx: 0, vy: 0, gx: 0, gy: 0, spot: remembered(), placed: false })
  const drag = useRef<{ id: number; dx: number; dy: number; x0: number; y0: number; moved: boolean; across: ReturnType<typeof fingerSpeed>; along: ReturnType<typeof fingerSpeed> } | null>(null)
  const dragged = useRef(false)
  const opened = useRef(open)
  opened.current = open

  useEffect(() => {
    const s = m.current
    const el = node.current
    const box = layer.current
    if (!el || !box) return
    const place = () => {
      el.style.transform = `translate3d(${s.x}px, ${s.y}px, 0)`
    }
    // A spring's flight is worked out at once and handed to the compositor as one animation of the
    // face's transform, a keyframe each 120th of a second: it then runs at the screen's own rate,
    // not on the page's frames (which a phone's web view holds near 60 a second). Where it is at any
    // moment, and how fast it goes, are read back from the same samples when a finger catches it or
    // its spot changes on the way.
    const STEP = 1 / 120
    let flight: { anim: Animation; path: Array<[number, number, number, number]> } | null = null
    const stop = () => {
      const f = flight
      flight = null
      if (f) {
        const i = Math.min(f.path.length - 1, Math.max(0, Math.round(Number(f.anim.currentTime ?? 0) / 1000 / STEP)))
        ;[s.x, s.y, s.vx, s.vy] = f.path[i]!
        f.anim.cancel()
        place()
      }
      delete el.dataset['moving']
    }
    const run = () => {
      stop()
      if (reducedMotion() || !s.placed) {
        s.x = s.gx
        s.y = s.gy
        s.vx = s.vy = 0
        s.placed = true
        return place()
      }
      let [x, y, vx, vy] = [s.x, s.y, s.vx, s.vy]
      const path: Array<[number, number, number, number]> = [[x, y, vx, vy]]
      for (let i = 0; i < 360; i++) {
        vx += (-STIFF * (x - s.gx) - DAMP * vx) * STEP
        vy += (-STIFF * (y - s.gy) - DAMP * vy) * STEP
        x += vx * STEP
        y += vy * STEP
        if (Math.abs(x - s.gx) < 0.5 && Math.abs(y - s.gy) < 0.5 && Math.hypot(vx, vy) < 20) break
        path.push([x, y, vx, vy])
      }
      path.push([s.gx, s.gy, 0, 0])
      s.x = s.gx
      s.y = s.gy
      s.vx = s.vy = 0
      place()
      if (path.length < 3) return
      el.dataset['moving'] = ''
      const anim = el.animate(path.map(([px, py]) => ({ transform: `translate3d(${px}px, ${py}px, 0)` })), { duration: (path.length - 1) * STEP * 1000, easing: 'linear' })
      const mine = { anim, path }
      flight = mine
      anim.onfinish = () => {
        if (flight !== mine) return
        flight = null
        delete el.dataset['moving']
      }
    }
    // To its side at its height, as far as the screen allows now.
    const settle = () => {
      if (drag.current?.moved) return
      const r = room(box, around.current ? EDGE + AROUND : EDGE)
      el.dataset['side'] = s.spot.side
      const gx = s.spot.side === 'left' ? r.left : r.right
      const gy = clamp(s.spot.y, r.top, r.bottom)
      if (s.placed && gx === s.gx && gy === s.gy) return
      s.gx = gx
      s.gy = gy
      run()
    }
    const release = (vx: number, vy: number) => {
      const r = room(box, around.current ? EDGE + AROUND : EDGE)
      // Thrown: where it was heading, a fifth of a second on.
      const side: Side = s.x + SIZE / 2 + vx * 0.2 < window.innerWidth / 2 ? 'left' : 'right'
      s.spot = { side, y: clamp(s.y + vy * 0.12, r.top, r.bottom) }
      localStorage.setItem(KEY, JSON.stringify(s.spot))
      el.dataset['side'] = side
      s.gx = side === 'left' ? r.left : r.right
      s.gy = s.spot.y
      s.vx = clamp(vx, -3000, 3000)
      s.vy = clamp(vy, -3000, 3000)
      run()
    }
    const face = el.querySelector<HTMLElement>('.call-bubble-face')!
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || drag.current) return
      dragged.current = false
      face.setPointerCapture(e.pointerId)
      // Caught mid-flight: it stays where it is, under the finger.
      stop()
      s.vx = s.vy = 0
      const across = fingerSpeed(), along = fingerSpeed()
      across.start(e.clientX, e.timeStamp)
      along.start(e.clientY, e.timeStamp)
      drag.current = { id: e.pointerId, dx: e.clientX - s.x, dy: e.clientY - s.y, x0: e.clientX, y0: e.clientY, moved: false, across, along }
    }
    const move = (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.id) return
      d.across.add(e.clientX, e.timeStamp)
      d.along.add(e.clientY, e.timeStamp)
      if (!d.moved) {
        if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < SLOP) return
        d.moved = true
        el.dataset['dragging'] = ''
        setOpen(false)
      }
      s.x = clamp(e.clientX - d.dx, 0, window.innerWidth - SIZE)
      s.y = clamp(e.clientY - d.dy, 0, window.innerHeight - SIZE)
      place()
    }
    const up = (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.id) return
      drag.current = null
      if (!d.moved) return
      // A drag the browser took back is followed by no click: the next tap is a tap.
      dragged.current = e.type !== 'pointercancel'
      delete el.dataset['dragging']
      // In px per second, as the spring it is let go into.
      release(d.across.at(e.timeStamp) * 1000, d.along.at(e.timeStamp) * 1000)
    }
    face.addEventListener('pointerdown', down)
    const offMove = listen(face, 'pointermove', move)
    face.addEventListener('pointerup', up)
    face.addEventListener('pointercancel', up)
    // The room changes as screens, the keyboard and the message box come and go.
    const sizes = new ResizeObserver(settle)
    sizes.observe(document.documentElement)
    for (const f of document.querySelectorAll('.footer, .chat > :is(.chat-header, .panel-head)')) sizes.observe(f)
    // A screen on its way in or out, a box that rises: once more where they have come to rest.
    const later = () => requestAnimationFrame(() => void moved(document.documentElement).then(settle))
    const marks = new MutationObserver(() => {
      settle()
      for (const f of document.querySelectorAll('.footer, .chat > :is(.chat-header, .panel-head)')) sizes.observe(f)
    })
    marks.observe(document.documentElement, { attributes: true, attributeFilter: ['data-keyboard', 'data-kb', 'data-stack', 'style'] })
    window.visualViewport?.addEventListener('resize', settle)
    window.addEventListener('resize', settle)
    window.addEventListener('hashchange', later)
    document.addEventListener('focusin', later)
    document.addEventListener('focusout', later)
    settle()
    return () => {
      stop()
      face.removeEventListener('pointerdown', down)
      offMove()
      face.removeEventListener('pointerup', up)
      face.removeEventListener('pointercancel', up)
      sizes.disconnect()
      marks.disconnect()
      window.visualViewport?.removeEventListener('resize', settle)
      window.removeEventListener('resize', settle)
      window.removeEventListener('hashchange', later)
      document.removeEventListener('focusin', later)
      document.removeEventListener('focusout', later)
    }
  }, [])

  // The ring: the room's level, quick to rise and slow to fall.
  useEffect(() => {
    const el = ring.current
    if (!el) return
    let shown = 0
    let drawn = -1
    let raf = 0
    let last = 0
    const frame = (now: number) => {
      const read = level.current
      const v = read ? clamp(read() || 0, 0, 1) : 0
      // By time, not by picture: a screen of 120 a second would let it fall twice as fast.
      shown += (v - shown) * (1 - (v > shown ? 0.5 : 0.88) ** ((last ? now - last : 1000 / 60) * 0.06))
      last = now
      if (Math.abs(shown - drawn) > 0.004) {
        drawn = shown
        el.style.opacity = String(shown < 0.02 ? 0 : 0.35 + 0.65 * shown)
        el.style.transform = `scale(${1 + 0.16 * shown})`
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  // Out: folded after a few idle seconds, or by a tap anywhere else. Never under a held button (a hold
  // to talk), and not while one of its buttons has the keyboard's or a screen reader's focus; folded,
  // focus goes back to the face and is not lost.
  const [holding, setHolding] = useState(false)
  useEffect(() => {
    if (!open || holding) return
    const el = node.current
    const fan = el?.querySelector('.call-bubble-actions')
    const attended = () => {
      const a = document.activeElement
      return Boolean(a && fan?.contains(a) && ringed(a))
    }
    const fold = () => {
      if (el?.querySelector('.call-bubble-actions')?.contains(document.activeElement)) el.querySelector<HTMLElement>('.call-bubble-face')?.focus({ preventScroll: true })
      setOpen(false)
    }
    let timer = 0
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => (attended() ? arm() : fold()), IDLE_MS)
    }
    arm()
    const away = (e: Event) => {
      if (!el?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      fold()
    }
    document.addEventListener('pointerdown', away, true)
    el?.addEventListener('focusin', arm)
    el?.addEventListener('keydown', key)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', away, true)
      el?.removeEventListener('focusin', arm)
      el?.removeEventListener('keydown', key)
    }
  }, [open, poke, holding])

  const tap = () => {
    if (dragged.current) {
      dragged.current = false
      return
    }
    if (opened.current) {
      setOpen(false)
      onOpen()
    } else setOpen(true)
  }
  const act = (f: () => void) => () => {
    f()
    setPoke((n) => n + 1)
  }
  const micOff = voice.mute || voice.listenOnly
  const actions: CallBubbleAction[] = spec.actions ?? [
    { label: micOff ? 'Unmute' : 'Mute', icon: micOff ? 'mic-off' : 'mic', tone: micOff ? 'off' : undefined, disabled: voice.listenOnly, run: () => setMute(!voice.mute) },
    { label: voice.deaf ? 'Undeafen' : 'Deafen', icon: voice.deaf ? 'headphones-off' : 'headphones', tone: voice.deaf ? 'off' : undefined, run: () => setDeaf(!voice.deaf) },
    { label: 'Leave voice', icon: 'hangup', tone: 'leave', run: leave },
  ]
  return (
    <div ref={layer} className="call-bubble-layer" data-swipe="off">
      <div ref={node} className="call-bubble" data-open={open || undefined} data-side="right" role="group" aria-label={`${spec.label} call`}>
        <button
          className="call-bubble-face"
          onClick={tap}
          aria-expanded={open}
          aria-label={open ? (spec.openLabel ?? `Return to ${spec.label} call`) : `${spec.label} call controls`}
        >
          {spec.around ? <span className="call-bubble-around" aria-hidden="true">{spec.around}</span> : <span ref={ring} className="call-bubble-ring" aria-hidden="true" />}
          <img src={spec.image} alt="" draggable={false} onError={spec.onImageError} />
          {(micOff || voice.deaf) && (
            <span className="call-bubble-badge" aria-hidden="true">
              <Icon name={voice.deaf ? 'headphones-off' : 'mic-off'} size={14} />
            </span>
          )}
        </button>
        <div className="call-bubble-actions">
          {actions.map((a, i) => <BubbleButton key={i} index={i} action={a} act={act} onHolding={setHolding} />)}
        </div>
      </div>
    </div>
  )
}

/**
 * A press held past HOLD_MS is a hold (`hold.down`, then `hold.up`), not a click: the bubble's fan and
 * the call screen share it. Letting go ends it wherever the pointer is (off the button, over a fold),
 * and so does the pointer being taken away, the window losing focus, the page being put away and the
 * button going. `pressed` says whether a click is the end of a hold (then not a click). `down` is true
 * from the first moment of the press, before it is a hold; `after` is how long a press is to be one.
 */
export function useHoldPress(hold: CallBubbleAction['hold'], onHolding?: (on: boolean) => void, after = HOLD_MS) {
  const live = useRef({ hold, onHolding })
  live.current = { hold, onHolding }
  const held = useRef<{ timer: number; holding: boolean; off: AbortController } | null>(null)
  const [holding, setHolding] = useState(false)
  const [isDown, setDown] = useState(false)
  // True if a hold was ended (not a press let go before it became one).
  const end = useCallback(() => {
    const h = held.current
    held.current = null
    if (!h) return false
    setDown(false)
    window.clearTimeout(h.timer)
    h.off.abort()
    if (!h.holding) return false
    live.current.hold?.up()
    setHolding(false)
    live.current.onHolding?.(false)
    return true
  }, [])
  useEffect(() => () => void end(), [end])
  const down = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    end()
    const el = e.currentTarget
    delete el.dataset['held']
    try { el.setPointerCapture(e.pointerId) } catch { /* the pointer is already gone */ }
    const off = new AbortController()
    const h = { timer: 0, holding: false, off }
    h.timer = window.setTimeout(() => {
      if (held.current !== h) return
      h.holding = true
      live.current.hold?.down()
      setHolding(true)
      live.current.onHolding?.(true)
    }, after)
    held.current = h
    setDown(true)
    const id = e.pointerId, from = e.nativeEvent.timeStamp
    // The click that may follow is the end of the hold, not a press.
    const over = () => { if (end()) el.dataset['held'] = '' }
    // By the pointer's own clock: a busy page can run the timer before it hears that a tap was let go.
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id || held.current !== h) return
      if (ev.type === 'pointerup' && ev.timeStamp - from < after) end()
      else over()
    }
    const options = { signal: off.signal, capture: true }
    window.addEventListener('pointerup', up, options)
    window.addEventListener('pointercancel', up, options)
    el.addEventListener('lostpointercapture', up, { signal: off.signal })
    // The window's own blur (another window, an app switch), not an element's on its way through.
    window.addEventListener('blur', (ev) => { if (ev.target === window) over() }, { signal: off.signal })
    document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') over() }, { signal: off.signal })
  }
  // A pointer's click (detail > 0) that ends a hold is not a press; a key's click always is.
  const pressed = (e: ReactMouseEvent<HTMLElement>) => {
    const b = e.currentTarget
    const mark = b.dataset['held'] !== undefined
    delete b.dataset['held']
    return mark && e.detail > 0
  }
  return { holding, down: isDown, onPointerDown: hold ? down : undefined, pressed }
}

// One fanned-out button. With `hold`, a press held past HOLD_MS is a hold (down, then up when let
// go) and not a click.
function BubbleButton({ index, action, act, onHolding }: { index: number; action: CallBubbleAction; act: (f: () => void) => () => void; onHolding: (on: boolean) => void }) {
  const press = useHoldPress(action.hold, onHolding)
  return (
    <button
      style={{ '--i': index } as CSSProperties}
      className={action.tone ?? ''}
      disabled={action.disabled}
      aria-label={action.label}
      title={action.label}
      onPointerDown={press.onPointerDown}
      onClick={(e) => {
        if (press.pressed(e)) return
        act(action.run)()
      }}
    >
      <Icon name={action.icon} size={20} />
    </button>
  )
}
