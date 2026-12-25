// A pane that takes another size at a press (the Workspace: beside the chat, over it, the whole window) goes there from the
// size it had, all four of its edges in one move. What is in it is laid out once, for the size it goes to, and shows as far
// as the pane has opened: a page is not wrapped anew on every frame.
import { motionAt } from './motion.ts'

const EDGES = ['left', 'top', 'width', 'height', 'paddingTop', 'paddingBottom'] as const
type Size = Record<(typeof EDGES)[number], string>
const running = new WeakMap<Element, () => void>()

/** The size `pane` has now, on its way or at rest. */
export function sizeOf(pane: HTMLElement): Size {
  const r = pane.getBoundingClientRect(), style = getComputedStyle(pane)
  return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom }
}

/** `pane` has its new size by its styles, `from` is the one it had; `inside` is what fills it. */
export function sizeGlides(pane: HTMLElement, from: Size, inside: HTMLElement | null) {
  running.get(pane)?.()
  const { ms, ease } = motionAt(pane, '--move', '--ease-out')
  const to = sizeOf(pane)
  if (!ms || document.hidden || EDGES.every((e) => Math.abs(parseFloat(to[e]) - parseFloat(from[e])) < 1)) return
  if (inside) Object.assign(inside.style, { flex: 'none', width: `${inside.offsetWidth}px`, height: `${inside.offsetHeight}px` })
  const run = pane.animate([from, to], { duration: ms, easing: ease })
  const over = () => {
    run.onfinish = run.oncancel = null
    run.cancel()
    running.delete(pane)
    if (inside) for (const name of ['flex', 'width', 'height']) inside.style.removeProperty(name)
  }
  running.set(pane, over)
  run.onfinish = run.oncancel = over
}
