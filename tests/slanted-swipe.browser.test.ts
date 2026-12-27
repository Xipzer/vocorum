// A slanted swipe, more sideways than up, leaves an iPhone's list gliding as any other stroke does: the system goes on
// with its own offset. A page that lands under that glide loses its place, and what that looks like asks for the next.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const list = (p: Page) => p.locator('.app > .chat .chat-history')
const open = async (name: string, wait: number, lines = 3, settle = 2500) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < 400; i++) await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill${lines > 1 ? '\nWind from the west, the outer gate is open.\nThe tide turns at six.' : ''}`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
  const asked: string[] = []
  await p.route(/\/messages\?.*before=/, async (r) => {
    asked.push(r.request().url())
    await new Promise((d) => setTimeout(d, wait))
    await r.continue().catch(() => {})
  })
  await f.go(p, `#/c/${thread.id}`)
  await list(p).locator('.message').last().waitFor()
  await p.waitForTimeout(settle)
  // Each change of the rows and of the outlines above them, with whether the list moved or a finger lay on it then.
  await list(p).evaluate((el) => {
    const w = window as unknown as { __put: string[]; __down?: boolean; __coast?: { moving: boolean } }
    w.__put = []
    const first = () => el.querySelector('[id^="m-"]')?.id + (el.querySelector('.history-skeleton') ? ' outlines' : '')
    let was = first()
    new MutationObserver(() => { const now = first(); if (now !== was) w.__put.push(w.__down ? 'finger' : w.__coast?.moving ? 'glide' : 'rest'); was = now }).observe(el, { childList: true, subtree: true })
  })
  return { p, asked }
}
const put = (p: Page) => p.evaluate(() => (window as unknown as { __put: string[] }).__put)
/** The row he looks at, from the list's foot: that is what stays as the pane makes room for a line at the box. */
const seen = (p: Page) => list(p).evaluate((el) => {
  const { top, bottom } = el.getBoundingClientRect(), row = [...el.querySelectorAll('[id^="m-"]')].find((r) => r.getBoundingClientRect().top > top + 100)!
  return { id: row.id, y: Math.round(bottom - row.getBoundingClientRect().top), rows: el.querySelectorAll('[id^="m-"]').length }
})
/** A finger to the left, `hold` ms on the list at its end. */
const swipe = (p: Page, hold: number) => list(p).evaluate(async (el, hold) => {
  const w = window as unknown as { __down?: boolean }
  const row = [...el.querySelectorAll<HTMLElement>('.message')].find((r) => r.getBoundingClientRect().top > el.getBoundingClientRect().top + 200)!
  const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
  const old = (() => { try { new Touch({ identifier: 7, target: row, clientX: 0, clientY: 0 }); return false } catch { return true } })()
  const touch = (x: number, y: number) => (old ? doc.createTouch!(window, row, 7, x, y, x, y) : new Touch({ identifier: 7, target: row, clientX: x, clientY: y }))
  const touches = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
  const fire = (type: string, t: Touch[], c: Touch[]) => row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: touches(t), targetTouches: touches(t), changedTouches: touches(c) }))
  const { left, top } = row.getBoundingClientRect(), x = left + 200, y = top + 20
  w.__down = true
  fire('touchstart', [touch(x, y)], [touch(x, y)])
  for (let i = 1; i <= 6; i++) {
    await new Promise((r) => requestAnimationFrame(r))
    fire('touchmove', [touch(x - 13 * i, y + 2 * i)], [touch(x - 13 * i, y + 2 * i)])
    // An iPhone moves the list a few px under it.
    if (i < 4) el.scrollTop -= 1
  }
  await new Promise((r) => setTimeout(r, hold))
  w.__down = false
  fire('touchend', [], [touch(x - 78, y + 12)])
}, hold)

test.skipIf(!behaviour)('phone: a glide after a slanted swipe goes over his messages, not over page after page', { timeout: 180_000 }, async () => {
  const { p, asked } = await open('Slanted harbour', 60)
  try {
    // He has left the newest message already.
    await fling(list(p), -500, 400); await coasted(list(p)); await p.waitForTimeout(700)
    // On to a view short of the top, past where the page above is asked for.
    const before = await seen(p), first = asked.length, put0 = (await put(p)).length, far = await list(p).evaluate((el) => el.scrollTop - el.clientHeight - 90)
    await fling(list(p), -far, 1600, true, false, 130)
    await coasted(list(p))
    const rest = await seen(p)
    await p.waitForTimeout(2500)
    const after = await seen(p), when = await put(p)
    console.log('SLANTED', JSON.stringify({ engine, before, rest, after, when, asked: asked.length - first }))
    expect(when.filter((w) => w !== 'rest'), 'rows put in while the list moved').toEqual([])
    expect(when.length - put0, 'times rows went in for one stroke').toBeLessThanOrEqual(1)
    expect(after.id).toBe(rest.id)
    expect(Math.abs(after.y - rest.y), 'px what he sees moved as it landed').toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone: a page on its way waits for a finger that goes sideways', { timeout: 180_000 }, async () => {
  const { p, asked } = await open('Sideways harbour', 1200)
  try {
    await fling(list(p), -500, 400); await coasted(list(p))
    const under = asked.length
    await swipe(p, 1600)
    const lifted = await seen(p)
    await p.waitForTimeout(3500)
    const landed = await seen(p), when = await put(p)
    console.log('SIDEWAYS', JSON.stringify({ engine, under, lifted, landed, when, asked: asked.length }))
    expect(when.filter((w) => w !== 'rest'), 'rows put in under his finger or a glide').toEqual([])
    expect(landed.id).toBe(lifted.id)
    expect(Math.abs(landed.y - lifted.y), 'px what he sees moved as it landed').toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone: a finger that goes sideways in a chat just opened asks for no page', { timeout: 180_000 }, async () => {
  const { p, asked } = await open('Short harbour', 60, 1, 0)
  try {
    const first = asked.length
    await swipe(p, 0); await swipe(p, 0)
    const now = asked.length, when = await put(p)
    console.log('OPENED', JSON.stringify({ engine, first, now, when, ...(await seen(p)) }))
    expect(now - first, 'pages asked for').toBe(0)
    // At rest the one above him is made ready, as in any chat.
    await expect.poll(async () => (await seen(p)).rows, { timeout: 5000 }).toBeGreaterThan(50)
  } finally { await p.context().close() }
})
