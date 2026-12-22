// Phones: the list and a conversation move as Discord's iPhone app does (measured 9 Dec, its films
// of a push, a pop and a swipe): at 0 the conversation fills the screen; at 1 it has gone off to the
// right. What lies beneath (the list, or the chat before) stays where it is, at full brightness: only
// the top layer moves, one transform on the compositor. (It once slid 30% and dimmed with a filter
// as well, three things moving at once.) A tap, Back, a swipe and its end all run through here.
export const navFrame = (p: number) => ({
  list: { transform: 'none', filter: 'none' },
  page: { transform: `translateX(${p * 100}%)` },
})

// Discord's second kind of page: Notifications, Search and what else has a Back of its own, on an iPhone and
// over the whole of an iPad. What it was opened from goes with it, from 30% of the screen's width to the left
// (his iPad film of 22 Dec: 0.299 to 0.302 in every frame, under a finger and by itself), on one clock (--page),
// and is a little darker the more of it is covered: an eighth at most, no shadow from the page's edge (both films).
export const pageFrame = (p: number) => ({
  under: { transform: `translateX(${(p - 1) * 30}vw)`, filter: `brightness(${0.88 + 0.12 * p})` },
  page: { transform: `translateX(${p * 100}%)` },
})

// The shadow a chat casts from its left edge as it slides over the list or the chat before
// is as strong as the layer's place, 0 to
// 1 as in navFrame, allows (edge.ts draws it). It reaches EDGE px past the edge (the strip's width):
// whole while at least that much of the layer is on the screen, then down with what is left of
// it, and none once the layer is gone.
const EDGE = 44
const strength = (p: number, width: number) => Math.max(0, Math.min(1, ((1 - p) * width) / EDGE))

/** The edge shadow's keyframes for a slide from `from` to `to` across a screen `width` wide: its
 *  strength at each place the slide passes, on the slide's own timing (the keyframes' offsets are
 *  places, as the transform's are). */
export function edgeFrames(from: number, to: number, width: number): Array<{ offset: number; opacity: number }> {
  const frames = [{ offset: 0, opacity: strength(from, width) }]
  const whole = 1 - EDGE / width
  if ((whole - from) * (whole - to) < 0) frames.push({ offset: (whole - from) / (to - from), opacity: 1 })
  frames.push({ offset: 1, opacity: strength(to, width) })
  return frames
}


/** How a push or pop runs from `from` to `to` (0 to 1 of the screen's width), taken over from a
 *  finger moving at `velocity` (screen widths per ms, positive to the right). Discord's iPhone app
 *  carries the finger's speed into the slide that follows a let-go: it sets off at that speed and
 *  slows into place, one continuous motion. Ours set off from rest on the push's own curve, which
 *  starts slowly: after a flick the chat stood still for a few frames, then left (Xipz, item 40b:
 *  "micro steps"). The curve's first slope is the finger's speed over what is left to go; where
 *  that needs more than the curve can start with, the slide is shortened to match it. */
export function navTiming(navMs: number, ease: string, from: number, to: number, velocity = 0): { duration: number; easing: string } {
  const left = Math.abs(to - from)
  const base = navMs * Math.max(0.5, left)
  const speed = velocity * Math.sign(to - from)
  if (!(left > 0) || !(speed > 0)) return { duration: base, easing: ease }
  // The curve starts at slope y1 / x1 (progress per unit of time, over the whole slide).
  const x1 = 0.2
  let duration = base
  let slope = (speed * duration) / left
  if (slope > 1 / x1) { duration = Math.max(80, (left / speed) / x1); slope = (speed * duration) / left }
  // Slower than the push's own start: the push's own curve.
  if (slope * x1 < 0.05) return { duration: base, easing: ease }
  return { duration, easing: `cubic-bezier(${x1}, ${Math.min(1, slope * x1).toFixed(3)}, 0.3, 1)` }
}
