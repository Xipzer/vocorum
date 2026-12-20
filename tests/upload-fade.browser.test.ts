// Measure the rendered message in the space next to a pending image: the files' row is a strip of
// the box's own, and the chat ends above it (his iPhone, 19 Dec: the chat ran on behind the pictures
// and faded there, and a message's words showed through and round them). Computed style alone
// doesn't tell us where the chat is cut.
import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import sharp from 'sharp'
import { appKeyboard, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, message: string, chart: Buffer
const photo = async (background: string) => ({ name: 'colour.png', mimeType: 'image/png',
  buffer: await sharp({ create: { width: 96, height: 96, channels: 3, background } }).png().toBuffer() })
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // Alternating bands have the same contrast on every horizontal line.
  const band = '<rect width="40" height="640" fill="#f8d784"/>'
  chart = await sharp(Buffer.from(`<svg width="640" height="640" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="640" fill="#22587f"/>${Array.from({ length: 8 }, (_, n) => `<g transform="translate(${80*n} 0)">${band}</g>`).join('')}</svg>`)).png().toBuffer()
  message = (await f.demo.kimaki.send('Proof sheet')).id
  await f.demo.kimaki.send('Keep the illustrations and compare the original colours.\n'.repeat(16))
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const width of [320, 390]) {
  test.skipIf(!behaviour)(`Image tray is a strip of its own: the chat ends above the thumbnails, ${theme} ${width}`, async () => {
    const height = width === 320 ? 640 : 844, channel = f.demo.kimaki.id
    const p = await f.page({ width, height }, { theme }, { touch: true, ios: true })
    if (engine === 'webkit') await pairedEvents(f, p)
    const picture = p.locator(`#m-${message} .media-open img`).first()
    const input = p.locator('.composer > input[type=file]').first(), box = p.locator('.composer textarea').first()
    const thumb = p.locator('.upload-thumb:not(.leaving)').first()
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const caption = 'Review the amber image'
    const files: Buffer[] = []
    try {
      await p.route(`**/client/channels/${channel}/messages?*`, async r => {
        const response = await r.fetch(), body = await response.json()
        const m = body.messages?.find((m: { id: string }) => m.id === message)
        if (m) m.attachments = [{ id: '410', filename: 'chart.png', content_type: 'image/png', width: 640, height: 640, size: chart.length, url: `/attachments/${channel}/410/chart.png` }]
        await r.fulfill({ response, json: body })
      })
      await p.route('**/attachments/**', r => r.fulfill({ contentType: 'image/png', body: chart }))
      await p.route('**/client/uploads', r => {
        const id = String(800 + files.push(r.request().postDataBuffer()!))
        return r.fulfill({ json: { id, filename: 'colour.png', content_type: 'image/png', url: `/attachments/${channel}/${id}/colour.png`, size: files.at(-1)!.length } })
      })
      await f.go(p, `#/c/${channel}`)
      await box.fill(caption)
      await box.blur()
      await input.setInputFiles(await photo('#ed7044'))
      await p.locator('.upload-thumb:not(.busy):not(.failed)').waitFor()
      await thumb.locator('img').evaluate((i: HTMLImageElement) => i.decode())
      for (const kb of [0, width === 320 ? 245 : 295]) {
        if (kb) { await box.focus(); await appKeyboard(p, kb) }
        await settle()
        await picture.evaluate(img => {
          const list = img.closest<HTMLElement>('.chat-history')!
          list.scrollTop += img.getBoundingClientRect().bottom - document.querySelector('.upload-thumb')!.getBoundingClientRect().top - 90
        })
        await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(640)
        await settle()
        const bounds = await thumb.evaluate(el => {
          const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON()
          const hit = (s: string, remove: boolean) => {
            const b = el.querySelector(s)!, r = b.getBoundingClientRect()
            // Remove's 44px extension is biased up and inward. The centre
            // and lower part of the photo belong to attachment options.
            const x = r.x + r.width / 2 - (remove ? 10 : 0), y = r.y + r.height / 2 + (remove ? -6 : 9)
            return [0, -19, 19].every(d => b.contains(document.elementFromPoint(x + d, y)) && b.contains(document.elementFromPoint(x, y + d)))
          }
          return { photo: el.getBoundingClientRect().toJSON(), box: rect('.composer-box'), footer: rect('.footer'), row: rect('.upload-row'), history: rect('.chat-history'), chart: rect('.chat-history .media-open img'), open: hit('.upload-thumb-open', false), remove: hit('.upload-thumb-remove', true) }
        })
        const image = await p.screenshot({ animations: 'disabled' })
        const pixels = await sharp(image).removeAlpha().raw().toBuffer()
        const colour = (x: number, y: number) => [...pixels.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)]
        const top = Math.round(bounds.photo.top)
        const contrast = Array.from({ length: 161 }, (_, i) => {
          const reds = Array.from({ length: 100 }, (_, x) => colour(x + 110, top + i - 70)[0]!)
          return Math.max(...reds) - Math.min(...reds)
        })
        const centre = colour(Math.round(bounds.photo.x + 30), top + 30)
        const folder = process.env['TRAY_SHOTS']
        if (folder) {
          const file = `${folder}/${theme}-${width}-${kb}`
          fs.writeFileSync(file + '.png', image)
          fs.writeFileSync(file + '.json', JSON.stringify({ bounds, contrast, centre }))
        }
        expect.soft(centre).toEqual([237, 112, 68])
        expect.soft(bounds.open && bounds.remove).toBe(true)
        expect.soft(bounds.box.bottom).toBeLessThanOrEqual(height - kb - 9)
        expect.soft(await box.inputValue()).toBe(caption)
        const raw = contrast[0]!
        expect.soft(raw).toBeGreaterThan(190)
        // Whole 60px above the pictures, then fading out as Discord's (his iPhone, 20 Dec 14:04) over
        // the line above the strip, and none of it from 18px above the pictures down: over the remove
        // marks' room, beside the pictures, and on to the box.
        expect.soft(contrast[10]!).toBeGreaterThan(raw * 0.94)
        expect.soft(contrast.slice(18, 52).some((c) => c > raw * 0.1 && c < raw * 0.9), `a ramp above the strip: ${contrast.slice(10, 60)}`).toBe(true)
        for (const row of [52, 64, 70, 74, 100, 130]) expect.soft(contrast[row]!, `row ${row - 70} from the pictures' top`).toBeLessThan(raw * 0.05)
      }
      await appKeyboard(p, 0)
      await box.blur()
      const other = f.demo.website.id
      const go = async (id: string, text: string) => {
        await p.evaluate(hash => { location.hash = hash }, `#/c/${id}`)
        await expect.poll(() => box.inputValue()).toBe(text)
      }
      await go(other, '')
      expect(await thumb.count()).toBe(0)
      await box.fill('Other photo')
      await box.blur()
      await input.setInputFiles(await photo('#3057d1'))
      await p.locator('.upload-thumb:not(.busy):not(.failed)').waitFor()
      await go(channel, caption)
      await thumb.locator('.upload-thumb-open').tap()
      await p.getByText('Remove file', { exact: true }).waitFor()
      await p.keyboard.press('Escape')
      await thumb.locator('.upload-thumb-remove').tap()
      await thumb.waitFor({ state: 'detached' })
      expect(await box.inputValue()).toBe(caption)
      await go(other, 'Other photo')
      await thumb.waitFor()
      expect(files).toHaveLength(2)
    } finally { await p.context().close() }
  }, 40_000)
}
