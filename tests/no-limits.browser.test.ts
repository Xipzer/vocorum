// No limits on Vocorum: a 200 000-character message and a message with 200 pictures open and
// draw in a reasonable time, whatever their text is made of, and show whole.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type Page } from 'playwright-core'
import type { APIAttachment } from 'discord-api-types/v10'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit, type TestDevice } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const SIZE = 200_000

// A small PNG in one colour.
function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

// Repeats `unit` (numbered by {n}) to SIZE characters, then an end mark to look for.
const fill = (unit: (n: number) => string, end: string) => {
  let out = ''
  for (let n = 0; out.length < SIZE - end.length - 2; n++) out += unit(n)
  return `${out.slice(0, SIZE - end.length - 2)}\n\n${end}`
}

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

async function open(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage(); page.setDefaultTimeout(60_000)
  await visit(page, `${owner.origin}/#/`)
  await page.locator('.sidebar .channel').first().waitFor()
  return page
}

const channel = async (name: string) => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id as string

// Milliseconds from opening the channel to the message drawn with its end in it.
async function drawn(page: Page, channelId: string, messageId: string, end: string) {
  return page.evaluate(async ([hash, id, mark]) => {
    const start = performance.now()
    location.hash = hash!
    const done = () => document.getElementById(`m-${id}`)?.textContent?.includes(mark!)
    while (!done()) await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
    return performance.now() - start
  }, [`#/c/${channelId}`, messageId, end])
}

// How fast a page runs right now: a fixed piece of work, timed (about 30 ms on an idle desktop).
// A bound in wall-clock time grows with it, so a loaded machine, which slows the work and the
// message alike, passes and a message that draws slowly on its own account still fails.
const pace = (page: Page) => page.evaluate(() => { const start = performance.now(); let x = 0; for (let i = 0; i < 3e7; i++) x += Math.sqrt(i); return performance.now() - start + (x ? 0 : 1) })
// 4 s at an idle desktop's pace (each opens in 40 to 500 ms there), and as much longer as the
// page was being held up just before or just after.
const allowed = (...paces: number[]) => Math.max(4000, (4000 / 30) * Math.max(...paces))

const SHAPES: Record<string, (n: number) => string> = {
  report: (n) => `## Section ${n}\nThe build **passed** on \`main\` in 4m 12s, see [the run](https://example.com/run/${n}) and src/app/file-${n}.ts.\n- first point, with *emphasis*\n- second point, __underlined__ and ~~struck~~\n\`\`\`ts\nconst value${n} = compute(${n})\n\`\`\`\n| step | ms |\n|---|---|\n| build | ${n} |\n\n`,
  log: (n) => `2026-12-02T10:00:${String(n % 60).padStart(2, '0')}Z INFO worker-${n % 7} handled request ${n} in ${n % 900}ms path=/api/v1/items/${n}\n`,
  'one line': (n) => `word${n % 10} `,
  'one word': (n) => (n * 2654435761 >>> 0).toString(16),
  'code blocks': (n) => (n % 2000 === 0 ? '```ts\n' : n % 2000 === 1999 ? '```\n' : `const value${n} = compute(${n}, 'step') // ${n}\n`),
  'unclosed stars': () => 'a*',
  'unclosed bold': () => '**x ',
  'unclosed ticks': () => '`x ',
  'unclosed fences': (n) => `\`\`\`x${n}\n`,
  'open links': () => '[a](',
  'many underscores': () => '_a ',
}

test.skipIf(!ready)('a 200 000-character message opens whole and quickly, whatever its text', async () => {
  const page = await open()
  const times: Record<string, { ms: number; limit: number }> = {}
  try {
    let before = await pace(page)
    for (const [shape, unit] of Object.entries(SHAPES)) {
      const id = await channel(shape.replace(/\s/g, '-'))
      const end = `END-${shape.replace(/\s/g, '-')}`
      const content = fill(unit, end)
      expect(content.length).toBe(SIZE)
      const message = await t.hub.twin.simulateUserMessage({ channelId: id, userId: t.config.ownerUserId, content })
      const ms = Math.round(await drawn(page, id, message.id, end))
      const after = await pace(page)
      times[shape] = { ms, limit: Math.round(allowed(before, after)) }
      before = after
      // Shown whole: the text drawn holds the message's last characters too.
      expect(await page.locator(`#m-${message.id}`).evaluate((el) => (el.textContent ?? '').length)).toBeGreaterThan(SIZE * 0.4)
    }
  } finally {
    await page.context().close()
  }
  for (const [shape, { ms, limit }] of Object.entries(times)) expect([shape, ms, limit, ms < limit]).toEqual([shape, ms, limit, true])
}, 300_000)

test.skipIf(!ready)('a message with 200 pictures opens in a reasonable time and shows every one', async () => {
  const id = await channel('pictures')
  const attachments: APIAttachment[] = []
  for (let i = 0; i < 200; i++) {
    const saved = await t.hub.attachments.save({ id: generateSnowflake(), filename: `p${i}.png`, contentType: 'image/png', data: png(64, 48, [i, 255 - i, 120]), uploadedBy: 'test' })
    attachments.push({ id: saved.id, filename: saved.filename, size: saved.size, content_type: 'image/png', url: saved.url, proxy_url: saved.url, width: 64, height: 48 })
  }
  const message = await t.hub.twin.simulateUserMessage({ channelId: id, userId: t.config.ownerUserId, content: 'END-pictures', attachments })
  const page = await open()
  try {
    const before = await pace(page)
    const ms = await drawn(page, id, message.id, 'END-pictures')
    const after = await pace(page)
    await page.locator(`#m-${message.id} .media-cell`).nth(199).waitFor({ state: 'attached' })
    expect(await page.locator(`#m-${message.id} .media-cell`).count()).toBe(200)
    expect(ms, `at a pace of ${Math.round(before)} and ${Math.round(after)} ms`).toBeLessThan(allowed(before, after))
    // The pictures far from the view are not asked for (Media.tsx Thumbnail), and each one is drawn as he comes to it.
    const cells = page.locator(`#m-${message.id} .media-cell img`)
    expect(await cells.count()).toBe(200)
    const asked = () => cells.evaluateAll((imgs) => imgs.filter((i) => i.hasAttribute('src')).length)
    await expect.poll(asked).toBeGreaterThan(0)
    expect(await asked()).toBeLessThan(200)
    const seen = await cells.evaluateAll(async (imgs) => {
      let drawn = 0
      for (const img of imgs as HTMLImageElement[]) {
        img.scrollIntoView({ block: 'center' })
        const end = performance.now() + 5000
        while (!(img.hasAttribute('src') && img.complete && img.naturalWidth) && performance.now() < end) await new Promise(requestAnimationFrame)
        if (img.complete && img.naturalWidth) drawn++
      }
      return drawn
    })
    expect(seen).toBe(200)
  } finally {
    await page.context().close()
  }
}, 120_000)

test.skipIf(!ready)('a forum post, a forward note and alt text go whole from their boxes, past the old 2000 and 1024', async () => {
  const general = await channel('whole-text')
  const forum = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'ideas', type: 15 } })).id as string
  const source = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Forward me' } })
  const long = (c: string, n: number) => `${c.repeat(n - 1)}!`
  const page = await open()
  try {
    // A forum post's first message. The hub has it before the page hears back; on a busy machine
    // the answer can come after the reader has moved on (held here until they have), and then it
    // does not take them back to the post.
    await page.evaluate((hash) => { location.hash = hash }, `#/c/${forum}`)
    let moved = () => {}
    const away = new Promise<void>((r) => (moved = r))
    const posting = (u: URL) => u.pathname === `/client/channels/${forum}/threads`
    await page.route(posting, async (route) => {
      const answer = await route.fetch()
      await away
      await route.fulfill({ response: answer })
    })
    const answered = page.waitForResponse((r) => posting(new URL(r.url())) && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'New post' }).click()
    await page.getByRole('textbox', { name: 'Post title' }).fill('A long idea')
    await page.getByRole('textbox', { name: 'First message' }).fill(long('f', 6000))
    await page.getByRole('button', { name: 'Post' }).click()
    await expect.poll(async () => (await t.hub.twin.prisma.message.findMany({ where: { content: { startsWith: 'fff' } } })).map((m) => m.content.length)).toEqual([6000])

    // A forward's note.
    await page.evaluate((hash) => { location.hash = hash }, `#/c/${general}`)
    await page.locator(`#m-${source.id}`).waitFor()
    moved()
    await answered
    await page.unroute(posting)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await page.evaluate(() => location.hash)).toBe(`#/c/${general}`)
    await page.locator(`#m-${source.id}`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Forward' }).click()
    const dialog = page.getByRole('dialog', { name: 'Forward To' })
    await dialog.getByRole('textbox', { name: 'Search' }).fill('whole-text')
    await dialog.getByRole('option', { name: /whole-text/ }).click()
    await dialog.getByRole('textbox', { name: 'Add an optional message' }).fill(long('n', 3000))
    await dialog.getByRole('button', { name: 'Send' }).click()
    await expect.poll(async () => (await t.hub.twin.prisma.message.findMany({ where: { content: { startsWith: 'nnn' } } })).map((m) => m.content.length)).toEqual([3000])

    // An attachment's alt text.
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'chart.png', mimeType: 'image/png', buffer: png(40, 30, [10, 20, 30]) })
    await page.getByRole('button', { name: 'Modify Attachment' }).click()
    const modify = page.getByRole('dialog', { name: 'Modify Attachment' })
    await modify.getByPlaceholder('Add a description').fill(long('d', 1500))
    await modify.getByRole('button', { name: 'Save' }).click()
    await page.locator('.composer textarea').press('Enter')
    await expect.poll(async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: general, attachments: { contains: 'chart.png' } } })).map((m) => (JSON.parse(m.attachments) as Array<{ description?: string }>)[0]?.description?.length)).toEqual([1500])
  } finally {
    await page.context().close()
  }
}, 120_000)
