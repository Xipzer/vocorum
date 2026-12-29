// A column beside the chat (Search, a thread) comes in from the window's side and goes back out there, over the
// chat, in the time a new message glides in. The chat has its new width at once, one time: a chat that is wrapped anew on
// every frame of the way cannot be followed. One column in the place of another stands there at once, and so does one that
// comes or goes with another view. Closed while it still comes, or opened while it still goes, it goes on from where it is.
// Members are there and gone at once, as on Discord.
import { asSeen, reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { goesFromHere } from './taken-off.ts'
import { TAP_GLIDE } from './text.ts'

const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'
/** One that stands there, not the picture of one that goes out. */
const isColumn = (el: Node): el is HTMLElement => el instanceof HTMLElement && 'column' in el.dataset && !('leaves' in el.dataset)
const snaps = (el: HTMLElement) => el.classList.contains('members-panel')

/** A ref of the row that holds the chat and its column. */
export function columnSlides(app: HTMLElement | null): (() => void) | undefined {
  if (!app) return
  // How it last stood: once it is out of the page nothing of that can be read.
  const stood = new WeakMap<Element, { left: number; top: number; width: number; height: number }>(), scrolled = new WeakMap<Element, number>()
  const sizes = new ResizeObserver((all) => {
    for (const { target } of all) {
      const el = target as HTMLElement
      if (el.isConnected && !('leaves' in el.dataset)) stood.set(el, { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight })
    }
  })
  const scrolls = (e: Event) => { if (e.target instanceof Element) scrolled.set(e.target, e.target.scrollTop) }
  const unlisten = listen(app, 'scroll', scrolls, { capture: true, passive: true })
  const columns = () => [...app.children].filter(isColumn)
  for (const el of columns()) sizes.observe(el)
  const view = () => app.querySelector(':scope > [role=main]')
  let seen = view()
  let ghost: HTMLElement | null = null
  const clear = () => { ghost?.remove(); ghost = null }
  const slide = (el: HTMLElement, frames: Keyframe[]) => el.animate(frames, { duration: TAP_GLIDE.ms, easing: EASE })
  const changes = new MutationObserver((records) => {
    const added = records.flatMap((r) => [...r.addedNodes]).filter((n) => isColumn(n) && n.isConnected) as HTMLElement[]
    const removed = records.flatMap((r) => [...r.removedNodes]).filter((n) => isColumn(n) && !n.isConnected) as HTMLElement[]
    for (const el of added) sizes.observe(el)
    for (const el of removed) sizes.unobserve(el)
    const same = seen === view()
    seen = view()
    if (!same) clear()
    if (!added.length && !removed.length) return
    const edge = ghost ? asSeen(ghost, () => ghost!.getBoundingClientRect().left) : undefined
    clear()
    if (!same || (added.length && removed.length) || [...added, ...removed].some(snaps) || document.hidden || reducedMotion()) return
    const came = added.at(-1), went = removed.at(-1), at = went && stood.get(went)
    if (came) {
      app.dataset['columnComes'] = ''
      const from = edge === undefined ? '100%' : `${Math.max(0, edge - came.getBoundingClientRect().left)}px`
      const run = slide(came, [{ transform: `translateX(${from})` }, { transform: 'none' }])
      run.onfinish = run.oncancel = () => { delete app.dataset['columnComes'] }
    } else if (went && at && !columns().length) {
      // React is done with it: what goes out is the picture of it.
      went.dataset['leaves'] = ''
      went.inert = true
      went.setAttribute('aria-hidden', 'true')
      Object.assign(went.style, { position: 'absolute', left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px`, margin: '0' })
      const places = [went, ...went.querySelectorAll('*')].map((el) => [el, scrolled.get(el)] as const).filter(([, top]) => top)
      app.append(went)
      for (const [el, top] of places) el.scrollTop = top!
      ghost = went
      goesFromHere(() => {
        const run = slide(went, [{ transform: 'none' }, { transform: 'translateX(100%)' }])
        run.onfinish = run.oncancel = () => { if (ghost === went) clear() }
      })
    }
  })
  changes.observe(app, { childList: true })
  return () => {
    changes.disconnect()
    sizes.disconnect()
    unlisten()
    clear()
  }
}
