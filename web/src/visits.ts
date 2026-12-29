// The chats he was in last, and how well a name fits what he types: for every list he picks a chat from.

import { type Called, fit, nearly } from '../../src/finder.ts'
import { asTyped } from '../../src/letters.ts'
import { navigationViewer } from './navigation-viewer.ts'
import { store } from './store.ts'

const recentKey = () => `recent-channels:${navigationViewer(store.data.state)}`

export function rememberVisit(id: string) {
  const list = [id, ...recentVisits().filter(x => x !== id)].slice(0, 30)
  localStorage.setItem(recentKey(), JSON.stringify(list))
}

export const recentVisits = (): string[] => JSON.parse(localStorage.getItem(recentKey()) ?? '[]')

// Higher is better: how well the name fits (finder.ts), then near it: the first letters of its words ("vct") or letters
// left out ("vcrum"), close together. Nearly every long title has any word's letters somewhere.
export const FITS = 35
export function score(it: string | Called, typed: string, guess = false) {
  const called = typeof it === 'string' ? { names: [it] } : it, n = fit(typed, called)
  if (n) return n
  const near = guess ? nearly(typed, called) : 0, q = asTyped(typed).trim()
  if (near > 20 || !q) return near
  const t = asTyped(called.names[0] ?? ''), words = t.split(/[\s\-_/·]+/)
  return inOrder(words.map((word) => word[0] ?? '').join(''), q) || inOrder(t, q) ? 20 : near
}
function inOrder(t: string, q: string) {
  for (let from = t.indexOf(q[0]!); from >= 0; from = t.indexOf(q[0]!, from + 1)) {
    for (let i = 0, k = from; k < t.length && k < from + q.length * 2; k++) if (t[k] === q[i] && ++i === q.length) return true
  }
  return false
}
