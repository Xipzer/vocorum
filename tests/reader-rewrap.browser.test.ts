// A change of the chat's width wraps every message anew. The reader keeps what he was reading:
// the message across the line the view keeps (its top on a computer, the message box's edge on a
// touch screen), as far into it as before. WebKit has no scroll anchoring of its own, and a phone
// turned with motion allowed took him to the newest message.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 90; i++) await f.demo.website.send(i % 7 === 3 ? `Longer note ${i}\n${'A paragraph of words that wraps across lines. '.repeat(1 + (i % 4))}` : `Note ${i}`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The message across the line, and how far into it the line falls (a share of its height).
// (The line between two rows is the end of the one and the start of the next: `next`.)
const reading = (p: Page, foot: boolean) => p.evaluate((foot) => {
  const list = document.querySelector<HTMLElement>('.chat-history')!
  const box = list.getBoundingClientRect(), line = foot ? box.bottom - 1 : box.top + 1
  const rows = [...list.querySelectorAll<HTMLElement>('.message[id^="m-"]')], at = rows.findIndex((m) => m.getBoundingClientRect().bottom > line), row = rows[at]
  if (!row) return { id: 'nothing: at the newest', next: '', share: 0, end: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) }
  const r = row.getBoundingClientRect()
  return { id: row.id, next: rows[at + 1]?.id ?? '', share: Math.round(((line - r.top) / r.height) * 100) / 100, end: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) }
}, foot)
type Reading = { id: string; next: string; share: number }
const same = (a: Reading, b: Reading) => {
  const from = a.next === b.id ? a.share - 1 : b.next === a.id ? a.share + 1 : a.share
  const near = Math.abs(from - b.share) <= 0.08
  return { id: near ? a.id : b.id, near: near || `${a.share} then ${b.share}` }
}
const settled = (p: Page) => p.waitForTimeout(800)

async function middle(p: Page) {
  await p.locator('.messages .message').last().waitFor()
  // Once it stands, and by his hand: a chat that is still opening keeps its own place against a scroll nobody made.
  await settled(p)
  await p.locator('.chat-history').evaluate((el) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
    el.scrollTop = el.scrollHeight * 0.45
  })
  await settled(p)
}

for (const motion of ['reduce', 'no-preference'] as const) {
  test.skipIf(!ready)(`a computer: a narrower or wider window, or a panel beside the chat, keeps the message at the top (${motion})`, async () => {
    const p = await f.page('desktop')
    await p.emulateMedia({ reducedMotion: motion })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await middle(p)
      const at = await reading(p, false)
      await p.setViewportSize({ width: 1000, height: 900 })
      await settled(p)
      expect(same(at, await reading(p, false)), 'narrower').toEqual({ id: at.id, near: true })
      await p.setViewportSize({ width: 1440, height: 700 })
      await settled(p)
      expect(same(at, await reading(p, false)), 'wider and shorter').toEqual({ id: at.id, near: true })
      await p.setViewportSize({ width: 1440, height: 900 })
      await settled(p)
      const before = await reading(p, false)
      const width = () => p.locator('.chat-history').evaluate((el) => el.clientWidth)
      const wide = await width()
      await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
      await expect.poll(width).toBeLessThan(wide - 100)
      await settled(p)
      expect(same(before, await reading(p, false)), 'members beside it').toEqual({ id: before.id, near: true })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`a phone turned and back keeps the message above the box, and never goes to the newest (${motion})`, async () => {
    const p = await f.page('phone', {}, { ios: true })
    await p.emulateMedia({ reducedMotion: motion })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await middle(p)
      const at = await reading(p, true)
      expect(at.end).toBeGreaterThan(200)
      await p.setViewportSize({ width: 844, height: 390 })
      await settled(p)
      const turned = await reading(p, true)
      expect(turned.end, 'not taken to the newest').toBeGreaterThan(50)
      expect(same(at, turned), 'turned').toEqual({ id: at.id, near: true })
      await p.setViewportSize({ width: 390, height: 844 })
      await settled(p)
      expect(same(at, await reading(p, true)), 'turned back').toEqual({ id: at.id, near: true })
    } finally { await p.context().close() }
  }, 60_000)
}
