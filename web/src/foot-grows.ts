// What comes into the foot of a chat (the offer to save a secret, a notice, the reply bar, files) or goes from it moves the
// chat by its height. The box grows by it over the time a new message glides in, and the chat, kept at its end, goes up in step
// with it: nothing stands there at once and pushes. One place for all of them; what is new in the foot has it too.
import { reducedMotion } from './motion.ts'
import { TAP_GLIDE } from './text.ts'

/** What he calls up himself is there almost at once; he can type from its first frame on. */
const OWN = '.reply-bar, .upload-row, .slash-command', OWN_MS = 150
/** The box itself, what opens over the chat and takes no room, and what has a movement of its own. */
const APART = '.composer, .palette, .attach-sheet, .selection-dock, .status-line'
const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'

/** `glides`: whether he is at the chat's end and looks on. Elsewhere all of it is there, or gone, at once. `placed`: the box
 *  is as tall as it was, but may have been measured without what went: the chat, which had more room then, is a little short
 *  of its end, and no size it could be told of has changed. */
export function footGrows(foot: HTMLElement, glides: () => boolean, placed: () => void): () => void {
  const running = new Set<Animation>()
  const run = (el: Element, frames: Keyframe[], own: boolean) => {
    const a = el.animate(frames, { duration: own ? OWN_MS : TAP_GLIDE.ms, easing: EASE })
    running.add(a)
    a.onfinish = a.oncancel = () => running.delete(a)
  }
  // The height of all but the words he writes: the box grows with those at once, as he types.
  const bars = () => foot.offsetHeight - (foot.querySelector<HTMLElement>('.composer textarea')?.offsetHeight ?? 0)
  let stood = bars()
  const sizes = new ResizeObserver(() => { stood = bars() })
  sizes.observe(foot)
  const counts = (n: Node): n is HTMLElement => n instanceof HTMLElement && !n.matches(APART)
  const changes = new MutationObserver((records) => {
    let came: HTMLElement[] = [], gone: HTMLElement[] = [], from: Element | null = null
    for (const r of records) {
      const box = r.target as Element
      if (r.type === 'attributes') {
        // The last files have gone from their strip.
        if (box.matches('.upload-row.going')) { gone.push(box as HTMLElement); from = box.parentElement }
        continue
      }
      if (!box.matches('.footer, .composer-box')) continue
      came.push(...[...r.addedNodes].filter(counts))
      for (const n of [...r.removedNodes].filter(counts)) if (!n.matches('.going')) { gone.push(n); from = box }
    }
    came = came.filter((el) => el.isConnected && el.offsetHeight && getComputedStyle(el).position !== 'absolute' && getComputedStyle(el).position !== 'fixed')
    gone = gone.filter((el) => !came.includes(el))
    for (const el of came) if (el.matches('.upload-row')) changes.observe(el, { attributes: true, attributeFilter: ['class'] })
    const less = stood - bars()
    // One in the place of another: only what stands there changes.
    if (Boolean(came.length) === Boolean(gone.length) || reducedMotion() || !glides()) return
    for (const el of came) {
      const own = el.matches(OWN)
      // The strip of files has nothing behind it: it stands there, and the chat makes room.
      if (el.matches('.upload-row')) run(el, [{ marginTop: `${-el.offsetHeight}px` }, {}], own)
      else run(el, [{ height: '0px', minHeight: '0px', paddingBlock: '0px', borderBlockWidth: '0px', overflow: 'clip', opacity: 0 }, { height: `${el.offsetHeight}px`, overflow: 'clip', opacity: 1 }], own)
    }
    const box = from && (from.matches('.composer-box') ? from.querySelector<HTMLElement>(':scope > .composer') : from as HTMLElement)
    if (gone.length && box && less >= 1) {
      const side = from!.matches('.composer-box') ? 'marginTop' : 'paddingTop', all = `${parseFloat(getComputedStyle(box)[side]) + less}px`
      // WebKit lays a move's first frame out only as it draws: until then the room is there by itself.
      box.style[side] = all
      run(box, [{ [side]: all }, {}], gone.every((el) => el.matches(OWN)))
      requestAnimationFrame(() => { box.style[side] = '' })
    }
    placed()
  })
  changes.observe(foot, { childList: true, subtree: true })
  // A notice stands over the box, and the chat ends above it (notices.tsx): that room comes and goes the same way.
  const room = () => parseFloat(foot.style.getPropertyValue('--notice-keep')) || 0
  let kept = room()
  const notices = new MutationObserver(() => {
    const was = kept, dock = foot.querySelector<HTMLElement>(':scope > .jump-dock.bottom')
    kept = room()
    if (kept === was || !dock || reducedMotion() || !glides()) return
    dock.style.marginBottom = `${was}px`
    run(dock, [{ marginBottom: `${was}px` }, {}], false)
    requestAnimationFrame(() => { dock.style.marginBottom = '' })
    placed()
  })
  notices.observe(foot, { attributes: true, attributeFilter: ['style'] })
  // A button in it that is still on its way stays under the finger that has come down on it.
  let held: Animation[] = []
  const hold = () => { held = [...running]; for (const a of held) a.pause() }
  const free = () => { const of = held; held = []; setTimeout(() => { for (const a of of) if (running.has(a)) a.play() }) }
  const doc = foot.ownerDocument
  foot.addEventListener('pointerdown', hold, true)
  doc.addEventListener('pointerup', free, true)
  doc.addEventListener('pointercancel', free, true)
  return () => {
    changes.disconnect()
    notices.disconnect()
    sizes.disconnect()
    foot.removeEventListener('pointerdown', hold, true)
    doc.removeEventListener('pointerup', free, true)
    doc.removeEventListener('pointercancel', free, true)
    for (const a of [...running]) a.cancel()
  }
}
