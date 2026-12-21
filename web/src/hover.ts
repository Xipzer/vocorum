// The pointer in use, for hover: html[data-hover] is on while it is a mouse or a trackpad, and off from the
// moment a finger or a pencil touches. Read from what the pointer does, since no media query can say it: an
// iPad has one answer for its screen and its trackpad, and keeps the last thing tapped under :hover. (Its
// `click` after a tap calls itself a mouse's, so only a move or a press is asked.) The stylesheets' side is
// web/pointer-hover.ts.

const root = typeof document === 'undefined' ? null : document.documentElement
const mark = (on: boolean) => { if (root && hovers() !== on) root.toggleAttribute('data-hover', on) }
/** Whether the pointer in use hovers. Ask as something happens, not as it is drawn. */
export const hovers = () => Boolean(root?.hasAttribute('data-hover'))

if (root) {
  mark(matchMedia('(hover: hover)').matches)
  const heard = { capture: true, passive: true }
  addEventListener('pointerdown', (e) => mark(e.pointerType === 'mouse'), heard)
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') mark(true) }, heard)
}
