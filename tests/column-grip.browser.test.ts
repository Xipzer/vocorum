// The channel list's resize grip lies over the chat's first 8px (it keeps off the list's scrollbar).
// As on Discord's edge, only a drag and a double click there are the grip's: a right click opens the
// menu of the row under it, and a click that did not drag reaches that row.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 0; i < 4; i++) await f.demo.kimaki.send(`grip row ${i}`)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (p: Page) => {
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const row = p.locator('.message', { hasText: 'grip row 3' })
  await row.waitFor()
  const grip = (await p.locator('.col-handle.col-side').boundingBox())!
  const r = (await row.boundingBox())!
  const at = { x: grip.x + grip.width / 2, y: r.y + r.height / 2 }
  // The point is on the grip, and the row is beneath it.
  expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, at)).toContain('col-handle')
  expect(r.x).toBeLessThanOrEqual(grip.x)
  return { row, at }
}

test.skipIf(!behaviour)('a right click on the grip opens the menu of the message under it', async () => {
  const p = await f.page('desktop')
  try {
    const { at } = await open(p)
    await p.mouse.click(at.x, at.y, { button: 'right' })
    const menu = p.locator('.sheet-layer .sheet')
    await menu.waitFor({ timeout: 3000 })
    expect((await menu.locator('.sheet-item').allInnerTexts()).map(t => t.trim())).toContain('Reply')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a click on the grip reaches the row; a drag resizes and reaches nothing', async () => {
  const p = await f.page('desktop')
  try {
    const { row, at } = await open(p)
    await row.evaluate(el => { (window as any).hits = 0; el.addEventListener('click', () => (window as any).hits++) })
    await p.mouse.click(at.x, at.y)
    await expect.poll(() => p.evaluate(() => (window as any).hits)).toBe(1)
    const side = p.locator('.sidebar')
    const before = (await side.boundingBox())!.width
    await p.mouse.move(at.x, at.y)
    await p.mouse.down()
    await p.mouse.move(at.x + 40, at.y, { steps: 5 })
    await p.mouse.up()
    await expect.poll(async () => Math.round((await side.boundingBox())!.width - before)).toBeGreaterThan(20)
    expect(await p.evaluate(() => (window as any).hits)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

// Counts each click type a row gets, by its text.
const count = (p: Page) => p.evaluate(() => {
  const w = window as any
  w.got = []
  for (const el of document.querySelectorAll('.message')) for (const t of ['click', 'auxclick']) el.addEventListener(t, () => w.got.push(`${t} ${el.textContent?.match(/grip row \d/)?.[0]}`))
})
const got = (p: Page) => p.evaluate(() => (window as any).got as string[])

test.skipIf(!behaviour)('a press that slides along the grip onto another row passes no click', async () => {
  const p = await f.page('desktop')
  try {
    const { at } = await open(p)
    const other = (await p.locator('.message', { hasText: 'grip row 1' }).boundingBox())!
    await count(p)
    const width = (await p.locator('.sidebar').boundingBox())!.width
    await p.mouse.move(at.x, at.y)
    await p.mouse.down()
    await p.mouse.move(at.x, other.y + other.height / 2, { steps: 6 })
    await p.mouse.up()
    await p.waitForTimeout(300)
    expect(await got(p)).toEqual([])
    expect((await p.locator('.sidebar').boundingBox())!.width).toBe(width)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a double click folds the list and passes at most its first click', async () => {
  const p = await f.page('desktop')
  try {
    const { at } = await open(p)
    await count(p)
    await p.mouse.dblclick(at.x, at.y)
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['sideCollapsed'])).toBe('true')
    expect((await got(p)).length).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a middle click on the grip reaches the row under it', async () => {
  const p = await f.page('desktop')
  try {
    const { at } = await open(p)
    await count(p)
    await p.mouse.click(at.x, at.y, { button: 'middle' })
    await expect.poll(() => got(p)).toEqual(['auxclick grip row 3'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a control under the grip takes focus as its click arrives', async () => {
  const p = await f.page('desktop')
  try {
    const { at } = await open(p)
    await p.evaluate(({ x, y }) => {
      const b = document.createElement('button')
      b.id = 'under-grip'
      b.textContent = 'Under'
      Object.assign(b.style, { position: 'fixed', left: `${x - 20}px`, top: `${y - 10}px`, width: '40px', height: '20px', zIndex: '1' })
      b.addEventListener('click', () => { (window as any).pressed = true })
      document.body.append(b)
    }, at)
    expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, at)).toContain('col-handle')
    await p.mouse.click(at.x, at.y)
    await expect.poll(() => p.evaluate(() => (window as any).pressed)).toBe(true)
    expect(await p.evaluate(() => document.activeElement?.id)).toBe('under-grip')
  } finally { await p.context().close() }
}, 60_000)
