// On a phone one pane covers the other: the list over a chat, or a chat over the list. The covered
// one is hidden from reading (aria-hidden), and Tab, from a keyboard on the phone, never stops in it
// either: it goes round the pane in front.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Where each Tab (or Shift+Tab) lands, as the pane it is in, until focus comes back to where it began.
// 'body' is focus gone out of the page past either end, as the browser does anywhere; 'skip' the
// skip link before both panes.
const walk = async (p: Page, key: string) => {
  await p.evaluate(() => document.activeElement?.setAttribute('data-walk-start', ''))
  const seen: string[] = []
  for (let i = 0; i < 120; i++) {
    await p.keyboard.press(key)
    const [where, back] = await p.evaluate(() => {
      const el = document.activeElement
      const pane = el?.closest('.app > .sidebar') ? 'list' : el?.closest('.app > section') ? 'chat' : el === document.body ? 'body' : el?.matches('.skip-link') ? 'skip' : `other ${el?.className}`
      return [`${pane}${el?.closest('[aria-hidden="true"]') ? ' hidden' : ''}`, Boolean(el?.hasAttribute('data-walk-start'))] as const
    })
    seen.push(where)
    if (back) break
  }
  await p.evaluate(() => document.querySelector('[data-walk-start]')?.removeAttribute('data-walk-start'))
  return seen
}

// Points over the whole screen, 24 px apart, that a tap there would reach in `pane`.
const touched = (p: Page, pane: string) => p.evaluate((pane) => {
  const covered = document.querySelector(pane)!, hits: number[][] = []
  for (let y = 4; y < innerHeight; y += 24) for (let x = 4; x < innerWidth; x += 24) if (covered.contains(document.elementFromPoint(x, y))) hits.push([x, y])
  return hits
}, pane)

test.skipIf(!behaviour)('phone: Tab goes round the pane in front and never into the one it covers, and no tap reaches it', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer textarea').waitFor()
    // The list over the chat.
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await expect.poll(() => p.evaluate(() => document.querySelector('.app > section')!.getAttribute('aria-hidden'))).toBe('true')
    // A tap cannot reach it either, once the list is in place.
    await expect.poll(() => touched(p, '.app > section')).toEqual([])
    await p.locator('.app > .sidebar .channel.active').first().focus()
    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = await walk(p, key)
      expect([key, seen.filter((w) => !['list', 'body', 'skip'].includes(w))]).toEqual([key, []])
    }
    // The chat over the list.
    await p.locator('.app > .sidebar .channel.active').first().click()
    await expect.poll(() => p.evaluate(() => document.querySelector('.app > .sidebar')!.getAttribute('aria-hidden'))).toBe('true')
    await expect.poll(() => touched(p, '.app > .sidebar')).toEqual([])
    await p.locator('.composer textarea').focus()
    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = await walk(p, key)
      expect([key, seen.filter((w) => !['chat', 'body', 'skip'].includes(w))]).toEqual([key, []])
    }
  } finally { await p.context().close() }
}, 90_000)
