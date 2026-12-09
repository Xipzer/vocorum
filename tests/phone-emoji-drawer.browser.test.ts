// The emoji button in a phone's message box, as Discord's iPhone app has it: the picker opens in
// the keyboard's place under the box (the + sheet's drawer), search on top, the categories along
// the foot of what shows; a pick goes into the box where the caret was and the keyboard stays
// down; + swaps to the + sheet in place and back; the keyboard key brings the keyboard back.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: the box\'s emoji button opens Discord\'s picker in the keyboard\'s place, picks go into the box, + and the keyboard key swap in place', async () => {
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const box = p.locator('.composer textarea')
  await box.tap()
  await box.fill('Nice ')
  const emoji = p.getByRole('button', { name: 'Emoji', exact: true })
  expect(await emoji.isVisible()).toBe(true)
  await emoji.tap()
  const drawer = p.getByRole('region', { name: 'Emoji' })
  await drawer.waitFor()
  // Under the box, the box's own buttons still there; the search reads as Discord's.
  const [boxRect, sheetRect] = await Promise.all([p.locator('.composer-box').boundingBox(), drawer.boundingBox()])
  expect(Math.round(sheetRect!.y - (boxRect!.y + boxRect!.height))).toBe(10)
  expect(await drawer.getByPlaceholder('Find the perfect emoji').count()).toBe(1)
  // The categories along the foot of what shows.
  const rail = await drawer.locator('.emoji-rail').boundingBox()
  expect(Math.round(rail!.y + rail!.height)).toBeLessThanOrEqual(956)
  expect(Math.round(rail!.y + rail!.height)).toBeGreaterThan(900)
  // The button is the keyboard's now; the + is still a +.
  expect(await p.getByRole('button', { name: 'Keyboard' }).getAttribute('aria-expanded')).toBe('true')
  expect(await p.getByRole('button', { name: 'Add to message' }).getAttribute('aria-expanded')).toBe('false')
  // Discord's phone grid: ten across, a 43.5pt pitch, rows of 41, the emoji 33pt; its delete key
  // at the rail's end.
  await drawer.locator('.emoji-cell').nth(10).waitFor()
  const grid = await drawer.locator('.emoji-cell').evaluateAll((all) => { const r = all.slice(0, 11).map((e) => e.getBoundingClientRect()); return { perRow: r.filter((x) => x.y === r[0]!.y).length, pitch: Math.round((r[1]!.x - r[0]!.x) * 2) / 2, row: Math.round(r[10]!.y - r[0]!.y) } })
  expect(grid).toEqual({ perRow: 10, pitch: 43.5, row: 41 })
  expect(await drawer.getByRole('button', { name: 'Delete' }).count()).toBe(1)
  // A pick goes into the box at the caret; the box does not take the focus (the keyboard stays down).
  const first = drawer.locator('.emoji-cell').first()
  const glyph = await first.getAttribute('aria-label')
  await first.tap()
  await expect.poll(() => box.inputValue()).not.toBe('Nice ')
  expect((await box.inputValue()).startsWith('Nice ')).toBe(true)
  expect(await box.evaluate((el) => document.activeElement === el)).toBe(false)
  expect(glyph).toBeTruthy()
  // Delete takes the emoji back out, whole.
  await drawer.getByRole('button', { name: 'Delete' }).tap()
  await expect.poll(() => box.inputValue()).toBe('Nice ')
  await drawer.getByRole('button', { name: 'Delete' }).tap()
  await expect.poll(() => box.inputValue()).toBe('Nice')
  // + swaps to the + sheet in place: the same drawer, now the bar; the emoji button is back.
  const sheet = p.locator('.attach-sheet')
  const same = await sheet.elementHandle()
  await p.getByRole('button', { name: 'Add to message' }).tap()
  await p.locator('.attach-bar').waitFor()
  expect(await sheet.evaluate((el, was) => el === was, same)).toBe(true)
  expect(await p.getByRole('button', { name: 'Emoji', exact: true }).getAttribute('aria-expanded')).toBe('false')
  // And back; then the keyboard key gives the box the focus and the drawer goes.
  await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
  await drawer.locator('.emoji-cell').first().waitFor()
  await p.getByRole('button', { name: 'Keyboard' }).tap()
  await expect.poll(() => box.evaluate((el) => document.activeElement === el)).toBe(true)
  await p.locator('.attach-sheet').waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)
