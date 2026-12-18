// The shadow a layer casts from its edge as it slides over another (a chat over the list or the
// chat before, a panel over the chat, the member list): its own ::after (11-phone-stack.css), so
// it moves with the layer in the same frame, and its strength is the layer's place (edgeFrames in
// nav-motion.ts), never a clock of its own. It was worn for the whole slide and taken off only
// once the page had caught up after it: the last of a chat's way out (the slow end of the curve,
// and the frames after it) showed a shadow on the screen's right edge with no chat left to cast
// it (Xipz, item 127).

import { edgeFrames } from './nav-motion.ts'

const edges = new WeakMap<Element, Animation>()

/** The edge shadow of `layer` for a slide of it from `from` to `to` on `timing`, the slide's own:
 *  one animation of an opacity, which the compositor runs with the slide. Ends one a finger held. */
export function castEdge(layer: Element, from: number, to: number, timing: KeyframeAnimationOptions): Animation {
  edges.get(layer)?.cancel()
  const run = layer.animate(edgeFrames(from, to, window.innerWidth), { ...timing, pseudoElement: '::after' })
  edges.set(layer, run)
  return run
}

/** The edge shadow of a layer a finger holds at `p`; null takes it away (the layer at rest). */
export function holdEdge(layer: Element | null | undefined, p: number | null) {
  if (!layer) return
  let run = edges.get(layer)
  if (p === null) {
    run?.cancel()
    edges.delete(layer)
    return
  }
  if (!run || run.playState !== 'paused') {
    run?.cancel()
    run = layer.animate(edgeFrames(0, 1, window.innerWidth), { duration: 1000, fill: 'both', pseudoElement: '::after' })
    run.pause()
    edges.set(layer, run)
  }
  run.currentTime = Math.max(0, Math.min(1, p)) * 1000
}
