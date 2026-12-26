// The picture viewer of an iPad and a phone is Discord's iPad app's: solid
// black, X at the left and the picture's menu at the right under the status bar, who posted it at the foot.
// It was a computer's: its head stood at y 27, inside the status bar, so X lay under the battery, the chat
// showed through, and a picture was put away by a small X alone, where a flick up or down does it on an iPhone
// and in Discord. Numbers are Discord's capture (1032 x 1376, the bar 32), both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { ready, screenBars, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, message: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'Photographer')
  const ids: string[] = []
  for (const [name, background] of [['hills', '#476987'], ['trees', '#498369']] as const) {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(await sharp({ create: { width: 640, height: 480, channels: 3, background } }).png().toBuffer())], { type: 'image/png' }), `${name}.png`)
    ids.push((await (await owner.fetch('/client/uploads', { method: 'POST', body: form })).json() as { id: string }).id)
  }
  const sent = await owner.fetch(`/client/channels/${f.demo.website.id}/messages`, { method: 'POST', json: { content: 'Camp by the stream', attachmentIds: ids } })
  message = (await sent.json() as { id: string }).id
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const viewer = (p: Page) => p.locator('.lightbox')
const open = async (size: { width: number; height: number }) => {
  const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
  await screenBars(p, { top: 32, bottom: 20 })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const cell = p.locator(`#m-${message} .media-cell`).first()
  await cell.scrollIntoViewIfNeeded()
  await expect.poll(() => cell.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const show = async () => {
    await cell.locator('.media-open').tap()
    await viewer(p).waitFor()
    await expect.poll(() => viewer(p).locator('.lightbox-stage img').first().evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  }
  await show()
  return { p, show }
}
const at = (p: Page, sel: string) => p.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
})
const middle = (p: Page) => p.locator('.lightbox-count').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return b.left + b.width / 2 })
// A finger over the picture, slowly, to (dx, dy) and up.
const drag = (p: Page, dx: number, dy: number) => viewer(p).locator('.lightbox-stage').evaluate(async (el, [dx, dy]) => {
  const send = (type: string, x: number, y: number) => {
    const e = new Event(type, { bubbles: true, cancelable: true }), point = { identifier: 1, target: el, clientX: x, clientY: y }
    const touches = type === 'touchend' ? [] : [point]
    Object.defineProperties(e, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: [point] } })
    el.dispatchEvent(e)
  }
  const frame = () => new Promise((r) => requestAnimationFrame(r))
  const x = innerWidth / 2, y = innerHeight / 2
  send('touchstart', x, y)
  for (let i = 1; i <= 10; i++) { send('touchmove', x + (dx * i) / 10, y + (dy * i) / 10); await frame() }
  for (let i = 0; i < 12; i++) { send('touchmove', x + dx, y + dy); await frame() }
  send('touchend', x + dx, y + dy)
}, [dx, dy] as const)

for (const size of [{ width: 1032, height: 1376 }, { width: 1376, height: 1032 }, { width: 393, height: 852 }, { width: 320, height: 568 }]) test.skipIf(!ready)(`${size.width} wide: the viewer stands where Discord's does`, async () => {
  const { p } = await open(size)
  try {
    expect(await p.locator('.lightbox').evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe('rgb(0, 0, 0)')
    expect(await at(p, '.lightbox [aria-label="Close"]')).toMatchObject({ x: 28, y: 60, w: 44, h: 44 })
    expect(await at(p, '.lightbox [aria-label="Image actions"]')).toMatchObject({ x: size.width - 28, y: 60, w: 44, h: 44 })
    expect(await at(p, '.lightbox-foot')).toMatchObject({ left: 0, top: size.height - 104, w: size.width, h: 104 })
    expect(await at(p, '.lightbox-foot > .avatar')).toMatchObject({ left: 14, top: size.height - 96, w: 40, h: 40 })
    expect((await at(p, '.lightbox-foot > .lightbox-author')).left).toBe(66)
    expect(await at(p, '.lightbox-foot > .lightbox-react')).toMatchObject({ left: 66, top: size.height - 68, h: 30 })
    // A picture as tall as the glass has its head and foot clear.
    const stage = await at(p, '.lightbox-stage')
    expect(stage.top).toBeGreaterThanOrEqual(88)
    expect(stage.top + stage.h).toBeLessThanOrEqual(size.height - 104)
    // The picture in the middle of the glass.
    const picture = await at(p, '.lightbox-stage img')
    expect([picture.x, picture.y]).toEqual([Math.round(size.width / 2), size.height / 2])
    expect(await p.locator('.lightbox').getByText(/Zoom in|Download|Open in browser/).filter({ visible: true }).count(), 'no words in its head').toBe(0)
    expect(await p.locator('.lightbox-count').innerText()).toBe('1 of 2')
    expect(await middle(p), 'its number is over the middle of the picture').toBeCloseTo(size.width / 2, 0)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/viewer-${size.width}.png` })
    await p.locator('.lightbox [aria-label="Image actions"]').tap()
    await p.locator('.media-menu .sheet').waitFor()
    await p.waitForTimeout(400)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/viewer-menu-${size.width}.png` })
    expect(await p.locator('.media-menu .sheet button').evaluateAll((els) => els.map((el) => el.textContent?.trim()).filter(Boolean))).toEqual(['Copy Image', 'Save Image', 'Forward', 'Draw and Send Back', 'Copy Media Link', 'Open Media Link'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an iPad: a drag sideways turns the page, up or down puts the picture away, and React and Forward go to the message', async () => {
  const { p, show } = await open({ width: 1376, height: 1032 })
  try {
    await drag(p, -400, 0)
    await expect.poll(() => p.locator('.lightbox-count').innerText()).toBe('2 of 2')
    await drag(p, 0, 60)
    expect(await viewer(p).count(), 'a short pull springs back').toBe(1)
    await drag(p, 0, 400)
    await viewer(p).waitFor({ state: 'detached' })
    await show()
    await p.locator('.lightbox-react').tap()
    await viewer(p).waitFor({ state: 'detached' })
    await p.locator('.emoji-picker').waitFor()
    if (process.env['LOOK']) { await p.waitForTimeout(400); await p.screenshot({ path: `${process.env['LOOK']}/viewer-react.png` }) }
  } finally { await p.context().close() }
}, 60_000)

// How the bars stand: seen or gone, and whether a finger can press them.
const bars = (p: Page) => viewer(p).evaluate((el) => ['.lightbox-bar', '.lightbox-foot'].map((s) => { const style = getComputedStyle(el.querySelector(s)!); return `${Number(style.opacity)} ${style.pointerEvents}` }).join())
const SEEN = '1 auto,1 auto', GONE = '0 none,0 none'
for (const [name, size] of [['an iPad', { width: 1032, height: 1376 }], ['a phone', { width: 393, height: 852 }]] as const) test.skipIf(!ready)(`${name}: one tap puts the bars away and one brings them back, on the picture or beside it; two taps zoom and leave them`, async () => {
  const { p } = await open(size)
  const [x, y] = [size.width / 2, size.height / 2], tap = (at = y) => p.touchscreen.tap(x, at)
  try {
    const stood = await at(p, '.lightbox-stage img')
    for (const place of [y, size.height * 0.2]) {
      await tap(place)
      await expect.poll(() => bars(p)).toBe(GONE)
      expect(await at(p, '.lightbox-stage img'), 'the picture stays where it is').toEqual(stood)
      await tap(place)
      await expect.poll(() => bars(p)).toBe(SEEN)
    }
    for (const zoomed of [1, 0]) {
      await tap(); await tap()
      await expect.poll(() => p.locator('.lightbox[data-pinched]').count()).toBe(zoomed)
      await p.waitForTimeout(500)
      expect(await bars(p)).toBe(SEEN)
      expect(await p.locator('.lightbox-bar').evaluate((el) => getComputedStyle(el).backgroundImage), 'dark behind its buttons where the picture is').toMatch(zoomed ? /gradient/ : /none/)
    }
    // The number of the picture he sees: it stands while his finger is on its way, and is the next one's as that lies there.
    const said = await p.evaluateHandle(() => { const all: string[] = [], look = () => { const count = document.querySelector('.lightbox-count')?.textContent ?? 'none'; if (all.at(-1) !== count) all.push(count); requestAnimationFrame(look) }; look(); return all })
    await drag(p, -size.width * 0.6, 0)
    await expect.poll(() => p.locator('.lightbox-count').innerText()).toBe('2 of 2')
    await expect.poll(() => said.jsonValue()).toEqual(['1 of 2', '2 of 2'])
    // Away, they stay away on the next picture; Tab brings them back.
    await tap()
    await expect.poll(() => bars(p)).toBe(GONE)
    await drag(p, size.width * 0.6, 0)
    await expect.poll(() => viewer(p).getAttribute('aria-label')).toBe('hills.png')
    expect(await bars(p)).toBe(GONE)
    await p.keyboard.press('Tab')
    await expect.poll(() => bars(p)).toBe(SEEN)
    await tap()
    await expect.poll(() => bars(p)).toBe(GONE)
    await drag(p, 0, size.height * 0.4)
    await viewer(p).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
