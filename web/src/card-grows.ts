// What a box says may change while it stands (a dialog, a popout, a group of Settings): a list or an answer arrives, a form
// opens in it, a failure takes something away. The box goes to its new height in the time a new message glides in, as the
// foot of a chat does (foot-grows.ts), and what stands below it goes with it. In one frame it all leaped. A row that comes
// and goes by itself: Fold.tsx.
import { useCallback } from 'react'
import { reducedMotion } from './motion.ts'
import { outOfSight, putRight, scrollerOf } from './scroller.ts'
import { TAP_GLIDE } from './text.ts'

const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'

/** The same as a ref, for a box that comes and goes. */
export const useGrows = <T extends HTMLElement>(placed?: (box: HTMLElement) => void) => useCallback((box: T | null) => (box ? cardGrows(box, placed) : undefined), [placed])

/** `placed`: each time its content changed, once the box has the height it is drawn with. `was`: the height it goes on from,
 *  where another box stood until now. */
export function cardGrows(card: HTMLElement, placed?: (card: HTMLElement) => void, was = card.offsetHeight): () => void {
  // What is kept free under it can change with what it holds, and moves what stands below as its height does.
  const free = () => parseFloat(getComputedStyle(card).marginBottom) || 0
  let stood = was, apart = free(), run: Animation | null = null, held = 0
  // The window's size, the keyboard, a field that grows with his words: the card has those at once.
  const rests = () => { if (!run) { stood = card.offsetHeight; apart = free() } }
  const sizes = new ResizeObserver(rests)
  sizes.observe(card)
  let typed = false
  const types = () => { typed = true; setTimeout(() => { typed = false }) }
  card.addEventListener('input', types, true)
  const over = () => { run = null; delete card.dataset['grows']; rests() }
  // What folds or glides in it takes the card along by itself, and its height on the way is not the one it goes to.
  const led = () => card.querySelector('[data-grows]') !== null || card.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition && /^(grid-template-rows|padding-bottom)$/.test(a.transitionProperty))
  const changed = () => {
    const had = run ? card.offsetHeight : stood, kept = run ? free() : apart
    // Changed twice before it was drawn: measured without the height it was held at, or it stayed there and leapt a frame later.
    if (run) {
      const list = scrollerOf(card)
      run.onfinish = run.oncancel = null; run.cancel(); cancelAnimationFrame(held); card.style.height = card.style.marginBottom = ''
      // Lower for as long as it is measured: at the end of a list that needs its room first, or the browser fits the list to that.
      putRight.get(list)?.(true)
      over()
    }
    const to = card.offsetHeight
    rests()
    if (typed || Math.abs(to - had) < 1 || !had || document.hidden || reducedMotion() || led()) return placed?.(card)
    // What of it he does not see is there at once.
    const from = had + outOfSight(card, to - had)
    if (Math.abs(to - from) < 1) return placed?.(card)
    const body = card.querySelector<HTMLElement>(':scope > :is(.modal-body, .panel-body)')
    // On the way it is lower than it will be: a bar only where there will be one.
    card.dataset['grows'] = body && body.scrollHeight > body.clientHeight ? 'bar' : ''
    // WebKit lays a move's first frame out only as it draws: until then the new height is there by itself.
    card.style.height = `${from}px`
    // Asked at the height it sets out from: a box that is centred (margin: auto) has as much free there as before.
    const goes = [kept, free()], under = Math.abs(goes[0]! - goes[1]!) < 1 ? [{}, {}] : goes.map((px) => ({ marginBottom: `${px}px` }))
    Object.assign(card.style, under[0])
    run = card.animate([{ height: `${from}px`, ...under[0] }, { height: `${to}px`, ...under[1] }], { duration: TAP_GLIDE.ms, easing: EASE })
    run.onfinish = run.oncancel = over
    held = requestAnimationFrame(() => { card.style.height = card.style.marginBottom = '' })
    placed?.(card)
  }
  const changes = new MutationObserver(changed)
  changes.observe(card, { childList: true, characterData: true, subtree: true })
  // And with what stands beside it: the last of a page keeps none free. Told after its own changes.
  const beside = new MutationObserver(rests)
  if (card.parentElement) beside.observe(card.parentElement, { childList: true })
  if (was !== card.offsetHeight) changed()
  return () => {
    changes.disconnect()
    beside.disconnect()
    sizes.disconnect()
    card.removeEventListener('input', types, true)
    run?.cancel()
  }
}
