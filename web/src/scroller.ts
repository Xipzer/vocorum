// What scrolls a list, for all who hold its rows in place, glide them or bring one back to where it was.

/** It is long enough to scroll. (A box that lets its rows hang out is as tall as they are, and never is.) */
export const scrolls = (el: Element) => el.isConnected && el.scrollHeight > el.clientHeight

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
