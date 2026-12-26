import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const phone of [false, true]) test.skipIf(!behaviour)(`review a wide draft image before sending (${theme}, ${phone ? 'phone app' : 'desktop'})`, async () => {
  const p = await f.page(phone ? 'phone' : 'desktop', { theme }, { ios: phone })
  const shot = async (stage: string) => {
    if (process.env['PREVIEW_SHOTS']) await p.screenshot({ path: `${process.env['PREVIEW_SHOTS']}/${theme}-${phone ? 'phone' : 'desktop'}-${stage}.png` })
  }
  try {
    const thread = await f.demo.kimaki.threads.create({ name: `Image review ${theme} ${phone}` })
    await f.go(p, `#/c/${thread.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Check the last column')
    const buffer = await sharp(Buffer.from('<svg width="830" height="124" xmlns="http://www.w3.org/2000/svg"><rect width="830" height="124" fill="#132338"/><g font-family="monospace" font-size="18" fill="#dceafd"><text x="22" y="36">BUILD REPORT             FILES           ELAPSED            RESULT</text><text x="22" y="84" fill="#71e4b0">Desktop preview          128             00:04:15           Passed</text></g></svg>')).png().toBuffer()
    const sends: string[] = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/messages')) sends.push(r.url()) })
    await p.locator('.composer > input[type=file]').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer })
    await p.locator(phone ? '.upload-thumb:not(.busy)' : '.upload-tile:not(.busy)').waitFor()
    await p.locator('.upload-progress').waitFor({ state: 'detached' })
    if (phone) await p.locator('.upload-thumb-open').tap()
    const tile = p.locator(phone ? '.sheet-preview' : '.upload-preview')
    await tile.locator('img').evaluate((el: HTMLImageElement) => el.decode())
    const src = await tile.locator('img').getAttribute('src')
    await shot('tile')
    if (phone) await tile.tap()
    else await tile.click()
    const viewer = p.locator('.lightbox')
    await expect.poll(() => viewer.isVisible(), { timeout: 3000 }).toBe(true)
    const image = viewer.locator('.lightbox-stage img')
    await image.evaluate((el: HTMLImageElement) => el.decode())
    expect(await image.getAttribute('src')).toBe(src)
    expect(await image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([830, 124])
    await shot('open')
    // Not sent, it has no address: Copy Media Link gave one that leads nowhere, and an iPhone cannot save it from there.
    await image.click({ button: 'right' })
    await p.waitForTimeout(400)
    expect(await p.locator('.media-menu').count()).toBe(0)
    expect(await viewer.getByRole('button', { name: 'Image actions' }).count()).toBe(0)
    const fit = (await image.boundingBox())!.width
    expect(fit).toBeGreaterThan(phone ? 300 : 700)
    if (phone) for (let i = 0; i < 2; i++) await image.tap()
    else await viewer.getByRole('button', { name: 'Zoom in' }).click()
    await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(fit * 1.5)
    await shot('zoom')
    if (phone) await viewer.getByRole('button', { name: 'Close' }).tap()
    else await p.keyboard.press('Escape')
    await viewer.waitFor({ state: 'detached' })
    if (phone) {
      await p.getByRole('menuitem', { name: 'Image Description' }).waitFor()
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    } else {
      const preview = tile.getByRole('button', { name: 'Preview image.png' })
      await preview.press('Enter')
      await viewer.getByRole('button', { name: 'Close' }).click()
      await viewer.waitFor({ state: 'detached' })
    }
    expect(await draft.inputValue()).toBe('Check the last column')
    expect(await p.locator('.upload-thumb, .upload-tile').count()).toBe(1)
    expect(sends).toEqual([])
  } finally { await p.context().close() }
}, 45_000)
