// Components V2 media sit where the message puts them, as on Discord: a numbered upload
// (a label, then its one-image gallery, five times) reads as a list, each picture at
// Discord's single-image size; only a gallery that really holds several pictures is a
// mosaic, and plain attachments keep theirs. Screenshots go to $HUB_SCREENSHOTS.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Page } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']
const V2 = 1 << 15

// A PNG of the given size in one colour with a darker band, so each picture is told apart.
function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const line = (dark: boolean) => { const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set(dark ? [r >> 1, g >> 1, b >> 1] : [r, g, b], 1 + x * 3); return row }
  const light = line(false), dark = line(true)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, (_, y) => (y > height * 0.4 && y < height * 0.6 ? dark : light))))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

// Five screenshots of a real upload, at their shapes (wide side-by-side pairs, one taller crop).
const upload = [
  { name: '01-page-1920.png', size: [1500, 432], colour: [40, 110, 170] },
  { name: '01-page-3840.png', size: [1500, 433], colour: [170, 80, 40] },
  { name: '01-page-3840-crop.png', size: [1256, 475], colour: [50, 150, 80] },
  { name: '01-page-3840-vs-before.png', size: [1500, 433], colour: [140, 60, 150] },
  { name: '08-conversation-1920.png', size: [1500, 432], colour: [160, 150, 40] },
] as const

// What Kimaki's upload command sends: a numbered label, then the file in its own gallery (a File
// component when it is not a picture), in argument order.
function numbered(files: Array<{ name: string; picture: boolean }>) {
  return files.flatMap((f, i) => [{ type: 10, content: `-# ${i + 1}. \`${f.name}\`` }, f.picture ? { type: 12, items: [{ media: { url: `attachment://${f.name}` } }] } : { type: 13, file: { url: `attachment://${f.name}` } }])
}

// The message's media and labels from top to bottom: 'label:<n>', 'img:<w>x<h>', 'file:<name>', 'mosaic:<cells>'.
async function reading(page: Page, id: string) {
  return page.locator(`#m-${id} .message-body`).evaluate((body) => {
    const out: Array<{ what: string; top: number }> = []
    for (const el of body.querySelectorAll('.markdown, .media-cell, .file-box, .text-file, .file-card, .mosaic')) {
      const r = el.getBoundingClientRect()
      if (el.matches('.mosaic')) out.push({ what: `mosaic:${el.querySelectorAll('.media-cell').length}`, top: r.top })
      else if (el.closest('.mosaic')) continue
      else if (el.matches('.media-cell')) out.push({ what: `img:${Math.round(r.width)}x${Math.round(r.height)}`, top: r.top })
      else if (el.matches('.markdown')) { const n = /^(\d+)\./.exec(el.textContent ?? ''); if (n) out.push({ what: `label:${n[1]}`, top: r.top }) }
      else out.push({ what: `file:${el.querySelector('.text-file-name, .file-link, .file-name')?.textContent}`, top: r.top })
    }
    return out.sort((a, b) => a.top - b.top).map((o) => o.what)
  })
}

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('a numbered upload reads label, picture, label, picture at Discord\'s sizes; a real multi-picture gallery stays a mosaic', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), demo = await startDemoBot(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const files = upload.map((u) => new AttachmentBuilder(png(u.size[0], u.size[1], [...u.colour]), { name: u.name }))
    const five = await demo.website.send({ flags: V2, files, components: numbered(upload.map((u) => ({ name: u.name, picture: true }))) } as never)
    // An upload of pictures and a text file: the file keeps its place between them.
    const mixedFiles = [
      new AttachmentBuilder(png(1200, 800, [40, 110, 170]), { name: 'before.png' }),
      new AttachmentBuilder(Buffer.from('build 412 passed\nbuild 413 passed\n'), { name: 'notes.txt' }),
      new AttachmentBuilder(png(600, 1000, [170, 80, 40]), { name: 'after-phone.png' }),
    ]
    const mixed = await demo.website.send({ flags: V2, files: mixedFiles, components: numbered([{ name: 'before.png', picture: true }, { name: 'notes.txt', picture: false }, { name: 'after-phone.png', picture: true }]) } as never)
    // One gallery that really holds three pictures, under a heading.
    const trio = ['a.png', 'b.png', 'c.png']
    const gallery = await demo.website.send({ flags: V2, files: trio.map((name, i) => new AttachmentBuilder(png(800, 600, [[40, 110, 170], [170, 80, 40], [50, 150, 80]][i] as [number, number, number]), { name })), components: [{ type: 10, content: 'Three in one gallery' }, { type: 12, items: trio.map((name) => ({ media: { url: `attachment://${name}` } })) }] } as never)
    // The existing scene: a thumbnail in a section, and the same file in a gallery with alt text.
    const pond = await demo.website.send({ flags: V2, files: [new AttachmentBuilder(png(240, 160, [140, 80, 24]), { name: 'pond.png' })], components: [{ type: 9, components: [{ type: 10, content: 'Pond' }], accessory: { type: 11, media: { url: 'attachment://pond.png' } } }, { type: 12, items: [{ media: { url: 'attachment://pond.png' }, description: 'The pond in June' }] }] } as never)
    // Plain attachments (no components) keep Discord's attachment mosaic.
    const plain = await demo.website.send({ content: 'Five plain attachments', files: upload.map((u) => new AttachmentBuilder(png(u.size[0], u.size[1], [...u.colour]), { name: u.name })) })

    const results: Record<string, Record<string, string[]>> = {}
    for (const viewport of [{ width: 1440, height: 1800 }, { width: 390, height: 844 }]) {
      const phone = viewport.width < 600
      const ctx = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
      const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
      await visit(page, `${owner.origin}/#/c/${demo.website.id}`)
      const seen: Record<string, string[]> = {}
      for (const [scene, m] of [['numbered-upload', five], ['mixed-upload', mixed], ['one-gallery-of-three', gallery], ['thumbnail-and-alt-text', pond], ['plain-attachments', plain]] as const) {
        const box = page.locator(`#m-${m.id}`)
        await box.scrollIntoViewIfNeeded()
        await page.waitForFunction((id) => [...document.querySelectorAll(`#m-${id} img`)].every((i) => (i as HTMLImageElement).complete), m.id)
        await page.mouse.move(0, 0); await page.waitForTimeout(200)
        if (shots) await box.screenshot({ path: path.join(shots, `${scene}-${phone ? 'phone' : '1440'}.png`), animations: 'disabled' })
        seen[scene] = await reading(page, m.id)
      }
      results[phone ? 'phone' : '1440'] = seen
      await ctx.close()
    }
    const desk = results['1440']!, phone = results['phone']!
    // Discord: each label above its own picture, one picture per gallery, up to 600 wide and 350 tall.
    expect(desk['numbered-upload']).toEqual(['label:1', 'img:600x173', 'label:2', 'img:600x173', 'label:3', 'img:600x227', 'label:4', 'img:600x173', 'label:5', 'img:600x173'])
    expect(desk['mixed-upload']).toEqual(['label:1', 'img:525x350', 'label:2', 'file:notes.txt', 'label:3', 'img:210x350'])
    expect(desk['one-gallery-of-three']).toEqual(['mosaic:3'])
    expect(desk['plain-attachments']).toEqual(['mosaic:5'])
    // The alt-text gallery keeps its one picture beside the section's thumbnail, not a second copy.
    expect(desk['thumbnail-and-alt-text']).toEqual(['img:240x160'])
    // On a phone the same order, each picture as wide as the message allows and in its own shape.
    expect(phone['numbered-upload']!.filter((w) => w.startsWith('label'))).toEqual(['label:1', 'label:2', 'label:3', 'label:4', 'label:5'])
    expect(phone['numbered-upload']!.map((w) => w.split(':')[0])).toEqual(Array.from({ length: 5 }, () => ['label', 'img']).flat())
    for (const w of phone['numbered-upload']!.filter((w) => w.startsWith('img'))) {
      const [width, height] = w.slice(4).split('x').map(Number)
      expect(width).toBeLessThanOrEqual(390 - 72)
      expect(width! / height!).toBeGreaterThan(2.5)
    }
  } finally { await browser.close(); await demo.stop(); await t.cleanup() }
}, 120_000)
