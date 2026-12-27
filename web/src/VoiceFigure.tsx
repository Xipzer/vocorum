// A voice call drawn as one figure: a ring round a face whose shape and colour say what the other
// side is doing (ready, hearing you, thinking, on a step, speaking). While it speaks, the bars round
// the face are its voice as it plays on this device; while you speak, the inward ticks are your
// microphone. An assistant's voice room (an edition's) and a thread's talk (Talk.tsx) draw it, large on their call
// screens and small round the call bubble. Tail: the newest lines of a caption, bottom-aligned.

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { analyser, micLevel } from './voice.ts'
import { reducedMotion } from './motion.ts'

export type FigurePhase = 'offline' | 'asleep' | 'down' | 'away' | 'ready' | 'muted' | 'listening' | 'thinking' | 'working' | 'speaking'

// Bars round each half of the ring, mirrored left and right.
const HALF = 36
const TAU = Math.PI * 2
// The small figure's canvas and the face in it, in px (call-bubble.css); the large one's face is this share of its side.
const SMALL = 96, SMALL_FACE = 64, FACE = 0.49

// The figure: a square canvas around a face. Radii are fractions of its side.
// `voiceOf`: whose voice the bars draw while speaking (their analyser on this device).
// `small`: round a face in the call bubble, where the face is the bubble's own: the ring lies just
// outside it (the canvas is one and a half times the face's width) and the marks are short.
export function VoiceFigure({ phase, voiceOf, steps = 0, face, small }: { phase: FigurePhase; voiceOf: string | null; steps?: number; face?: ReactNode; small?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // The microphone's loudness over the last second and a bit, newest first (kept across phases).
  const envelope = useRef(new Float32Array(HALF))
  // Finished steps are read as each frame is drawn: a new step must not take the figure down and
  // build it again (a new size observer, a style read and a fresh canvas) while it talks.
  const done = useRef(steps)
  done.current = steps
  const repaint = useRef<() => void>(() => {})
  // A still figure (reduced motion) draws only when asked: a new step asks.
  useEffect(() => repaint.current(), [steps])

  useEffect(() => {
    const el = canvas.current
    const root = box.current
    const g = el?.getContext('2d')
    if (!el || !root || !g) return
    const still = reducedMotion()
    const bins = new Uint8Array(128)
    const sound = phase === 'speaking' || phase === 'listening'
    const moving = sound || (!still && (phase === 'thinking' || phase === 'working'))
    let frame = 0
    let timer = 0
    let whole = 0
    let sampled = 0
    let shown = -1

    // The state's colour (voice-figure.css sets it by phase); read when the state or the size changes, not per frame.
    let tone = ''

    // On its way from or to the circle (Talk.tsx) the large figure is drawn between its own proportions and the
    // small one's, by how far it has shrunk: where they change places, the ring and the marks are the same.
    const flying = () => !small && root.getAnimations().length > 0
    const paint = (t: number) => {
      const c = whole / 2
      const px1 = (whole * FACE) / SMALL_FACE
      const near = flying() && px1 > 1 ? Math.min(1, Math.max(0, (1 - new DOMMatrix(getComputedStyle(root).transform).a) / (1 - 1 / px1))) : 0
      const between = (a: number, b: number) => a + (b - a) * near
      const px = between(1, px1)
      const side = between(whole, SMALL * px1)
      const ring = side * (small ? 0.355 : between(0.29, 0.355))
      const edge = side * 0.495
      let level = 0
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
      g.clearRect(0, 0, whole, whole)
      g.lineCap = 'round'
      g.strokeStyle = tone
      g.fillStyle = tone
      const circle = (r: number, width: number, alpha: number, dash: number[] = []) => {
        g.globalAlpha = alpha
        g.lineWidth = width * px
        g.setLineDash(dash.map((d) => d * px))
        g.beginPath()
        g.arc(c, c, r, 0, TAU)
        g.stroke()
        g.setLineDash([])
      }
      const spoke = (angle: number, from: number, to: number) => {
        g.beginPath()
        g.moveTo(c + Math.cos(angle) * from, c + Math.sin(angle) * from)
        g.lineTo(c + Math.cos(angle) * to, c + Math.sin(angle) * to)
        g.stroke()
      }

      if (phase === 'speaking') {
        // The voice, 190 Hz to 5.8 kHz, low notes at the top and mirrored down both sides.
        const a = voiceOf ? analyser(voiceOf) : null
        if (a) a.getByteFrequencyData(bins)
        else bins.fill(0)
        const reach = edge - ring - side * 0.03 - 2 * px
        g.lineWidth = Math.max(2 * px, side * 0.011)
        for (let i = 0; i < HALF; i++) {
          const v = bins[1 + Math.floor((i * 30) / HALF)]! / 255
          // Speech falls away with pitch: lift the high bars so the whole ring moves.
          const e = Math.min(1, v ** 1.6 * (1 + (1.6 * i) / HALF))
          level += e
          g.globalAlpha = 0.45 + 0.55 * e
          for (const turn of [-1, 1]) spoke(-Math.PI / 2 + (turn * (i + 0.5) * Math.PI) / HALF, ring + side * 0.03, ring + side * 0.03 + 2 * px + e * reach)
        }
        level /= HALF
        circle(ring, 2, 0.9)
      } else if (phase === 'listening') {
        // This device's microphone, as ticks that travel from the top round to the bottom, inward.
        if (t - sampled >= 33) {
          sampled = t
          envelope.current.copyWithin(1, 0)
          envelope.current[0] = micLevel()
        }
        const reach = edge - ring - side * 0.06
        g.lineWidth = Math.max(2 * px, side * 0.011)
        for (let i = 0; i < HALF; i++) {
          const e = Math.min(1, envelope.current[i]! * 7)
          g.globalAlpha = (0.35 + 0.65 * e) * (1 - (0.6 * i) / HALF)
          for (const turn of [-1, 1]) spoke(-Math.PI / 2 + (turn * (i + 0.5) * Math.PI) / HALF, edge, edge - 2 * px - e * reach)
        }
        level = Math.min(1, envelope.current[0]! * 7)
        circle(ring, 2, 0.6)
      } else if (phase === 'thinking') {
        // Three arcs turning slowly round.
        const turn = still ? 0 : (t / 7000) * TAU
        circle(ring, 2, 0.3)
        g.globalAlpha = 0.95
        g.lineWidth = Math.max(3 * px, side * 0.014)
        for (let k = 0; k < 3; k++) {
          g.beginPath()
          g.arc(c, c, ring + side * 0.06, turn + (k * TAU) / 3, turn + (k * TAU) / 3 + 1.15)
          g.stroke()
        }
      } else if (phase === 'working') {
        // A ring of dashes with a light running round it; one dot outside per finished step.
        const head = still ? 0 : (t / 2600) * TAU
        const from = ring + side * 0.045
        g.lineWidth = Math.max(2 * px, side * 0.011)
        for (let i = 0; i < 48; i++) {
          const angle = -Math.PI / 2 + (i * TAU) / 48
          const behind = (((head - (i * TAU) / 48) % TAU) + TAU) % TAU
          g.globalAlpha = still ? 0.5 : 0.2 + 0.8 * Math.max(0, 1 - behind / 2.4) ** 2
          spoke(angle, from, from + side * 0.032)
        }
        circle(ring, 2, 0.3)
        g.globalAlpha = 1
        for (let k = 0; k < Math.min(done.current, 24); k++) {
          const angle = -Math.PI / 2 + (k * TAU) / 24
          g.beginPath()
          g.arc(c + Math.cos(angle) * (from + side * 0.085), c + Math.sin(angle) * (from + side * 0.085), Math.max(2.5 * px, side * 0.011), 0, TAU)
          g.fill()
        }
      } else if (phase === 'ready') circle(ring, 2, 0.75)
      else if (phase === 'down') circle(ring, 2, 0.9)
      else if (phase === 'muted' || phase === 'away') circle(ring, 2, 0.6, [2, 9])
      else circle(ring, 1.5, 0.35)
      g.globalAlpha = 1

      // For anything that reads the figure without seeing it (and the tests): loudness 0 to 9.
      const q = Math.round(level * 9)
      if (q !== shown) root.dataset['level'] = String((shown = q))
    }

    const fit = () => {
      tone = getComputedStyle(el).color
      whole = root.clientWidth
      el.width = el.height = Math.round(whole * devicePixelRatio)
      paint(performance.now())
    }
    const loop = (t: number) => {
      paint(t)
      if (!(moving || flying()) || document.hidden) return
      // Sound still shows with reduced motion, as a meter that steps a few times a second.
      if (still) timer = window.setTimeout(() => loop(performance.now()), 120)
      else frame = requestAnimationFrame(loop)
    }
    const wake = () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      loop(performance.now())
    }
    repaint.current = () => paint(performance.now())
    const sizes = new ResizeObserver(fit)
    sizes.observe(root)
    fit()
    wake()
    document.addEventListener('visibilitychange', wake)
    root.addEventListener('animationstart', wake)
    return () => {
      sizes.disconnect()
      document.removeEventListener('visibilitychange', wake)
      root.removeEventListener('animationstart', wake)
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [phase, voiceOf, small])

  return (
    <div className={`voice-figure${small ? ' small' : ''}`} ref={box} data-level="0">
      <canvas ref={canvas} aria-hidden="true" />
      {small ? null : face}
    </div>
  )
}

// Bottom-align rather than clamp: even a late font change keeps the newest line visible.
export function Tail({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const measure = () => {
      el.toggleAttribute('data-fade', el.scrollHeight > el.clientHeight)
      el.scrollTop = el.scrollHeight
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    measure()
    return () => observer.disconnect()
  }, [])
  return <div className="figure-tail" ref={ref}><div dir="auto">{children}</div></div>
}
