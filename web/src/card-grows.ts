// What a box says may change while it stands (a dialog, a popout, a group of Settings): a list or an answer arrives, a form
// opens in it, a failure takes something away. The box goes to its new height in the time a new message glides in, as the
// foot of a chat does (foot-grows.ts), and what stands below it goes with it. In one frame it all leaped. A row that comes
// and goes by itself: Fold.tsx.
import { useCallback } from 'react'
import { byTheClock, reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { GLIDE, isOne, movesIn } from './rows-glide.ts'
import { outOfSight, putRight, scrollerOf } from './scroller.ts'

/** The same as a ref, for a box that comes and goes. */
export const useGrows = <T extends HTMLElement>(placed?: (box: HTMLElement) => void) => useCallback((box: T | null) => (box ? cardGrows(box, placed) : undefined), [placed])

const comesIn = (card: HTMLElement) => card.getAnimations().some((a) => a instanceof CSSAnimation && a.playState === 'running' && (a.effect as KeyframeEffect).getKeyframes().some((k) => 'translate' in k || /translate/.test(String(k['transform']))))

/** The boxes that grow, each with a way to have it take now what has changed in it. One in another goes first, and `again` with it as that
 *  one sets out anew on its way: both by one clock. */
const boxes = new Map<HTMLElement, (again: boolean) => void>()

/** Where a part stands in the box it is in, by the layout: once the card has come (`to`), and where he saw it as that set out (`from`). */
type Place = { box: HTMLElement; scrolled: number; from: number; to: number }
type Places = Map<HTMLElement, Place>
/** So many parts of a card are looked at, the outermost first. */
const MOST = 200
const topIn = (el: HTMLElement, box: HTMLElement) => el.offsetTop - (el.offsetParent === box ? 0 : box.offsetTop)

/** Where all in `card` stands. Another box in it that grows moves its parts itself, and a list its rows (rows-glide.ts). */
function placesIn(card: HTMLElement) {
  const places: Places = new Map(), all = [card]
  const each = (box: HTMLElement, parts: HTMLCollection) => {
    for (const el of parts) {
      if (all.length > MOST) return
      if (!(el instanceof HTMLElement)) continue
      // None of its own: it is only its parts, is not drawn, or stands on the screen by itself.
      if (!el.offsetParent) { if (getComputedStyle(el).display === 'contents') each(box, el.children); continue }
      const to = topIn(el, box)
      places.set(el, { box, scrolled: box.scrollTop, from: to, to })
      all.push(el)
    }
  }
  for (const box of all) if ((box === card || !(boxes.has(box) || isOne(box))) && !movesIn(box)) each(box, box.children)
  return places
}

/** The card stands as it sets out: what stands elsewhere in it than he saw it (`was`, `gone`: so much of that way was over) goes to its place
 *  from there, and what is new under that shows as far as it has gone. */
function partsGo(card: HTMLElement, places: Places, was: Places, gone: number) {
  const all = [...places], ways = new Map<HTMLElement, number>(), cuts = new Map<HTMLElement, number>()
  // What holds an open sheet stays: it would take that along, and clip it.
  const open = [...card.querySelectorAll('.sheet-layer')], stays = (el: HTMLElement) => open.some((sheet) => el.contains(sheet))
  for (const [el, at] of all) {
    const old = was.get(el)
    at.from = topIn(el, at.box)
    at.scrolled = at.box.scrollTop
    const by = old?.box === at.box && old.scrolled === at.scrolled ? old.from + (old.to - old.from) * gone - at.from : 0
    // (Whole pixels are told: by one it is off for nothing.)
    if (Math.abs(by) <= 1 || stays(el)) continue
    // Farther out of his sight than that it does not come into it on the way.
    const { top, bottom } = el.getBoundingClientRect(), { position, display } = getComputedStyle(el)
    if (top > 2 * innerHeight || bottom < -innerHeight || /absolute|fixed/.test(position) || display === 'inline') continue
    at.from += by
    ways.set(el, by)
  }
  for (const [i, [el, at]] of all.entries()) {
    const by = ways.get(el) ?? 0, top = at.from - by
    // `under`: the top of the one right under `over`. The room between the two is kept.
    for (let n = i - 1, under = top; by < 0 && n >= 0; n--) {
      const [over, its] = all[n]!, way = ways.get(over) ?? 0, foot = its.from - way + over.offsetHeight, cut = foot + way - at.from
      if (its.box !== at.box || way === by) break
      // (Not over that one, but beside it.)
      if (foot > top + 1) continue
      if (cut <= 1) break
      if (!stays(over)) cuts.set(over, Math.max(cuts.get(over) ?? 0, cut + Math.max(0, under - foot)))
      under = its.from - way
    }
  }
  return [
    ...[...ways].map(([el, by]) => el.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], GLIDE)),
    ...[...cuts].map(([el, cut]) => el.animate([{ clipPath: `inset(-9px -9px ${cut}px)` }, { clipPath: 'inset(-9px -9px 0)' }], GLIDE)),
  ]
}

/** `placed`: each time its content changed, once the box has the height it is drawn with. `was`: the height it goes on from,
 *  where another box stood until now. */
export function cardGrows(card: HTMLElement, placed?: (card: HTMLElement) => void, was = card.offsetHeight): () => void {
  // What is kept free under it can change with what it holds, and moves what stands below as its height does.
  const free = () => parseFloat(getComputedStyle(card).marginBottom) || 0
  let stood = was, apart = free(), run: Animation | null = null, held = 0
  // The way it is on: its height and what is kept free under it, at both ends.
  let highs: number[] = [], frees: number[] = []
  // With its height goes what stands elsewhere in it now: it had moved at once, and the card came after it.
  let parts: Animation[] = [], places: Places = new Map(), noted = 0
  // The window's size, the keyboard, a field that grows with his words: the card has those at once.
  const rests = () => { if (!run) { stood = card.offsetHeight; apart = free() } }
  // Where he sees its parts: looked at with the picture in which anything in it may have moved, once it is on its way no more.
  const note = () => {
    cancelAnimationFrame(noted)
    noted = requestAnimationFrame(() => {
      const moves = run !== null || led() || card.querySelector('[data-grows]') !== null
      if (!run) places = moves ? new Map() : placesIn(card)
      if (moves) note()
    })
  }
  const sizes = new ResizeObserver(() => { rests(); note() })
  sizes.observe(card)
  const heard = new AbortController(), listens = { capture: true, signal: heard.signal }
  let typed = false
  card.addEventListener('input', () => { typed = true; setTimeout(() => { typed = false }) }, listens)
  for (const kind of ['load', 'transitionend']) card.addEventListener(kind, note, listens)
  listen(card, 'scroll', ({ target }) => { for (const at of places.values()) if (at.box === target) at.scrolled = at.box.scrollTop }, { ...listens, passive: true })
  const over = () => { run = null; for (const part of parts) part.cancel(); parts = []; delete card.dataset['grows']; rests() }
  // What folds in it takes the card along by itself, and its height on the way is not the one it goes to.
  const led = () => card.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition && /^(grid-template-rows|padding-bottom)$/.test(a.transitionProperty))
  const changed = () => {
    for (const [box, tell] of boxes) if (box !== card && card.contains(box)) tell(run !== null)
    // So much of its way is over, by the clock. (Its time is up, and the page has not heard of that yet: it has come.) Reckoned, not measured:
    // lower than it was drawn last, the browser would fit the list around it to that.
    const gone = run ? byTheClock([run], () => run!.effect!.getComputedTiming().progress) ?? 1 : 1, on = ([from, to]: number[]) => from! + (to! - from!) * gone
    const had = run ? on(highs) : stood, kept = run ? on(frees) : apart, moving = parts.length > 0
    // Changed twice before it was drawn: measured without the height it was held at, or it stayed there and leapt a frame later.
    if (run) {
      const list = scrollerOf(card)
      run.onfinish = run.oncancel = null; run.cancel(); cancelAnimationFrame(held); card.style.height = card.style.marginBottom = ''
      // Lower for as long as it is measured: at the end of a list that needs its room first, or the browser fits the list to that.
      putRight.get(list)?.(true)
      over()
    }
    // What grows in it is as high meanwhile as it will be.
    const inner = [...card.querySelectorAll<HTMLElement>('[data-grows]')], heights = inner.map((box) => box.style.height)
    for (const box of inner) box.style.setProperty('height', 'auto', 'important')
    const to = card.offsetHeight
    rests()
    // As high as it will be, or nearly: only what is on its way in it goes on.
    const near = Math.abs(to - had) < 1, stays = (near && !moving) || typed || !had || document.hidden || reducedMotion() || led()
    // What of it he does not see is there at once. One that is still coming in from below he sees where it goes.
    const from = stays || near ? to : had + (comesIn(card) ? 0 : outOfSight(card, to - had))
    const goes = stays || (!near && Math.abs(to - from) < 1) ? undefined : placesIn(card), body = card.querySelector<HTMLElement>(':scope > :is(.modal-body, .panel-body)')
    // On the way it is lower than it will be: a bar only where there will be one.
    if (goes) card.dataset['grows'] = body && body.scrollHeight > body.clientHeight ? 'bar' : ''
    for (const [i, box] of inner.entries()) box.style.height = heights[i]!
    if (!goes) return note(), placed?.(card)
    // WebKit lays a move's first frame out only as it draws: until then the new height is there by itself.
    card.style.height = `${from}px`
    // Asked at the height it sets out from: a box that is centred (margin: auto) has as much free there as before.
    frees = [kept, free()]
    const under = Math.abs(frees[0]! - frees[1]!) < 1 ? [{}, {}] : frees.map((px) => ({ marginBottom: `${px}px` }))
    Object.assign(card.style, under[0])
    // (Some of it is above what he sees: the list was put right for that.)
    parts = partsGo(card, goes, near || from === had ? places : new Map(), gone)
    places = goes
    highs = [from, to]
    run = card.animate([{ height: `${from}px`, ...under[0] }, { height: `${to}px`, ...under[1] }], GLIDE)
    run.onfinish = run.oncancel = over
    held = requestAnimationFrame(() => { card.style.height = card.style.marginBottom = '' })
    placed?.(card)
  }
  const hears = (news: MutationRecord[], again = false) => {
    if (again || news.some(({ type }) => type !== 'attributes')) changed()
    else if (news.some(({ target }) => target !== card)) note()
  }
  const changes = new MutationObserver((news) => hears(news))
  changes.observe(card, { attributes: true, childList: true, characterData: true, subtree: true })
  boxes.set(card, (again) => hears(changes.takeRecords(), again && run !== null))
  // And with what stands beside it: the last of a page keeps none free. Told after its own changes.
  const beside = new MutationObserver(rests)
  if (card.parentElement) beside.observe(card.parentElement, { childList: true })
  if (was !== card.offsetHeight) changed()
  note()
  return () => {
    boxes.delete(card)
    changes.disconnect()
    beside.disconnect()
    sizes.disconnect()
    heard.abort()
    cancelAnimationFrame(noted)
    run?.cancel()
  }
}
