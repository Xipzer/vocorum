// His place in a text: the words at the top of the view, and how far into their line the view begins. By words and not by
// pixels: turned, drawn wider, in larger letters or in the next version its agent wrote, the same words stand there again.
// Safari and the apps' web views put nothing right by themselves when a text breaks its lines anew.

import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { ItemPlace } from './item-places.ts'
import { listen } from './perf.ts'

/** `at`: how many letters come before them, of `of`. */
export type WordsAt = { words: string; at: number; of: number; by: number }
const SAID = 60
/** His place is read so often while he moves the text. So long after his last move, what moves it is not he. */
const STILL_MS = 150

type Parts = { nodes: Text[]; starts: number[]; of: number }
/** Read once: a long text in its colours has a hundred thousand parts. Forgotten when something in it changes. */
const texts = new WeakMap<Element, Parts>()
function textOf(el: Element): Parts {
  const was = texts.get(el)
  if (was) return was
  const nodes: Text[] = [], starts: number[] = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let of = 0
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) if (node.length) { nodes.push(node); starts.push(of); of += node.length }
  const text = { nodes, starts, of }
  texts.set(el, text)
  return text
}
// Made at its first use: this file is read where there is no page too.
let range: Range | undefined
const letter = () => (range ??= document.createRange())
const boxOf = (node: Text, at: number) => {
  letter().setStart(node, at)
  letter().setEnd(node, Math.min(at + 1, node.length))
  return letter().getBoundingClientRect()
}
/** The first in `count` that `is`: those after it are too. */
const first = (count: number, is: (i: number) => boolean) => {
  let lo = 0, hi = count
  while (lo < hi) { const mid = (lo + hi) >> 1; if (is(mid)) hi = mid; else lo = mid + 1 }
  return lo
}

/** The words at the top of `el`; none at its very top, where he keeps the top. */
export function wordsAt(el: HTMLElement): WordsAt | undefined {
  if (el.scrollTop <= 0) return
  const { nodes, starts, of } = textOf(el), top = el.getBoundingClientRect().top + 1
  // A text with no box (the space between two blocks) stands where the next one with a box does.
  const drawn = (i: number) => { for (; i < nodes.length; i++) { letter().selectNodeContents(nodes[i]!); const box = letter().getBoundingClientRect(); if (box.height) return box } return null }
  let n = first(nodes.length, (i) => (drawn(i)?.bottom ?? Infinity) > top)
  while (n < nodes.length) { letter().selectNodeContents(nodes[n]!); if (letter().getBoundingClientRect().height) break; n++ }
  const node = nodes[n]
  if (!node) return
  const at = first(node.length - 1, (i) => boxOf(node, i).bottom > top)
  let words = node.data.slice(at, at + SAID)
  for (let i = n + 1; words.length < SAID && i < nodes.length; i++) words += nodes[i]!.data.slice(0, SAID - words.length)
  return { words, at: starts[n]! + at, of, by: Math.round(top - 1 - boxOf(node, at).top) }
}

/** Where `el` has to be scrolled for them to stand there again. */
export function topOf(el: HTMLElement, { words, at, of, by }: WordsAt): number | null {
  const text = textOf(el)
  if (!text.nodes.length) return null
  const all = text.nodes.map((node) => node.data).join('')
  // The nearest place that says the same; with the words themselves rewritten, fewer of them, and then the same share of the text.
  const near = (said: string) => {
    if (!said.trim()) return -1
    const guess = Math.min(all.length, all.length === of ? at : Math.round(at / of * all.length))
    const before = all.lastIndexOf(said, guess), after = all.indexOf(said, guess)
    return before < 0 || (after >= 0 && after - guess < guess - before) ? after : before
  }
  let to = all.startsWith(words, at) ? at : near(words)
  if (to < 0) to = near(words.slice(0, SAID / 3))
  if (to < 0) to = Math.round(at / of * all.length)
  const n = Math.max(0, first(text.starts.length, (i) => text.starts[i]! > to) - 1), node = text.nodes[n]!
  const box = boxOf(node, Math.min(to - text.starts[n]!, node.length - 1))
  return box.height ? el.scrollTop + box.top - el.getBoundingClientRect().top + by : null
}

/** Keeps his place in the text drawn in `scroller`. `shown`: which text that is, null while there is none. */
export function useWordsPlace(scroller: RefObject<HTMLElement | null>, place: ItemPlace, shown: string | null) {
  const note = useRef<(() => void) | null>(null), drawn = useRef(shown)
  // Each version he read has its own place while this is open. One he has not read opens where he was in the other.
  const own = useRef(new Map<string, WordsAt | undefined>())
  // The view still holds the text that goes: his place is taken before the next one empties it.
  if (drawn.current !== shown) { note.current?.(); note.current = null; drawn.current = shown }
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || shown === null) return
    let at = own.current.has(shown) ? own.current.get(shown) : place.read<WordsAt>('words'), timer = 0, moved = -Infinity, width = el.clientWidth, height = el.clientHeight, set = -1, known = el.scrollTop
    const put = () => {
      const top = at ? topOf(el, at) : null
      if (top === null) return
      if (Math.abs(top - el.scrollTop) >= 1) el.scrollTop = top
      // Also when it stands there already: the browser holds a view at another width too, and tells of that as of a move of his.
      set = known = el.scrollTop
    }
    const read = () => {
      known = el.scrollTop
      place.write('words', at = wordsAt(el))
      own.current.set(shown, at)
    }
    // A move can be told of a frame late: what is kept is where the text is as it goes.
    const take = note.current = () => {
      const waited = timer
      window.clearTimeout(timer)
      timer = 0
      // At a size not heard of yet it is not where he left it.
      if (el.clientWidth === width && el.clientHeight === height && (waited || el.scrollTop !== known)) read()
    }
    const changes = new MutationObserver(() => texts.delete(el))
    changes.observe(el, { childList: true, subtree: true, characterData: true })
    texts.delete(el)
    put()
    own.current.set(shown, at)
    const off = listen(el, 'scroll', () => {
      // What it was moved to here is no move of his. Nor is what a new width did to it, before that is heard of.
      if (el.scrollTop === set || el.clientWidth !== width) return
      set = -1
      moved = performance.now()
      if (timer) return
      read()
      timer = window.setTimeout(take, STILL_MS)
    }, { passive: true })
    // What stands above him broke its lines anew, or came late; or the view had no height of its own yet, and nothing to
    // scroll. Not while he moves it himself.
    const sizes = new ResizeObserver(() => {
      const turned = el.clientWidth !== width
      width = el.clientWidth
      height = el.clientHeight
      if (!width || !el.clientHeight || (!turned && performance.now() - moved < STILL_MS)) return
      if (turned && timer) { window.clearTimeout(timer); timer = 0 }
      put()
    })
    for (const one of [el, ...el.children]) sizes.observe(one)
    return () => {
      // Taken already where another text is drawn: the view is empty by now.
      if (note.current === take) take()
      note.current = null
      off()
      sizes.disconnect()
      changes.disconnect()
    }
  }, [scroller, place, shown])
}
