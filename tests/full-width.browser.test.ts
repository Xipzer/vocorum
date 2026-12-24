// Chat text uses the whole lane at every window size, as in Discord: a paragraph, the steps, a
// quote, a relay line, a forward and the message box end 26px from the lane's right
// edge (Discord's 16px of message padding and our 10px scrollbar gutter), on a 4K screen too.
// Embeds and pictures keep Discord's own sizes, and a code block stops at Discord's 1280. Needs `pnpm build:web` and a Playwright Chromium.
//
// FULL_WIDTH_DIST  another build's web/dist, drawn with the same thread for stills (checks skipped)
// FULL_WIDTH_SHOTS a folder for stills: <stage>-<width>.png
// FULL_WIDTH_STAGE the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { AttachmentBuilder, EmbedBuilder, type Message, type ThreadChannel } from 'discord.js'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const other = process.env['FULL_WIDTH_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['FULL_WIDTH_SHOTS']
const stage = process.env['FULL_WIDTH_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath) && fs.existsSync(path.join(webDir, 'index.html'))

// Discord's text ends this far from the lane's right edge.
const PAD = 26

function png(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set([40, 110, 170], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

const LONG = 'The survey crew labelled the gate, the footbridge and the trees by the station, then walked the river path twice to check the map against the ground. '

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string
let thread: ThreadChannel
const sent: Record<string, Message> = {}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Lane desk')).cookie!
  thread = await demo.kimaki.threads.create({ name: 'Survey the footbridge' })
  sent['paragraph'] = await thread.send(LONG.repeat(8))
  sent['steps'] = await thread.send([`-# ┣ shell _Read the survey notes. ${LONG.repeat(6)}_`, '-# ┣ read _notes/footbridge.md_'].join('\n'))
  sent['quote'] = await thread.send(`> ${LONG.repeat(6)}\nThe map is ready.`)
  sent['code'] = await thread.send(['```', Array.from({ length: 4 }, (_, i) => `step ${i}: ${'survey the footbridge and the gate by the station, '.repeat(12)}`).join('\n'), '```'].join('\n'))
  sent['relay'] = await thread.send(`-# » **CLI:** ${LONG.repeat(6)}`)
  sent['embed'] = await thread.send({ embeds: [new EmbedBuilder().setTitle('Survey report').setDescription(LONG.repeat(4)).setColor(0x5865f2)] })
  sent['image'] = await thread.send({ content: 'The footbridge from the river path.', files: [new AttachmentBuilder(png(1600, 900), { name: 'footbridge.png' })] })
  const owner = await pairedDevice(hub, 'Forwarder')
  const response = await owner.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: thread.id, message_id: sent['paragraph'].id } } })
  sent['forward'] = (await response.json()) as Message
  await thread.send('The map is ready.')
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(width: number, height: number): Promise<Page> {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await ctx.newPage()
  p.setDefaultTimeout(8000)
  await visit(p, `${origin}/#/c/${thread.id}`)
  await p.locator(`[id="m-${sent['image']!.id}"] img`).first().waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

// How far an element's box, and the furthest of its text, end from the lane's right edge.
const gaps = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => {
  const lane = el.closest('.messages')!.getBoundingClientRect().right
  const range = document.createRange(); range.selectNodeContents(el)
  const ink = Math.max(...[...range.getClientRects()].map((r) => r.right))
  return { box: Math.round(lane - el.getBoundingClientRect().right), text: Math.round(lane - ink) }
})

for (const [width, height] of [[3840, 2160], [2560, 1440], [1440, 900]] as const) {
  test.skipIf(!ready)(`at ${width}x${height} chat text runs to the lane's edge, and embeds and pictures keep Discord's sizes`, async () => {
    const p = await open(width, height)
    try {
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        await p.locator(`[id="m-${sent['paragraph']!.id}"]`).scrollIntoViewIfNeeded()
        await p.waitForTimeout(300)
        await p.screenshot({ path: path.join(shots, `${stage}-${width}.png`), animations: 'disabled', caret: 'hide' })
      }
      if (other) return
      // The tool lines fold into the steps under the message before them.
      await p.locator('button.steps', { hasText: 'notes/footbridge.md' }).click()
      const at = (key: string, selector: string) => `[id="m-${sent[key]!.id}"] ${selector}`
      const lines: Array<[string, string]> = [
        ['paragraph', at('paragraph', '.message-body > .markdown')],
        ['steps', '.steps-list .markdown:has-text("Read the survey notes")'],
        ['quote', at('quote', 'blockquote')],
        ['another agent\'s line', at('relay', '.message-body > .steps')],
        ['forward', at('forward', '.forwarded-body > .markdown')],
      ]
      // Each box ends at the message's padding, and its wrapped text within a word of it.
      const off: string[] = []
      for (const [name, selector] of lines) {
        await p.locator(selector).first().waitFor()
        const gap = await gaps(p, selector)
        if (Math.abs(gap.box - PAD) > 1 || gap.text >= PAD + 120) off.push(`${name}: box ${gap.box}px, text ${gap.text}px from the lane's edge`)
      }
      expect(off, `at ${width}`).toEqual([])
      // A code block runs the lane up to Discord's 1280 (measured on its desktop app in a 2198 lane).
      await p.locator(at('code', '.codeblock')).first().waitFor()
      const code = await gaps(p, at('code', '.codeblock'))
      const codeWidth = (await p.locator(at('code', '.codeblock')).first().boundingBox())!.width
      expect(codeWidth === 1280 || Math.abs(code.box - PAD) <= 1, `code block at ${width}: ${codeWidth}px wide, ${code.box}px from the lane's edge`).toBe(true)
      if (width >= 2560) expect(codeWidth, `code block at ${width}`).toBe(1280)
      // The message box runs the lane too: its field ends where the lane's content does.
      const field = await p.locator('.composer').first().evaluate((el) => Math.round(el.closest('.chat')!.getBoundingClientRect().right - el.getBoundingClientRect().right))
      expect(field, `message box at ${width}`).toBeLessThanOrEqual(PAD)

      // Discord's own sizes: an embed card at most 520px, a picture at most 550px, at every width.
      const embed = await p.locator(`[id="m-${sent['embed']!.id}"] .embed-card`).first().boundingBox()
      expect(embed!.width).toBeLessThanOrEqual(520)
      expect(embed!.width).toBeGreaterThan(400)
      const image = await p.locator(`[id="m-${sent['image']!.id}"] img`).first().boundingBox()
      expect(image!.width).toBeLessThanOrEqual(550)
      expect(image!.width).toBeGreaterThan(400)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}
