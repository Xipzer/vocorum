// A message with many pictures sent while they are still going up, as Discord: the message is in
// the chat at once, dimmed, with "Uploading k of 13", the bytes, and Cancel, and the box is
// free for the next one. A file that fails is marked on its tile; the message says which, with one Retry.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CDPSession, Page, Request } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let shots: string[]
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // Screenshots as big as his: a desktop's width, with enough grain that they don't shrink to nothing.
  // Files on disk, as picked: together they are past what the page can be handed in one go.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'))
  shots = await Promise.all(Array.from({ length: 13 }, async (_, i) => {
    const file = path.join(dir, `screenshot-${i + 1}.png`)
    await sharp({ create: { width: 1400, height: 900, channels: 3, background: { r: 40 + i * 12, g: 60, b: 90 }, noise: { type: 'gaussian', mean: 120, sigma: 6 } } }).png().toFile(file)
    return file
  }))
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const chromium = engine !== 'webkit'

// A slow link: the pictures take some twenty seconds. (His was a third of that, which kept a round a minute in each test.)
async function slowLink(p: Page): Promise<CDPSession> {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: 4_000_000, uploadThroughput: 1_500_000 })
  return cdp
}

// The message's tiles in the chat: how many, and how many show a picture now.
const tiles = (p: Page, text: string) =>
  p.evaluate((text) => {
    const row = [...document.querySelectorAll<HTMLElement>('.message')].find((m) => m.querySelector('.markdown')?.textContent?.includes(text))
    // Tiles in view of the chat's scroller: one scrolled out has no picture loaded, on purpose.
    let box: Element | null = row?.parentElement ?? null
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const view = box?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }
    const cells = row ? [...row.querySelectorAll<HTMLElement>('.media-cell')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom }) : []
    const shown = cells.filter((c) => { const img = c.querySelector('img'); return img && img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity !== '0' }).length
    return { row: Boolean(row), cells: cells.length, shown, local: row?.matches('.sending, .uploading') ?? false, status: row?.querySelector('[role=status]')?.textContent ?? '' }
  }, text)

async function open(size: 'phone' | 'desktop') {
  const p = await f.page(size, {}, { touch: size === 'phone' })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const box = p.locator('.composer textarea').first()
  await box.waitFor()
  return { p, box }
}

// What the hub has of these, in its order: it may have posted one by itself, as its last file came (when-uploaded.ts).
const atHub = (p: Page, ...texts: string[]) => p.evaluate(async ([id, texts]) => {
  const { messages } = await fetch(`/client/channels/${id}/messages`).then((r) => r.json()) as { messages: Array<{ content: string; attachments: unknown[] }> }
  return messages.filter((m) => texts.includes(m.content)).map((m) => ({ content: m.content, files: m.attachments.length }))
}, [f.demo.thread.id, texts] as const)

const pick = (p: Page, files = shots) => p.locator('.composer > input[type=file]').first().setInputFiles(files)

test.skipIf(!behaviour)('cancelling an upload returns its words and file ahead of a newer draft, even after reopening the chat', async () => {
  const { p, box } = await open('desktop')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const posts: Request[] = []
  try {
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/messages')) posts.push(r) })
    await p.route('**/client/uploads', async route => {
      // WebKit does not expose the body of a File-backed XHR to Playwright.
      if (route.request().headers()['x-filename'] === 'first.txt') await held
      await route.continue()
    })
    const add = (name: string) => p.locator('.composer > input[type=file]').first().setInputFiles({
      name: `${name}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`${name} bytes`),
    })
    await add('first')
    await box.fill('Original')
    await box.press('Enter')
    const row = p.locator('.message.uploading').filter({ hasText: 'Original' })
    await row.waitFor()
    await box.fill('Original with new details')
    await add('second')
    const files = p.locator('.composer-box .upload-tile')
    const names = () => files.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
    await expect.poll(names).toEqual(['second.txt'])
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
    await expect.poll(() => box.inputValue()).toBe('')
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.thread.id)
    await expect.poll(() => box.inputValue()).toBe('Original with new details')
    expect(await names()).toEqual(['second.txt'])
    await row.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box.inputValue()).toBe('Original\nOriginal with new details')
    release()
    await expect.poll(names).toEqual(['first.txt', 'second.txt'])
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    expect(posts).toHaveLength(0)
    await p.reload()
    await expect.poll(() => box.inputValue()).toBe('Original\nOriginal with new details')
    await expect.poll(names).toEqual(['first.txt', 'second.txt'])
  } finally { release(); await p.unrouteAll({ behavior: 'wait' }); await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour || !chromium)(`${size}: 13 big screenshots on a slow link are in the chat at once, dimmed, "Uploading k of 13" with the bytes and Cancel; every tile shows its picture from the file`, async () => {
    const { p, box } = await open(size)
    try {
      await slowLink(p)
      const text = `Thirteen shots ${size}`
      await pick(p)
      await box.fill(text)
      const sent = Date.now()
      if (size === 'phone') await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).first().tap()
      else await box.press('Enter')
      // At once: the message in the chat, sending, with its pictures from the files.
      await expect.poll(() => tiles(p, text), { timeout: 2000 }).toMatchObject({ row: true, local: true })
      await expect.poll(async () => { const t = await tiles(p, text); return t.cells >= 4 && t.shown === t.cells }, { timeout: 4000 }).toBe(true)
      expect(Date.now() - sent).toBeLessThan(5000)
      const row = p.locator('.message').filter({ hasText: text })
      const status = row.getByRole('status')
      await expect.poll(() => status.textContent(), { timeout: 3000 }).toMatch(/Uploading \d+ of 13 files · [\d.]+ of [\d.]+ MB/)
      await row.locator('.upload-state').getByRole('progressbar').waitFor()
      await row.getByRole('button', { name: 'Cancel' }).waitFor()
      // The box is free for the next message, as on Discord.
      expect(await box.inputValue()).toBe('')
      // Until the hub has it, and after: never a grey tile.
      const blank: string[] = []
      const deadline = Date.now() + 120_000
      for (;;) {
        const now = await tiles(p, text)
        if (now.shown < now.cells) blank.push(`${now.cells - now.shown} of ${now.cells}, ${now.local ? 'sending' : 'sent'}: ${now.status}`)
        if (!now.local && now.row) break
        if (Date.now() > deadline) throw new Error(`still sending after 120 s: ${now.status}`)
        await p.waitForTimeout(150)
      }
      for (let i = 0; i < 20; i++) {
        const now = await tiles(p, text)
        if (now.shown < now.cells) blank.push(`${now.cells - now.shown} of ${now.cells}, ${now.local ? 'sending' : 'sent'}: ${now.status}`)
        await p.waitForTimeout(150)
      }
      expect(blank).toEqual([])
    } finally { await p.context().close() }
  }, 200_000)
}

test.skipIf(!behaviour)('desktop: a file that fails is marked on its tile and named on the message; Retry sends it alone, and the message goes whole', async () => {
  const { p, box } = await open('desktop')
  const tries = new Map<string, number>()
  try {
    await p.route('**/client/uploads**', async (r) => {
      const name = decodeURIComponent(new URL(r.request().url()).searchParams.get('filename') ?? r.request().headers()['x-filename'] ?? '')
      // A part of an upload that has begun: files still on their way when one failed go on.
      if (!name) return r.continue()
      tries.set(name, (tries.get(name) ?? 0) + 1)
      // Slow enough that the message is sent while they go up.
      await new Promise((done) => setTimeout(done, 1500))
      if (name === 'screenshot-7.png' && tries.get(name) === 1) return r.fulfill({ status: 500, body: 'disk full' })
      await r.continue()
    })
    const posts: Request[] = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(`/client/channels/${f.demo.thread.id}/messages`)) posts.push(r) })
    const text = 'Thirteen shots, one fails'
    await pick(p)
    await box.fill(text)
    await box.press('Enter')
    const row = p.locator('.message').filter({ hasText: text })
    // The message says what went wrong, on one line with a red edge, and the tile that failed says so.
    const note = row.getByRole('alert').filter({ hasText: 'screenshot-7.png was not uploaded' })
    await note.waitFor({ timeout: 30_000 })
    // The red row (ErrorRow): Retry first.
    expect(await note.getAttribute('class')).toContain('error-row')
    expect((await note.getByRole('button').allInnerTexts()).map((t) => t.trim())).toEqual(['Retry', 'Cancel'])
    const failed = row.locator('.media-cell.upload-failed')
    expect(await failed.count()).toBe(1)
    expect(await failed.locator('.failed-mark').getAttribute('aria-label')).toBe('screenshot-7.png was not uploaded')
    expect(posts).toEqual([])
    const before = new Map(tries)
    await note.getByRole('button', { name: 'Retry' }).click()
    // The hub's copy: the message whole, its 13 files.
    await expect.poll(() => p.evaluate((text) => {
      const row = [...document.querySelectorAll('.message:not(.uploading):not(.sending)')].find((m) => m.querySelector('.markdown')?.textContent?.includes(text))
      return row?.querySelectorAll('.media-cell').length ?? 0
    }, text), { timeout: 30_000 }).toBe(13)
    // Only that file went again, and the message is there once, whether the page or the hub was first to send it.
    for (const [name, n] of tries) expect(n - (before.get(name) ?? 0), name).toBe(name === 'screenshot-7.png' ? 1 : 0)
    expect(posts.length).toBeLessThanOrEqual(1)
    expect(await row.count()).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !chromium)('desktop: a second message sent while the first one\'s files go up waits behind it, in order in the chat and at the hub, never refused', async () => {
  const { p, box } = await open('desktop')
  try {
    await slowLink(p)
    const first = 'Thirteen shots, then a follow-up', second = 'and one more thing about them'
    await pick(p)
    await box.fill(first)
    await box.press('Enter')
    await p.locator('.message.uploading').filter({ hasText: first }).waitFor({ timeout: 3000 })
    await box.fill(second)
    await box.press('Enter')
    // In the chat at once, under the first, saying it waits for it; the box is free; nothing refused.
    const next = p.locator('.message').filter({ hasText: second })
    await next.getByRole('status').filter({ hasText: 'Sends after the message above' }).waitFor({ timeout: 3000 })
    expect(await box.inputValue()).toBe('')
    expect(await p.getByText('Wait until the message above').count()).toBe(0)
    const order = () => p.evaluate(([a, b]) => {
      const rows = [...document.querySelectorAll('.message')].map((m) => m.querySelector('.markdown')?.textContent ?? '')
      return [rows.findIndex((t) => t.includes(a!)), rows.findIndex((t) => t.includes(b!))]
    }, [first, second])
    const [a, b] = await order()
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThan(a!)
    // It goes only when the first has: the hub has them in that order, each once.
    const sent = () => atHub(p, first, second)
    await expect.poll(async () => (await sent()).length, { timeout: 150_000 }).toBe(2)
    expect(await sent()).toEqual([{ content: first, files: 13 }, { content: second, files: 0 }])
    const [x, y] = await order()
    expect(y).toBeGreaterThan(x!)
  } finally { await p.context().close() }
}, 200_000)

test.skipIf(!behaviour || !chromium)('desktop: a second message with files of its own, sent while the first one\'s go up, waits behind it with its own upload line and goes second', async () => {
  const { p, box } = await open('desktop')
  try {
    await slowLink(p)
    const first = 'Thirteen shots first', second = 'two more after them'
    await pick(p)
    await box.fill(first)
    await box.press('Enter')
    await p.locator('.message.uploading').filter({ hasText: first }).waitFor({ timeout: 3000 })
    await pick(p, shots.slice(0, 2))
    await box.fill(second)
    await box.press('Enter')
    const next = p.locator('.message.uploading').filter({ hasText: second })
    await next.locator('.upload-state').filter({ hasText: /Uploading \d+ of 2 files/ }).waitFor({ timeout: 3000 })
    expect(await box.inputValue()).toBe('')
    expect(await p.getByText('Wait until the message above').count()).toBe(0)
    const sent = () => atHub(p, first, second)
    await expect.poll(async () => (await sent()).length, { timeout: 180_000 }).toBe(2)
    expect(await sent()).toEqual([{ content: first, files: 13 }, { content: second, files: 2 }])
  } finally { await p.context().close() }
}, 240_000)

test.skipIf(!behaviour)('desktop: the hub\'s pictures slow to come (made on first view): the sent message keeps the pictures from the files, never grey tiles', async () => {
  const { p, box } = await open('desktop')
  try {
    // The hub makes a preview on first view, two at a time: here each takes 4 s.
    await p.route('**/attachments/**', async (r) => { await new Promise((done) => setTimeout(done, 4000)); await r.continue() })
    const text = 'Thirteen shots, slow previews'
    await pick(p)
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count(), { timeout: 30_000 }).toBe(0)
    await box.fill(text)
    await box.press('Enter')
    const blank: number[] = []
    const until = Date.now() + 6000
    await expect.poll(async () => (await tiles(p, text)).cells, { timeout: 5000 }).toBeGreaterThan(5)
    await p.waitForTimeout(800)
    while (Date.now() < until) {
      const now = await tiles(p, text)
      expect(now.cells).toBeGreaterThan(5)
      blank.push(now.cells - now.shown)
      await p.waitForTimeout(150)
    }
    expect(blank.filter((n) => n > 0)).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

// The hub gives a file's address with a time in it. The one from its upload and the one in its message are the same, or the page fetches the picture twice.
test.skipIf(!behaviour)('phone: the hub\'s copy of a picture just sent is loaded once', async () => {
  const { p, box } = await open('phone')
  try {
    const asked: string[] = []
    p.on('request', (r) => { if (r.resourceType() === 'image' && /\/attachments\/.*\/once-\d/.test(r.url())) asked.push(new URL(r.url()).pathname) })
    await p.locator('.composer > input[type=file]').first().setInputFiles([1, 2].map((n) => ({ name: `once-${n}.png`, mimeType: 'image/png', buffer: fs.readFileSync(shots[n]!) })))
    // A second further on, as a message is always sent later than its files went up.
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count(), { timeout: 30_000 }).toBe(0)
    await p.waitForTimeout(1500)
    const text = 'Two pictures, each once'
    await box.fill(text)
    await box.press('Enter')
    await expect.poll(async () => (await atHub(p, text)).length, { timeout: 30_000 }).toBe(1)
    await expect.poll(() => new Set(asked).size, { timeout: 10_000 }).toBe(2)
    await p.waitForTimeout(1500)
    expect(asked).toHaveLength(2)
  } finally { await p.context().close() }
}, 90_000)
