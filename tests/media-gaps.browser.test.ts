// Message media as Discord lays it out: videos in the picture mosaic, attachment alt text,
// link-preview cards as wide as their picture, forwarded Components V2 messages, a V2
// message's unplaced files, and messages with link previews turned off.
// Screenshots go to $HUB_SCREENSHOTS.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { chromium, type Browser, type Page } from 'playwright-core'
import { AttachmentBuilder, type Message } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const V2 = 1 << 15
const SUPPRESS_EMBEDS = 1 << 2

// A PNG in one colour with a darker band across the middle.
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
const BLUE: [number, number, number] = [40, 110, 170], ORANGE: [number, number, number] = [170, 80, 40], GREEN: [number, number, number] = [50, 150, 80]

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let clip: Buffer | null = null

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); demo = await startDemoBot(t.hub); browser = await chromium.launch({ executablePath: chrome })
  try {
    const out = path.join(t.paths.root, 'clip.webm')
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=480x270:rate=15', '-t', '2', '-c:v', 'libvpx', '-b:v', '300k', out], { timeout: 30_000 })
    clip = fs.readFileSync(out)
  } catch {}
}, 60_000)

afterAll(async () => { if (ready) { await browser.close(); await demo.stop(); await t.cleanup() } })

// Opens the channel at 1440 and on a phone; for each, shoots every named message and runs `check`.
async function scenes<T>(messages: Array<[string, Message | { id: string }]>, check: (page: Page, phone: boolean) => Promise<T>) {
  const out: Record<string, T> = {}
  for (const viewport of [{ width: 1440, height: 1600 }, { width: 390, height: 844 }]) {
    const phone = viewport.width < 600
    const ctx = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
    await visit(page, `${owner.origin}/#/c/${demo.website.id}`)
    for (const [name, m] of messages) {
      const box = page.locator(`#m-${m.id}`)
      await box.waitFor(); await box.scrollIntoViewIfNeeded()
      await page.waitForFunction((id) => [...document.querySelectorAll(`#m-${id} img`)].every((i) => (i as HTMLImageElement).complete), m.id)
      await page.mouse.move(0, 0); await page.waitForTimeout(250)
      if (shots) await box.screenshot({ path: path.join(shots, `${name}-${phone ? 'phone' : '1440'}.png`), animations: 'disabled' })
    }
    out[phone ? 'phone' : '1440'] = await check(page, phone)
    await ctx.close()
  }
  return out
}

const rect = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right } })

test.skipIf(!ready)('1. a video sits in the picture mosaic in its upload place; a lone video keeps its player', async () => {
  expect(clip, 'ffmpeg made the test clip').not.toBeNull()
  const mixed = await demo.website.send({ content: 'Pictures and a clip', files: [new AttachmentBuilder(png(800, 600, BLUE), { name: 'first.png' }), new AttachmentBuilder(clip!, { name: 'middle.webm' }), new AttachmentBuilder(png(800, 600, GREEN), { name: 'last.png' })] })
  const two = await demo.website.send({ content: 'Two clips', files: [new AttachmentBuilder(clip!, { name: 'one.webm' }), new AttachmentBuilder(clip!, { name: 'two.webm' })] })
  const lone = await demo.website.send({ content: 'One clip', files: [new AttachmentBuilder(clip!, { name: 'alone.webm' })] })
  const seen = await scenes([['1-video-in-grid-mixed', mixed], ['1-video-in-grid-two-clips', two], ['1-video-in-grid-lone-clip', lone]], async (page) => {
    const cells = (id: string) => page.locator(`#m-${id} .mosaic .media-cell`).evaluateAll((els) => els.map((el) => (el.querySelector('video') ? 'video' : 'image')))
    const result = { mixed: await cells(mixed.id), two: await cells(two.id), lonePlayer: await page.locator(`#m-${lone.id} .video-attachment`).count(), outside: await page.locator(`#m-${mixed.id} .attachments > .video-attachment, #m-${two.id} .attachments > .video-attachment`).count(), viewer: false }
    // The clip's cell opens the viewer on the clip.
    if (result.mixed.length === 3) {
      await page.locator(`#m-${mixed.id} .mosaic .media-cell`).nth(1).locator('button.media-open').click()
      result.viewer = await page.locator('.lightbox video').count() === 1
      await page.keyboard.press('Escape')
    }
    return result
  })
  for (const r of Object.values(seen)) expect(r).toEqual({ mixed: ['image', 'video', 'image'], two: ['video', 'video'], lonePlayer: 1, outside: 0, viewer: true })
}, 90_000)

test.skipIf(!ready)('2. an attachment\'s alt text is its picture\'s alt', async () => {
  // Sent from the composer with a description, as a person adds alt text in Discord.
  const form = new FormData(); form.append('file', new Blob([png(600, 400, ORANGE)], { type: 'image/png' }), 'chart.png')
  const uploaded = (await (await owner.fetch('/client/uploads', { method: 'POST', body: form })).json()) as { id: string }
  const sent = await owner.fetch(`/client/channels/${demo.website.id}/messages`, { method: 'POST', json: { content: 'With alt text', attachmentIds: [uploaded.id], descriptions: { [uploaded.id]: 'Builds per day, rising from 3 to 11' } } })
  expect(sent.status).toBe(200)
  const described = (await sent.json()) as { id: string }
  const plain = await demo.website.send({ content: 'Without', files: [new AttachmentBuilder(png(600, 400, BLUE), { name: 'plain.png' })] })
  const seen = await scenes([['2-alt-text-described', described], ['2-alt-text-plain', plain]], async (page, phone) => {
    const r = {
      described: await page.locator(`#m-${described.id} .attachments img`).getAttribute('alt'),
      plain: await page.locator(`#m-${plain.id} .attachments img`).getAttribute('alt'),
      badges: [await page.locator(`#m-${described.id} .alt-badge`).count(), await page.locator(`#m-${plain.id} .alt-badge`).count()],
      opened: null as string | null,
    }
    await page.locator(`#m-${described.id} .alt-badge`).click()
    const dialog = page.getByRole('dialog', { name: 'Image description' })
    r.opened = await dialog.locator('.alt-text').textContent()
    expect(await page.locator('.lightbox').count()).toBe(0)
    if (shots) await dialog.screenshot({ path: path.join(shots, `2-alt-text-badge-open-${phone ? 'phone' : '1440'}.png`), animations: 'disabled' })
    return r
  })
  for (const r of Object.values(seen)) expect(r).toEqual({ described: 'Builds per day, rising from 3 to 11', plain: 'plain.png', badges: [1, 0], opened: 'Builds per day, rising from 3 to 11' })
}, 90_000)

test.skipIf(!ready)('3. a link preview with a large picture is as wide as the picture; a thumbnail stays a thumbnail', async () => {
  const reference = await demo.website.send('<callout accent="#f59e0b">\nPreview reference\n</callout>')
  const host = await demo.website.send({ content: 'Pictures for the previews', files: [new AttachmentBuilder(png(1200, 630, GREEN), { name: 'og.png' }), new AttachmentBuilder(png(120, 120, ORANGE), { name: 'icon.png' })] })
  const [og, icon] = [...host.attachments.values()].map((a) => a.url)
  const title = 'Transaction 27k8qPLoxXVXJd1UAsjYUa9ajRu86cido1PJibiM7HGXnrXieLuTez9RNCaSovxu3Ze1LzCj3zRPMBuh4qtuwmSb'
  const large = await demo.website.send({ content: 'https://explorer.example/tx/27k8q', embeds: [{ title, url: 'https://explorer.example/tx/27k8q', description: 'A swap of four tokens over three programs, signed and settled in one block with a small fee.', image: { url: og!, width: 1200, height: 630 } as never }] })
  const small = await demo.website.send({ content: 'https://docs.example/guide', embeds: [{ title: 'The guide', url: 'https://docs.example/guide', description: 'How to set up the hub on one computer, then add phones and laptops over the private network.', thumbnail: { url: icon!, width: 120, height: 120 } as never }] })
  const seen = await scenes([['3-embed-image-large', large], ['3-embed-image-thumbnail', small]], async (page) => ({
    frame: await rect(page, `#m-${reference.id} .container`),
    text: await rect(page, `#m-${reference.id} .container > .markdown`),
    card: await rect(page, `#m-${large.id} .embed-card`),
    image: await rect(page, `#m-${large.id} .embed-media img`),
    thumb: await page.locator(`#m-${small.id} .embed-thumb img`).count(),
    lane: await rect(page, `#m-${large.id} .embeds`),
  }))
  for (const [where, r] of Object.entries(seen)) {
    // A single image keeps its full size where it fits. On a phone both edges line up with the content
    // of a normal card; on a computer the card is Discord's (MSG-026): its 4px bar is the left edge with
    // 12 after it, and 16 inside the 1px outline on the right.
    const inset = r.text.x - r.frame.x
    const [left, right] = where === '1440' ? [16, 17] : [inset, inset]
    expect(Math.round(r.image.width), where).toBe(Math.min(400, Math.round(r.lane.width - left - right)))
    expect(r.image.x - r.card.x, `${where}: left inset`).toBe(left)
    expect(r.card.right - r.image.right, `${where}: right inset`).toBe(right)
    expect(r.thumb, where).toBe(1)
  }
}, 90_000)

test.skipIf(!ready)('4. a forwarded Components V2 message keeps its text, gallery and buttons', async () => {
  const source = await demo.website.send({ flags: V2, files: [new AttachmentBuilder(png(900, 500, BLUE), { name: 'release.png' })], components: [{ type: 10, content: '## Release notes\nThe hub now keeps uploads in order.' }, { type: 12, items: [{ media: { url: 'attachment://release.png' } }] }, { type: 1, components: [{ type: 2, style: 2, label: 'Open the release', custom_id: 'release-open' }] }] } as never)
  const response = await owner.fetch(`/client/channels/${demo.website.id}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: demo.website.id, message_id: source.id } } })
  expect(response.status).toBe(200)
  const forward = (await response.json()) as { id: string }
  const seen = await scenes([['4-forwarded-v2', forward]], async (page) => {
    const f = page.locator(`#m-${forward.id} .forwarded`)
    return { text: (await f.textContent())?.includes('Release notes') ?? false, pictures: await f.locator('.gallery img').count(), buttons: await f.locator('button.button').count() }
  })
  for (const r of Object.values(seen)) expect(r).toEqual({ text: true, pictures: 1, buttons: 1 })
}, 90_000)

test.skipIf(!ready)('5. a Components V2 message shows only the files its components place', async () => {
  const m = await demo.website.send({ flags: V2, files: [new AttachmentBuilder(png(900, 500, GREEN), { name: 'placed.png' }), new AttachmentBuilder(png(900, 500, ORANGE), { name: 'unplaced.png' })], components: [{ type: 10, content: 'One picture placed, one not' }, { type: 12, items: [{ media: { url: 'attachment://placed.png' } }] }] } as never)
  const seen = await scenes([['5-v2-unplaced-file', m]], async (page) => ({ pictures: await page.locator(`#m-${m.id} img`).evaluateAll((els) => els.map((el) => (el as HTMLImageElement).alt)) }))
  for (const r of Object.values(seen)) expect(r).toEqual({ pictures: ['placed.png'] })
}, 90_000)

test.skipIf(!ready)('6. a message with link previews turned off shows none', async () => {
  const embed = { title: 'Example domain', url: 'https://example.com/', description: 'This domain is for use in illustrative examples in documents.' }
  const off = await demo.website.send({ content: 'Previews off: https://example.com/', embeds: [embed], flags: SUPPRESS_EMBEDS } as never)
  const on = await demo.website.send({ content: 'Previews on: https://example.com/', embeds: [embed] })
  const seen = await scenes([['6-suppressed-embeds-off', off], ['6-suppressed-embeds-on', on]], async (page) => ({ off: await page.locator(`#m-${off.id} .embed-card`).count(), on: await page.locator(`#m-${on.id} .embed-card`).count(), link: await page.locator(`#m-${off.id} a[href="https://example.com/"]`).count() }))
  for (const r of Object.values(seen)) expect(r).toEqual({ off: 0, on: 1, link: 1 })
}, 90_000)
