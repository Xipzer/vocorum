// Touch screens, as Discord's app: only what was written is selectable (a message's text, its
// code, what is being typed); the app's own chrome is not, and a selection cannot start in it and
// run into a message. A desktop keeps its selection as it was.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let thread: Awaited<ReturnType<typeof demo.kimaki.threads.create>>

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'no-select')
  thread = await demo.kimaki.threads.create({ name: 'Selecting on a phone' })
  for (let i = 0; i < 6; i++) await thread.send(`Paragraph ${i} of what the agent wrote, long enough to wrap onto a second line on a phone.`)
  await thread.send('Some code:\n```ts\nconst answer = 42\n```')
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(touch: boolean) {
  const ctx = await browser.newContext({ viewport: touch ? { width: 402, height: 874 } : { width: 1440, height: 900 }, hasTouch: touch, isMobile: touch, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${thread.id}`)
  await page.locator('.chat-history .message', { hasText: 'const answer' }).waitFor()
  return page
}
// Computed user-select (and its prefixed twin) for the first match of each selector.
const select = (page: Page, selectors: string[]) => page.evaluate((selectors) => Object.fromEntries(selectors.map((s) => {
  const el = document.querySelector(s)
  if (!el) return [s, 'missing']
  const c = getComputedStyle(el)
  return [s, `${c.userSelect}/${c.getPropertyValue('-webkit-user-select')}/${c.getPropertyValue('-webkit-touch-callout') || '-'}`]
})), selectors)
function png() {
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) { c ^= byte; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1 } return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1'); const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0); return Buffer.concat([head, body, tail]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(8, 0); header.writeUInt32BE(8, 4); header.set([8, 2, 0, 0, 0], 8)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(24).fill(120)]))))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

const CHROME = ['.chat-header', '.chat-header .chat-title', '.sidebar', '.rail', '.message-head', '.message-head .author', '.message-head .message-time', '.footer > .status-line', '.composer-box', '.composer .icon-button', '.upload-row', '.upload-thumb', '.attach-sheet', '.attach-bar button']
const TEXT = ['.message .markdown', '.message .markdown code', '.composer textarea']

test.skipIf(!ready)('phone: the chrome is unselectable with no callout; message text and the box are selectable', async () => {
  const page = await open(true)
  await page.locator('.composer input[type=file]').setInputFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: png() }])
  await page.locator('.upload-row .upload-thumb').waitFor()
  await page.getByRole('button', { name: 'Add to message' }).tap()
  await page.locator('.attach-sheet').waitFor()
  const chrome = await select(page, CHROME)
  // Chromium has no -webkit-touch-callout (WebKit's own): it reads '-' here.
  for (const s of CHROME) expect(chrome[s], s).toMatch(/^none\/none\/(none|-)$/)
  const text = await select(page, TEXT)
  for (const s of TEXT) expect(text[s], s).toMatch(/^text\/text\//)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('phone: a drag from the header into a message selects nothing outside the message', async () => {
  const page = await open(true)
  const from = (await page.locator('.chat-header .chat-title').boundingBox())!
  const to = (await page.locator('.message .markdown', { hasText: 'Paragraph 3' }).boundingBox())!
  await page.mouse.move(from.x + 10, from.y + from.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + 10 + ((to.x + 60 - from.x - 10) * i) / 8, from.y + ((to.y + 10 - from.y) * i) / 8)
  await page.mouse.up()
  const outside = await page.evaluate(() => {
    const sel = getSelection()!
    if (!sel.rangeCount || sel.isCollapsed) return []
    const range = sel.getRangeAt(0), out: string[] = []
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    for (let n = walker.currentNode; n; n = walker.nextNode()!) if (n.nodeType === 3 && n.textContent!.trim() && range.intersectsNode(n) && !n.parentElement!.closest('.message .markdown')) out.push(n.textContent!.trim().slice(0, 30))
    return out
  })
  expect(outside).toEqual([])
  // A long press's selection inside the text stays possible.
  const ok = await page.locator('.message .markdown', { hasText: 'Paragraph 3' }).evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); getSelection()!.removeAllRanges(); getSelection()!.addRange(r); return getSelection()!.toString() })
  expect(ok).toContain('Paragraph 3')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('desktop: selection as before', async () => {
  const page = await open(false)
  const s = await select(page, ['.chat-header .chat-title', '.message-head .author', '.message .markdown'])
  expect(s['.chat-header .chat-title']).toMatch(/^auto\//)
  expect(s['.message-head .author']).toMatch(/^auto\//)
  expect(s['.message .markdown']).toMatch(/^auto\//)
  await page.context().close()
}, 60_000)
