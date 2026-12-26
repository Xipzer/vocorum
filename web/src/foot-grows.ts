// What comes into the foot of a chat (the offer to save a secret, a notice, the reply bar, files) or goes from it moves the
// chat by its height. The box grows by it over the time a new message glides in, and the chat, kept at its end, goes up in step
// with it: nothing stands there at once and pushes. The same when one thing there turns into another (an offer into its form),
// in its place or in the place of another: from height to height. One place for all of them; what is new in the foot has it too.
import { reducedMotion } from './motion.ts'
import { TAP_GLIDE } from './text.ts'

/** What he calls up himself is there almost at once; he can type from its first frame on. */
const OWN = '.reply-bar, .upload-row, .upload-tiles, .slash-command', OWN_MS = 150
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
    return a
  }
  // The height of all but the words he writes: the box grows with those at once, as he types.
  const bars = () => [...foot.querySelectorAll<HTMLElement>('.composer textarea')].reduce((left, el) => left - el.offsetHeight, foot.offsetHeight)
  const counts = (n: Node): n is HTMLElement => n instanceof HTMLElement && !n.matches(APART)
  // As last drawn: all of it, and each bar by itself.
  let stood = 0, high = 0, tall = new Map<Element, number>()
  const note = () => {
    high = foot.offsetHeight
    stood = bars()
    tall = new Map([...foot.querySelectorAll(':scope > .footer > *, .composer-box > *')].filter(counts).map((el) => [el, el.offsetHeight]))
  }
  note()
  const sizes = new ResizeObserver(note)
  sizes.observe(foot)
  // What he did in it that it changes for: over as soon as the page has drawn the answer to it.
  let did: 'click' | 'input' | null = null
  // Files he picks are an input too, but nothing he writes: their strip comes in as any other bar.
  const does = (e: Event) => { if (e.type === 'input' && (e.target as Element).matches('[type=file]')) return; did = e.type as 'click' | 'input'; setTimeout(() => { did = null }) }
  foot.addEventListener('click', does, true)
  foot.addEventListener('input', does, true)
  // What moves a bar's own height now.
  const turns = new WeakMap<HTMLElement, Animation>()
  /** From the height it stands at, also on its way to another, to the one it has now. `said`: with words he must read at once,
   *  which stand there whole while the chat makes room. */
  const turn = (el: HTMLElement, from: number, own: boolean, said = false) => {
    const before = turns.get(el), now = getComputedStyle(el)
    // One that is still coming is as far in as it is, in its look too.
    const look = { opacity: now.opacity, paddingTop: now.paddingTop, paddingBottom: now.paddingBottom }
    if (before) { running.delete(before); before.cancel() }
    el.style.height = el.style.marginTop = ''
    const to = el.offsetHeight, more = to - from
    if (Math.abs(more) < 1) return
    // WebKit lays a move's first frame out only as it draws: until then the new height is there by itself.
    if (said && more > 0) {
      const start = `${parseFloat(getComputedStyle(el).marginTop) - more}px`
      el.style.marginTop = start
      turns.set(el, run(el, [{ marginTop: start }, {}], own))
    } else {
      el.style.height = `${from}px`
      turns.set(el, run(el, [{ ...look, height: `${from}px`, minHeight: '0px', overflow: 'clip' }, { height: `${to}px`, minHeight: '0px', overflow: 'clip' }], own))
    }
    requestAnimationFrame(() => { el.style.height = el.style.marginTop = '' })
  }
  // What stands over the box, and the chat with it, goes from the height the foot had to the one it has.
  const lift = (from: number, to: number) => {
    const dock = foot.querySelector<HTMLElement>(':scope > .jump-dock.bottom')
    if (!dock || Math.abs(to - from) < 1) return
    const base = room(), start = `${base + from - to}px`
    dock.style.marginBottom = start
    run(dock, [{ marginBottom: start }, {}], false)
    requestAnimationFrame(() => { dock.style.marginBottom = '' })
    placed()
  }
  const changes = new MutationObserver((records) => {
    // The bar of picked messages takes the place of the whole foot, or gives it back. The rows go by themselves then (Chat.tsx),
    // and with them what stands over the box.
    if (records.some((r) => r.target === foot && [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof Element && n.matches('.selection-dock')))) {
      const dock = foot.querySelector(':scope > .jump-dock.bottom'), by = foot.offsetHeight - high
      if (dock && Math.abs(by) >= 1 && !reducedMotion() && glides()) run(dock, [{ translate: `0 ${by}px` }, { translate: '0 0' }], false)
      return
    }
    let came: HTMLElement[] = [], gone: HTMLElement[] = [], from: Element | null = null
    const turned = new Map<HTMLElement, boolean>()
    for (const r of records) {
      const box = r.target as Element
      if (r.type === 'attributes') {
        // The last files have gone from their strip.
        if (box.matches('.upload-row.going')) { gone.push(box as HTMLElement); from = box.parentElement }
        continue
      }
      if (!box.matches('.footer, .composer-box')) {
        const bar = box.closest<HTMLElement>('.composer-box > *, .footer > :not(.composer-box)')
        if (bar && counts(bar) && !bar.matches('.upload-row')) turned.set(bar, turned.get(bar) || [...r.addedNodes].some((n) => n instanceof Element && n.matches('[role=alert], [role=status]')))
        continue
      }
      came.push(...[...r.addedNodes].filter(counts))
      for (const n of [...r.removedNodes].filter(counts)) if (!n.matches('.going')) { gone.push(n); from = box }
    }
    const stands = (el: HTMLElement) => el.isConnected && el.offsetHeight > 0 && !/absolute|fixed/.test(getComputedStyle(el).position)
    came = came.filter(stands)
    gone = gone.filter((el) => !came.includes(el))
    for (const el of came) if (el.matches('.upload-row')) changes.observe(el, { attributes: true, attributeFilter: ['class'] })
    // One he writes in is as tall as his words at once, as the box is.
    if (did === 'input' || !came.length && !gone.length && !turned.size || reducedMotion() || !glides()) return
    // One that has just come is not among those drawn yet, but on its way.
    for (const [bar, said] of turned) if (!came.includes(bar) && bar.isConnected && !/absolute|fixed/.test(getComputedStyle(bar).position)) turn(bar, tall.get(bar) ?? bar.offsetHeight, did === 'click', said)
    const less = stood - bars()
    // One in the place of another: from the height of what stood there.
    if (came.length && gone.length) {
      const now = came.at(-1)!
      if (came.length === 1 && Math.abs(less) >= 1 && now.offsetHeight + less > 0) turn(now, now.offsetHeight + less, did === 'click' || now.matches(OWN), now.matches('[role=alert], [role=status]'))
      return placed()
    }
    for (const el of came) {
      const own = el.matches(OWN)
      // The strip of files has nothing behind it: it stands there, and the chat makes room.
      if (el.matches('.upload-row')) run(el, [{ marginTop: `${-el.offsetHeight}px` }, {}], own)
      else {
        // It takes no room in its first frame: not that of its margins either, nor less than none.
        const { marginTop, marginBottom } = getComputedStyle(el), top = parseFloat(marginTop)
        const beside = came.length === 1 && !turned.size ? -less - el.offsetHeight : top + parseFloat(marginBottom)
        turns.set(el, run(el, [{ height: '0px', minHeight: '0px', marginTop: `${top - beside}px`, paddingBlock: '0px', borderBlockWidth: '0px', overflow: 'clip', opacity: 0 }, { height: `${el.offsetHeight}px`, marginTop, overflow: 'clip', opacity: 1 }], own))
      }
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
  const room = () => parseFloat(foot.style.getPropertyValue('--notice-keep')) || 0
  let kept = room()
  changes.observe(foot, { childList: true, subtree: true })
  // A notice stands over the box, and the chat ends above it (notices.tsx): that room comes and goes the same way.
  const notices = new MutationObserver(() => {
    const was = kept
    kept = room()
    if (kept !== was && !reducedMotion() && glides()) lift(was, kept)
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
    foot.removeEventListener('click', does, true)
    foot.removeEventListener('input', does, true)
    foot.removeEventListener('pointerdown', hold, true)
    doc.removeEventListener('pointerup', free, true)
    doc.removeEventListener('pointercancel', free, true)
    for (const a of [...running]) a.cancel()
  }
}
