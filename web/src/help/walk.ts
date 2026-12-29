// A walkthrough on the real app: which one runs, and at what step. It points and waits; it never presses, writes or sends.

import { useSyncExternalStore } from 'react'
import type { Found } from '../../../src/help/topics.ts'
import type { At, Walk } from './walks.ts'

/** The thread it goes by, and that one's channel (walks.ts, `{id}` and `{in}`). */
export type Goes = { id: string; in: string }
export type Running = { topic: Found; walk: Walk; step: number; goes: Goes; /** What he came for, once this is done. */ then?: Found }
let running: Running | null = null
const listeners = new Set<() => void>()
export function setWalk(next: Running | null) {
  running = next
  for (const hear of listeners) hear()
}
/** What the app does for a walkthrough: opens a chat, and shows a phone's list. And the chat he was in last. */
export const here: { open: (id: string) => void; list: () => void; last: string } = { open: () => {}, list: () => {}, last: '' }

export const useWalk = () => useSyncExternalStore((hear) => (listeners.add(hear), () => void listeners.delete(hear)), () => running)

const nameOf = (el: HTMLElement) => (el.getAttribute('aria-label') ?? '').trim()
const wordsOf = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
// Drawn, and not on its way out or in a pane that lies under another (pane-rest.ts).
const stands = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest('[data-covered], [inert], [data-gone=true], [data-leaving], .help-stage')

/** Something else lies over its middle: a page over the list it came from. */
const under = (el: HTMLElement) => {
  const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return top !== null && !el.contains(top) && !top.contains(el) && !top.closest('.walk-card')
}

/** The control a step means, as it stands on the screen now. */
export function findAt(at: At, goes: Goes): HTMLElement | undefined {
  for (const one of [at].flat()) {
    const [css, name] = one.replace('{id}', goes.id).replace('{in}', goes.in).split('|') as [string, string?]
    if (!css) continue
    const all = [...document.querySelectorAll<HTMLElement>(css)].filter(stands)
    const exact = name === undefined ? all : all.filter((e) => nameOf(e) === name || wordsOf(e) === name)
    const some = exact.length || name === undefined ? exact : all.filter((e) => nameOf(e).startsWith(name) || wordsOf(e).startsWith(name))
    if (some.length) return some.length > 1 ? some.find((e) => !under(e)) ?? some[0] : some[0]
  }
  return undefined
}
