// The frames a page draws while something moves, read as it runs (batch380 F1): a test that pauses
// an animation and reads it at chosen times proves its curve, not what is drawn, and a page that
// stalls gives the same numbers. Here every frame the page draws is kept with its time
// (requestAnimationFrame), where the element is (getBoundingClientRect) and how far its running
// animation's curve says it is (its computed progress). Not the iPhone: the page's own frames.

import type { Page } from 'playwright-core'

const FRAME = 1000 / 60

export type Drawn = { t: number; rect: { left: number; top: number; width: number; height: number } | null; progress: number | null; input: number | null }

// From now until `stopFilm`: every drawn frame of `selector`'s element, and the time of the last
// pointerup or touchend (the input that set it off).
export const startFilm = (p: Page, selector: string) => p.evaluate((selector) => {
  const w = window as unknown as { drawn: Drawn[]; filming: number; input: number | null }
  const film = (w.filming ?? 0) + 1
  w.drawn = []
  w.filming = film
  w.input = null
  const mark = (e: Event) => { w.input = e.timeStamp }
  for (const type of ['pointerup', 'touchend']) addEventListener(type, mark, { capture: true, once: true })
  // How far the curve says it is. A CSS animation's timing function is its keyframes' easing, which the
  // computed progress leaves out (a transition's or animate()'s is in it): a two-keyframe motion's
  // easing is applied here, by a paused probe animation that has it as its own.
  const eased = (a: Animation | undefined) => {
    const raw = a?.effect?.getComputedTiming().progress ?? null
    const frames = a?.effect instanceof KeyframeEffect ? a.effect.getKeyframes() : []
    const easing = frames.length === 2 ? frames[0]!.easing : 'linear'
    if (raw === null || !easing || easing === 'linear') return raw
    const probe = new Animation(new KeyframeEffect(null, null, { duration: 1000, easing, fill: 'both' }))
    probe.currentTime = raw * 1000
    const out = probe.effect!.getComputedTiming().progress ?? raw
    probe.cancel()
    return out
  }
  const look = (t: number) => {
    const el = document.querySelector(selector)
    const moving = el?.getAnimations().find((a) => a.playState === 'running')
    const r = el?.getBoundingClientRect()
    w.drawn.push({
      t,
      rect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
      progress: eased(moving),
      input: w.input,
    })
    if (w.filming === film) requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}, selector)

export const stopFilm = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { drawn: Drawn[]; filming: number }
  w.filming++
  return w.drawn
})

// A page that stalls: 300 ms of script on the input that sets a motion off, and 40 ms in every frame.
export const stall = (p: Page) => p.evaluate(() => {
  const block = (ms: number) => { const t = performance.now(); while (performance.now() - t < ms) { /* busy */ } }
  for (const type of ['pointerdown', 'pointerup']) addEventListener(type, () => block(300), { capture: true })
  const tick = () => { block(40); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
})

// The frames drawn while it moved, judged against a smooth page: at least 80% of the frames its
// `length` holds at 60 Hz; half the gaps a frame (25 ms or less) and none over 70 ms; the first
// moving frame drawn within 70 ms of the input, when there was one; and each frame's place
// (`place`: 0 where it set off, 1 where it ends) within `off` of its curve's progress at that frame.
export function judge(drawn: Drawn[], length: number, place: (d: Drawn) => number, off = 0.03) {
  const moving = drawn.filter((d) => d.progress !== null && d.rect !== null)
  const gaps = moving.slice(1).map((d, i) => d.t - moving[i]!.t).sort((a, b) => a - b)
  const input = moving[0]?.input ?? null
  const verdict = {
    frames: moving.length,
    wanted: Math.floor((length / FRAME) * 0.8),
    medianGap: +(gaps[Math.floor(gaps.length / 2)] ?? Infinity).toFixed(1),
    worstGap: +(gaps.at(-1) ?? Infinity).toFixed(1),
    late: input === null || !moving[0] ? null : +(moving[0].t - input).toFixed(1),
    worstOff: +Math.max(0, ...moving.map((d) => Math.abs(place(d) - d.progress!))).toFixed(3),
  }
  const ok = verdict.frames >= verdict.wanted && verdict.medianGap <= 25 && verdict.worstGap <= 70
    && (verdict.late === null || verdict.late <= 70) && verdict.worstOff <= off
  return { ...verdict, ok }
}
