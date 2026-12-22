// A spoilered picture or video in the chat is drawn blurred, as Discord's, but nothing of its name
// reaches the page before he asks for it: a picture's address is the hub's preview by id alone
// (Media.tsx coveredUrl), a video is only its still by id, with no player and no stream (CoveredStill);
// neither can be dragged out (which hands over its address), and on an iPhone a press and hold offers
// no preview or menu. A tap shows it under its own address and name on both engines.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const NAME = 'SPOILER_pond-map.png'
const SECRET = /pond|otter/i
let f: Fold
let message = ''
let clip = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const picture = fs.readFileSync(path.resolve(import.meta.dirname, '../docs/images', 'overview.png'))
  message = (await f.demo.kimaki.send({ content: 'The map for the walk', files: [new AttachmentBuilder(picture, { name: NAME })] })).id
  const video = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-t', '2', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm', 'pipe:1'])
  clip = (await f.demo.kimaki.send({ content: 'And the clip', files: [new AttachmentBuilder(video, { name: 'SPOILER_otter-walk.webm' })] })).id
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a covered picture is drawn by its id, not draggable, its name nowhere until tapped`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const asked: string[] = []
    p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/attachments/')) asked.push(u.pathname + u.search) })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const row = p.locator(`#m-${message}`)
      const cell = row.locator('.media-cell.spoiler')
      await cell.waitFor()
      const img = cell.locator('img')
      // Drawn: the hub's preview by id came back as a picture.
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 10_000 }).toBe(true)
      expect(await img.getAttribute('src')).toMatch(/^\/attachments\/\d+\?width=\d+$/)
      expect(await img.evaluate((el: HTMLImageElement) => el.draggable)).toBe(false)
      expect(await img.evaluate((el, wk) => [getComputedStyle(el).getPropertyValue('user-select') || getComputedStyle(el).getPropertyValue('-webkit-user-select'), wk ? getComputedStyle(el).getPropertyValue('-webkit-user-drag') : 'none'], engine === 'webkit')).toEqual(['none', 'none'])
      const html = await row.evaluate((el) => el.outerHTML)
      expect(SECRET.test(html), `the name in the row: ${SECRET.exec(html)?.[0]}`).toBe(false)
      expect(asked.filter((u) => SECRET.test(u)), 'asked for by name while covered').toEqual([])
      // Tapped: the picture under its own address and name.
      await cell.getByRole('button', { name: 'Show spoiler' }).click()
      const shown = row.locator('.media-cell:not(.spoiler) img')
      await expect.poll(() => shown.getAttribute('src'), { timeout: 10_000 }).toMatch(/pond-map/)
      expect(await shown.getAttribute('alt')).toMatch(/pond-map/)
      expect(await shown.evaluate((el: HTMLImageElement) => el.draggable)).toBe(true)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a covered video is only its still, by id, no player, its name nowhere until tapped`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const asked: string[] = []
    p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/attachments/')) asked.push(u.pathname + u.search) })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const row = p.locator(`#m-${clip}`)
      const cover = row.locator('.video-attachment.spoiler')
      await cover.waitFor()
      const still = cover.locator('img.covered-still')
      await expect.poll(() => still.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 15_000 }).toBe(true)
      expect(await still.getAttribute('src')).toMatch(/^\/attachments\/\d+\?poster=1$/)
      expect(await still.evaluate((el: HTMLImageElement) => el.draggable)).toBe(false)
      expect(await row.locator('video').count()).toBe(0)
      expect(await still.evaluate((el, wk) => [getComputedStyle(el).getPropertyValue('user-select') || getComputedStyle(el).getPropertyValue('-webkit-user-select'), wk ? getComputedStyle(el).getPropertyValue('-webkit-user-drag') : 'none'], engine === 'webkit')).toEqual(['none', 'none'])
      const html = await row.evaluate((el) => el.outerHTML)
      expect(SECRET.test(html), `the name in the row: ${SECRET.exec(html)?.[0]}`).toBe(false)
      expect(asked.filter((u) => SECRET.test(u)), 'asked for by name while covered').toEqual([])
      await cover.getByRole('button', { name: 'Show spoiler' }).click()
      await expect.poll(() => row.locator('video').getAttribute('src'), { timeout: 10_000 }).toMatch(/otter-walk/)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

// The iPhone's press-and-hold preview and menu: Linux WebKit has no -webkit-touch-callout to read back,
// so the rule that covers both is read from the stylesheet itself.
test('a covered picture or video turns off the iPhone press-and-hold preview', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, '../web/src/media.css'), 'utf8')
  const rule = css.match(/\.media-cell\.spoiler img,\s*\.video-attachment\.spoiler img \{([^}]*)\}/)?.[1] ?? ''
  for (const d of ['-webkit-touch-callout: none', '-webkit-user-drag: none', '-webkit-user-select: none', '\n  user-select: none']) expect(rule).toContain(d)
})

// A picture the hub cannot preview by id (a tiff, a failed preview: 404) is, covered, a dark cell:
// no broken picture, no original asked for, and tapped it shows under its own address as before.
for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a covered picture with no preview by id is a dark cell, and tapped shows itself`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const asked: string[] = []
    p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/attachments/')) asked.push(u.pathname + u.search) })
    await p.route(/\/attachments\/\d+\?width=/, (r) => r.fulfill({ status: 404, headers: { 'cache-control': 'no-store' }, body: '' }))
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const row = p.locator(`#m-${message}`)
      const cell = row.locator('.media-cell.spoiler')
      await cell.locator('span.covered-still').waitFor({ timeout: 10_000 })
      expect(await cell.locator('img').count()).toBe(0)
      expect(await cell.locator('span.covered-still').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(0, 0, 0)')
      expect(await row.locator('.media-cell.failed').count()).toBe(0)
      expect(asked.filter((u) => SECRET.test(u)), 'asked for by name while covered').toEqual([])
      await cell.getByRole('button', { name: 'Show spoiler' }).click()
      const shown = row.locator('.media-cell:not(.spoiler) img')
      await expect.poll(() => shown.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0 && /pond-map/.test(el.src)), { timeout: 10_000 }).toBe(true)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

// One nobody could read has neither a small copy nor a size: covered, it had no height, and could not be opened.
test.skipIf(!behaviour)('a covered picture that cannot be read has a place to tap, and says so once open', async () => {
  const torn = (await f.demo.kimaki.send({ content: 'Torn on the way', files: [new AttachmentBuilder(Buffer.from('not a picture'), { name: 'SPOILER_torn.png' })] })).id
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`#m-${torn}`), cell = row.locator('.media-cell.spoiler')
    await cell.locator('span.covered-still').waitFor({ state: 'attached' })
    const r = (await cell.boundingBox())!
    expect(r.width).toBeGreaterThan(200)
    expect(r.height).toBeGreaterThanOrEqual(160)
    await cell.getByRole('button', { name: 'Show spoiler' }).click()
    await row.locator('.media-cell.failed').waitFor()
  } finally { await p.context().close() }
}, 60_000)
