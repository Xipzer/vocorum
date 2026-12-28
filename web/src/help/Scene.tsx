// The small moving pictures of Help, drawn from the app's own parts: sharp at any size, in the person's theme, and never of an
// older version than the app. A picture is a row of beats; each belongs to a step of its topic, so the two go together.
// It runs only while it is seen, in the window that is in use (still.ts). With motion reduced it stands, and a press on a step shows that step.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { forDevice, type Device, type Per } from '../../../src/help/topics.ts'
import { useReducedMotion } from '../viewport.ts'

/** `at`: where the hand goes (`data-at` in the picture); `press`: it presses there. */
export type Beat = { stay: number; step: number; at?: string; press?: true }
export type Scene = { beats: Per<Beat[]>; /** The beat that says the most, where the picture stands. */ rest: Per<number>; Draw: (p: { n: number; device: Device }) => ReactNode }

/** Another window is in use, or none: nothing moves meanwhile (still.ts). */
const isStill = () => 'still' in document.documentElement.dataset
const onStill = (heard: () => void) => { const watch = new MutationObserver(heard); watch.observe(document.documentElement, { attributeFilter: ['data-still'] }); return () => watch.disconnect() }

/** `step`: the one he picked, or null: all in turn. */
export function ScenePlayer({ scene, device, playing, step = null, onStep, small }: { scene: Scene; device: Device; playing: boolean; step?: number | null; onStep?: (step: number) => void; small?: boolean }) {
  const beats = forDevice(scene.beats, device), rest = forDevice(scene.rest, device)
  const still = useReducedMotion(), rests = useSyncExternalStore(onStill, isStill), stage = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const runs = playing && seen && !still && !rests
  const lastOf = (s: number) => beats.findLastIndex((b) => b.step === s)
  const [n, setN] = useState(runs ? 0 : rest)
  useEffect(() => {
    const watch = new IntersectionObserver(([e]) => setSeen(e!.isIntersecting), { threshold: 0.3 })
    watch.observe(stage.current!)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    if (!playing) return setN(rest)
    if (step !== null) setN(still ? lastOf(step) : beats.findIndex((b) => b.step === step))
    else if (!still) setN(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, step, still])
  useEffect(() => {
    if (!runs) return
    const timer = window.setTimeout(() => setN((was) => {
      const next = (was + 1) % beats.length
      return step !== null && beats[next]!.step !== step ? beats.findIndex((b) => b.step === step) : next
    }), beats[n]!.stay)
    return () => window.clearTimeout(timer)
  }, [runs, n, step, beats])
  const beat = beats[n] ?? beats[0]!
  useEffect(() => { onStep?.(beat.step) }, [beat.step, onStep])
  // The hand stands on what it is about to press, wherever that is drawn.
  const [hand, setHand] = useState({ x: 0, y: 0 })
  useLayoutEffect(() => {
    const box = stage.current!, to = beat.at && box.querySelector(`[data-at="${beat.at}"]`)
    if (!to) return
    const place = () => { const a = box.getBoundingClientRect(), b = to.getBoundingClientRect(); setHand({ x: b.left - a.left + Math.min(b.width / 2, 120), y: b.top - a.top + b.height / 2 }) }
    place()
    const timer = window.setTimeout(place, 260)
    return () => window.clearTimeout(timer)
  }, [n, beat.at])
  return (
    <div ref={stage} className={`help-stage ${device}`} data-small={small || undefined} data-runs={runs || undefined} aria-hidden="true" inert>
      <scene.Draw n={n} device={device} />
      <i className="help-hand" data-on={Boolean(beat.at) || undefined} data-press={beat.press || undefined} style={{ translate: `${hand.x}px ${hand.y}px` }}>
        {device === 'computer' && <svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 2.5v16.2l4.3-4 2.7 6.2 2.9-1.3-2.7-6.1h5.9z" fill="#fff" stroke="#000" strokeWidth="1.3" strokeLinejoin="round" /></svg>}
      </i>
    </div>
  )
}
