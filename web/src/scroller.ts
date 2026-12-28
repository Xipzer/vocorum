// What scrolls a list, for all who hold its rows in place, glide them or bring one back to where it was.

/** On an iPhone and an iPad every list gives a little under the finger, also one that fits (69-gives.css): it is this much
 *  taller than its box then. That is nothing to scroll, and a list that has come to rest on it stands at its top. */
export const GIVE = 1
/** How far the list goes, without what it only gives. */
export const roomIn = (el: Element) => { const room = el.scrollHeight - el.clientHeight; return room > GIVE ? room : 0 }
const under = new WeakMap<Element, number>()
/** How tall a list is, and all that is in it, without what it is drawn on by (below). */
export const paneOf = (el: Element) => el.clientHeight - drawnOn(el)
export const contentOf = (el: Element) => el.scrollHeight - drawnOn(el)
export const drawnOn = (el: Element) => under.get(el) ?? 0
/** A chat's list is drawn on, by `px`, under what comes up over its foot, for as long as that is on its way there
 *  (foot-grows.ts): its end and his place in it stay what they are. */
export function drawOn(el: HTMLElement, px: number) {
  const had = drawnOn(el)
  if (px === had) return
  const room = parseFloat(getComputedStyle(el).paddingBottom) - had
  under.set(el, px)
  el.style.marginBottom = px ? `calc(var(--kb-spacer, 0px) - ${px}px)` : ''
  el.style.paddingBottom = px ? `${room + px}px` : ''
}
/** It has been scrolled off its top. */
export const offTop = (el: Element) => el.scrollTop > GIVE

/** It is long enough to scroll. (A box that lets its rows hang out is as tall as they are, and never is.) */
export const scrolls = (el: Element) => el.isConnected && roomIn(el) > 0

/** What scrolls a list: itself, or a box around it (a phone's drawer scrolls its panel whole, a chat's own page all its parts).
 *  While nothing is long enough to scroll, the nearest that would. */
export function scrollerOf(list: HTMLElement): HTMLElement {
  let would: HTMLElement | undefined
  for (let el: HTMLElement | null = list; el; el = el.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(el).overflowY)) continue
    if (scrolls(el)) return el
    would ??= el
  }
  return would ?? list
}

/** Where a held list stood for him as something in it changed, before it was put right for that (scroll-anchor.ts). His own scroll is in it,
 *  whose event may be still to come: it moved nothing in the list. */
export const stoodAt = new WeakMap<Element, number>()

const word = () => {
  const told = new Set<(el: Element) => void>()
  return [(f: (el: Element) => void) => { told.add(f); return () => void told.delete(f) }, (el: Element) => { for (const f of told) f(el) }] as const
}
/** `f` hears when a list was put somewhere else with nothing in it changed: its rows stand elsewhere in it, and he sees them where they were. */
export const [onPlaced, placed] = word()
/** `f` hears when something in a held box has changed, and what he sees was put right for it: a list in that box can stand elsewhere in it. */
export const [onChanged, changedIn] = word()
