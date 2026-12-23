// The emoji button in a phone's message box, as Discord's iPhone app has it: the picker opens in
// the keyboard's place under the box (the + sheet's drawer), search on top, the categories along
// the foot of what shows; a pick goes into the box where the caret was and the keyboard stays
// down; + swaps to the + sheet in place and back; the keyboard key brings the keyboard back.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, atRest, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour || engine !== 'chromium')(`emoji body stroke hands excess travel to the drawer ${theme}`, async () => {
  const p = await f.page('phone', { theme }, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('Keep this draft')
    await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
    const drawer = p.getByRole('region', { name: 'Emoji' })
    const grid = drawer.locator('.emoji-scroll')
    await grid.locator('.emoji-cell').first().waitFor()
    await atRest(p, '.emoji-picker')
    const c = await p.context().newCDPSession(p)
    const stroke = async (dy: number) => {
      const r = (await grid.boundingBox())!
      const x = r.x + r.width / 2, y = r.y + 105
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 10; i++) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 10 }] })
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await atRest(p, '.emoji-picker')
    }
    await stroke(-260)
    await expect.poll(() => drawer.getAttribute('data-height'), { timeout: 1200 }).toBe('full')
    await grid.evaluate(el => { el.scrollTop = 90 })
    expect(await grid.evaluate(el => el.scrollTop)).toBe(90)
    await stroke(335)
    await expect.poll(() => drawer.getAttribute('data-height'), { timeout: 1200 }).toBe('half')
    expect(await grid.evaluate(el => el.scrollTop)).toBe(0)
    expect(await box.inputValue()).toBe('Keep this draft')
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour || engine !== 'chromium')(`full-height picker on a restored draft returns to typing at the insertion point ${theme}`, async () => {
  const p = await f.page({ width: 360, height: 740 }, { theme, 'emoji:recent': JSON.stringify(['🎒']) }, { touch: true, ios: true })
  try {
    const capture = async (name: string) => {
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) await p.screenshot({ path: `${dir}/picker-${name}-${theme}.png` })
    }
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    const draft = 'Keep this draft '
    await box.fill(draft)
    await p.reload()
    await expect.poll(() => box.inputValue()).toBe(draft)
    await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
    const drawer = p.getByRole('region', { name: 'Emoji' })
    const first = drawer.locator('.emoji-cell').first()
    await first.waitFor()
    const c = await p.context().newCDPSession(p)
    const pull = async (dy: number) => {
      const r = (await drawer.locator('.attach-grab').boundingBox())!
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x,y}] })
      for (let i = 1; i <= 8; i++) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 8 }] })
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await atRest(p, '.emoji-picker')
    }
    const top = () => drawer.evaluate(el => Math.round(el.getBoundingClientRect().top))
    const foot = () => drawer.locator('.emoji-rail').evaluate(el => Math.round(el.getBoundingClientRect().bottom))
    await atRest(p, '.emoji-picker')
    const half = await top()
    await capture('half')
    await pull(-300)
    await expect.poll(() => drawer.getAttribute('data-height')).toBe('full')
    expect(await top()).toBeLessThan(half - 200)
    expect(await foot()).toBe(740)
    await capture('full')
    await first.tap()
    await pull(245)
    await expect.poll(top).toBe(half)
    expect(await foot()).toBe(740)
    expect(await box.evaluate(el => el === document.activeElement)).toBe(false)
    const value = await box.inputValue()
    expect.soft(value.startsWith(draft)).toBe(true)
    expect(value.length).toBeGreaterThan(draft.length)
    await capture('picked')
    await p.getByRole('button', { name: 'Keyboard', exact: true }).tap()
    await appKeyboard(p, 295)
    await drawer.waitFor({ state: 'detached' })
    await p.keyboard.press('x')
    expect(await box.inputValue()).toBe(value + 'x')
    await capture('returned')
    await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
    await appKeyboard(p, 0)
    const back = drawer.getByRole('button', { name: 'Delete' })
    await back.tap()
    await back.tap()
    expect(await box.inputValue()).toBe(draft)
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('an unreadable or full recent list cannot block an emoji pick or lose a draft', async () => {
  const p = await f.page('phone', { 'emoji:recent': '{' }, { ios: true })
  try {
    const errors: string[] = []
    p.on('pageerror', e => errors.push(e.message))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('Draft ')
    await box.blur()
    await p.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'emoji:recent') throw new DOMException('Full', 'QuotaExceededError')
        write.call(this, key, value)
      }
    })
    await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
    await p.locator('.emoji-picker .emoji-cell').first().tap()
    expect(await box.inputValue()).toMatch(/^Draft \p{Extended_Pictographic}/u)
    expect(errors).toEqual([])
  } finally { await p.context().close() }
})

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
  await atRest(p, '.emoji-picker, .composer-box')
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
  // Its field 8 in from each side, as high as its tabs' place (we have none); the group's name in the quiet ink from the
  // same edge; along the foot one solid glyph a group, the open one on a round 32 ground; Delete as faint as the
  // groups while the box is empty.
  const drawn = () => drawer.evaluate((el) => {
    const at = el.getBoundingClientRect(), box = (q: string) => el.querySelector(q)!.getBoundingClientRect(), css = (q: string, part?: string) => getComputedStyle(el.querySelector(q)!, part)
    const field = box('.search'), name = css('.emoji-scroll h4'), open = css('.emoji-rail-item[aria-current]', '::before')
    return { field: [field.left, at.right - field.right, Math.round(field.top - at.top)], name: name.color === css('.emoji-rail-item[aria-current]').color, open: [open.width, open.height, open.borderRadius], pictures: el.querySelectorAll('.emoji-rail img').length, faint: css('.emoji-delete').color === css('.emoji-rail-item:not([aria-current])').color }
  })
  expect(await drawn()).toEqual({ field: [8, 8, 16], name: true, open: ['32px', '32px', '50%'], pictures: 0, faint: false })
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
  for (const left of ['Nic', 'Ni', 'N', '']) {
    await drawer.getByRole('button', { name: 'Delete' }).tap()
    await expect.poll(() => box.inputValue()).toBe(left)
  }
  await expect.poll(async () => (await drawn()).faint).toBe(true)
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
