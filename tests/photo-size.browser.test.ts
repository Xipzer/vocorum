// On mobile data a large photo goes up at 3840 px and about 1 MB, on Wi-Fi as it is, unless he chose otherwise
// (web/src/photo-size.ts). An app that has no size of its own to give hands the page a picture, and the page sends it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

// What it keeps of the pictures made here would count against the pages.
sharp.cache(false)
sharp.concurrency(1)

let f: Fold, whole: Buffer, given: Buffer
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-size-'))
/** Soft shapes with grain on them, as a photo has. */
async function grainy(width: number, height: number) {
  const noise = await sharp({ create: { width, height, channels: 3, background: '#777', noise: { type: 'gaussian', mean: 128, sigma: 14 } } }).png({ compressionLevel: 1 }).toBuffer()
  const shapes = Buffer.from(`<svg width="${width}" height="${height}"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#1b3a5c"/><stop offset="1" stop-color="#e0b27a"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="50%" cy="40%" r="25%" fill="#a33"/></svg>`)
  return sharp(await sharp(shapes).jpeg({ quality: 95 }).toBuffer()).composite([{ input: noise, blend: 'soft-light' }])
}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const picture = await sharp(await (await grainy(2720, 4836)).png({ compressionLevel: 1 }).toBuffer())
  whole = await picture.clone().jpeg({ quality: 90 }).toBuffer()
  given = await picture.clone().resize(2160, 3840).jpeg({ quality: 92 }).toBuffer()
  fs.writeFileSync(path.join(dir, 'large.jpg'), whole)
  fs.writeFileSync(path.join(dir, 'fits.jpg'), await (await grainy(2100, 3800)).jpeg({ quality: 95 }).toBuffer())
  fs.writeFileSync(path.join(dir, 'screen.png'), await (await grainy(1000, 4400)).png({ compressionLevel: 1 }).toBuffer())
}, 180_000)
afterAll(async () => { fs.rmSync(dir, { recursive: true, force: true }); if (f) await f.stop() })

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const APP = `(() => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const told = window.photos_ = { asked: [], ready: [], sizes: [] }
  const all = Array.from({ length: 6 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 2720, height: 4836, created: 1765500000000 - i * 600000, name: 'IMG_' + i + (i === 5 ? '.png' : '.jpg') }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'photos_status') return 'granted'
    if (cmd === 'photos_recent') return args.before === undefined ? all : []
    if (cmd === 'photos_pick') return ['IMG_10.jpg', 'IMG_11.png'].map((name, i) => ({ id: 'U' + i, kind: 'image', width: 0, height: 0, created: 1765500000000, name }))
    if (cmd === 'photos_get') return all.filter((p) => args.ids.includes(p.id))
    if (cmd === 'photos_ready') return void (told.ready.push(args.ids), told.sizes.push([cmd, args.longest, args.quality]))
    if (cmd === 'photos_upload') {
      told.asked.push(args.id)
      told.sizes.push([cmd, args.longest, args.quality])
      const r = await fetch('/client/uploads', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'image/jpeg', 'x-filename': args.filename }, body: new Uint8Array(4000) })
      return r.json()
    }
    if (cmd === 'photos_upload_cancel') return
    return invoke(cmd, args)
  }
})()`
const box = (p: Page) => p.locator('.composer textarea').first()
const app_ = (p: Page) => p.evaluate(() => (window as unknown as { photos_: { asked: string[]; ready: string[][]; sizes: Array<[string, number?, number?]> } }).photos_)
const network = (p: Page, path: string) => p.evaluate((path) => { window.dispatchEvent(new CustomEvent('vocorum:network', { detail: { path } })) }, path)

async function open(name: string, quality?: string, ...more: string[]) {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick', 'photos-ready', 'photos-edit', ...more] })
  await p.addInitScript(APP)
  if (quality) await p.addInitScript((quality) => localStorage.setItem('photos:quality', quality), quality)
  await p.context().route('**/app/photos/thumb/**', (r) => /edit=1/.test(r.request().url()) ? r.fulfill({ contentType: 'image/jpeg', body: given }) : r.fulfill({ contentType: 'image/png', body: PIXEL }))
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  await f.go(p, `#/c/${thread.id}`)
  await box(p).waitFor()
  return { p, thread }
}
async function pick(p: Page, ...which: number[]) {
  if (!await p.locator('.attach-tile img').count()) await p.locator('.composer .icon-button.attach').first().tap()
  await p.locator('.attach-tile img').first().waitFor()
  for (const n of which) await p.locator('.attach-tile:not(.camera)').nth(n).evaluate((e: HTMLElement) => e.click())
  await expect.poll(() => p.locator('.upload-row > .upload-thumb, .composer-box .upload-tile').count()).toBe(which.length)
}
async function send(p: Page, thread: { messages: { fetch: (o: { limit: number }) => Promise<Map<string, { content: string; attachments: Map<string, { name: string; size: number; width: number | null; height: number | null }> }>> } }, words: string) {
  await box(p).fill(words)
  await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
  const there = async () => [...(await thread.messages.fetch({ limit: 5 })).values()].find((m) => m.content === words)
  await expect.poll(async () => (await there())?.attachments.size ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
  return [...(await there())!.attachments.values()].map(({ name, size, width, height }) => ({ name, size, width, height }))
}

test.skipIf(!behaviour)('on mobile data the photos he ticks go up at 3840 px; a screenshot goes as it is', async () => {
  const { p, thread } = await open('Mobile data')
  try {
    await network(p, 'up cellular,other')
    await pick(p, 0, 1, 5)
    const got = await send(p, thread, 'From the road')
    expect(got.map((a) => a.name)).toEqual(['IMG_0.jpg', 'IMG_1.jpg', 'IMG_5.png'])
    for (const a of got.slice(0, 2)) {
      expect([a.width, a.height]).toEqual([2160, 3840])
      expect(a.size).toBeGreaterThan(200_000)
      expect(a.size).toBeLessThan(given.length)
    }
    // The app was asked for the screenshot only, and got no original of the others ready.
    expect((await app_(p)).asked).toEqual(['P5'])
    expect((await app_(p)).ready.flat().filter((id) => id !== 'P5')).toEqual([])
    // Off the page's own thread.
    expect(p.workers().filter((w) => /photo-shrink/.test(w.url())).length).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('on Wi-Fi the app sends each as it is, and one that began so goes on so', async () => {
  const { p, thread } = await open('Wi-Fi')
  try {
    await network(p, 'up wifi')
    await pick(p, 0)
    await expect.poll(async () => (await app_(p)).ready.at(-1)).toEqual(['P0'])
    await send(p, thread, 'From home')
    expect((await app_(p)).asked).toEqual(['P0'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he chose wins: the best quality on mobile data, less data on Wi-Fi', async () => {
  for (const [quality, path, asked] of [['best', 'up cellular', ['P0']], ['saver', 'up wifi', []]] as const) {
    const { p, thread } = await open(`Chosen ${quality}`, quality)
    try {
      await network(p, path)
      await pick(p, 0)
      await send(p, thread, `As ${quality}`)
      expect((await app_(p)).asked, quality).toEqual(asked)
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!behaviour)('an app with a size of its own to give is told it, and the page makes none', async () => {
  const { p, thread } = await open('App makes it', undefined, 'photos-size')
  try {
    await network(p, 'up cellular')
    await pick(p, 0)
    await send(p, thread, 'By the app')
    const { asked, sizes } = await app_(p)
    expect(asked).toEqual(['P0'])
    expect(sizes.filter(([cmd]) => cmd === 'photos_upload')).toEqual([['photos_upload', 3840, 0.8]])
    expect(sizes.filter(([cmd]) => cmd === 'photos_ready').at(-1)).toEqual(['photos_ready', 3840, 0.8])
    expect(p.workers().filter((w) => /photo-shrink/.test(w.url())).length).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a photo of the system\'s own picker comes without a size: the app that makes it smaller is asked to, an older one sends it as it is', async () => {
  for (const [features, longest, quality] of [[['photos-size'], 3840, 0.8], [[], undefined, undefined]] as const) {
    const name = `Picker ${features.length}`
    const { p, thread } = await open(name, undefined, ...features)
    try {
      await network(p, 'up cellular')
      await p.locator('.composer .icon-button.attach').first().tap()
      await p.getByRole('button', { name: 'Photos', exact: true }).first().tap()
      await expect.poll(() => p.locator('.upload-row > .upload-thumb, .composer-box .upload-tile').count()).toBe(2)
      await send(p, thread, name)
      const { asked, sizes } = await app_(p)
      expect([...asked].sort(), name).toEqual(['U0', 'U1'])
      const uploads = sizes.filter(([cmd]) => cmd === 'photos_upload')
      expect(uploads[asked.indexOf('U0')], name).toEqual(['photos_upload', longest, quality])
      // A screenshot goes as it is.
      expect(uploads[asked.indexOf('U1')], name).toEqual(['photos_upload', undefined, undefined])
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!behaviour)('a picture from the camera or from Files follows the same rule', async () => {
  const { p, thread } = await open('Files')
  try {
    await network(p, 'up cellular')
    await p.locator('input[type=file]:not([accept*="video"]), input[type=file]').first().setInputFiles(['large.jpg', 'fits.jpg', 'screen.png'].map((name) => path.join(dir, name)))
    const got = await send(p, thread, 'Three files')
    const [large, fits, screen] = ['large.jpg', 'fits.jpg', 'screen.png'].map((name) => got.find((a) => a.name === name)!)
    expect([large!.width, large!.height]).toEqual([2160, 3840])
    expect(large!.size).toBeLessThan(whole.length / 2)
    expect(fits!.size).toBe(fs.statSync(path.join(dir, 'fits.jpg')).size)
    expect(screen!.size).toBe(fs.statSync(path.join(dir, 'screen.png')).size)
    expect((await app_(p)).asked).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a page that starts without a word of the app takes the last one it had, unless the hub is near', async () => {
  const { p } = await open('Starts')
  try {
    await network(p, 'up cellular')
    expect(await p.evaluate(() => localStorage.getItem('network:last'))).toBe('cellular')
    await network(p, 'down ')
    expect(await p.evaluate(() => localStorage.getItem('network:last'))).toBe('cellular')
    for (const [delay, asked] of [[60, []], [0, ['P0']]] as const) {
      await p.context().unroute('**/client/auth/status').catch(() => {})
      if (delay) await p.context().route('**/client/auth/status', async (r) => { await new Promise((go) => setTimeout(go, delay)); await r.continue().catch(() => {}) })
      // As fast an answer as on his own network, whatever this computer does beside it.
      if (!delay) await p.addInitScript(() => { const now = performance.now.bind(performance); performance.now = () => now() / 20 })
      await p.reload()
      await box(p).waitFor()
      await p.waitForTimeout(1000)
      const words = `Started ${delay}`
      const thread = await f.demo.kimaki.threads.create({ name: words })
      await thread.send('Ready')
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, thread.id)
      await p.waitForTimeout(500)
      await pick(p, 0)
      await send(p, thread, words)
      expect((await app_(p)).asked, `answer after ${delay} ms`).toEqual(asked)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('eight photos on a line that brings nothing, and he leaves a second after Send: the app has all eight in the one request', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick', 'photos-ready', 'photos-edit', 'away-files', 'away-left'] })
  const app = { version: 0, size: 0, bytes: Buffer.alloc(0) }
  await p.context().exposeFunction('left_', (version: number, at: number, size: number, bytes: string) => {
    if (!at) Object.assign(app, { version, size, bytes: Buffer.alloc(0) })
    if (version === app.version) app.bytes = Buffer.concat([app.bytes, Buffer.from(bytes, 'base64')])
  })
  await p.addInitScript(APP.replace('length: 6', 'length: 8').replace("(i === 5 ? '.png' : '.jpg')", "'.jpg'"))
  await p.addInitScript(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__, invoke = tauri.invoke
    tauri.invoke = async (cmd, args, options) => {
      if (cmd === 'away_keep' || cmd === 'away_let_go') return null
      if (cmd !== 'away_left') return invoke(cmd, args, options)
      const h = (options as { headers: Record<string, string> }).headers, piece = new Uint8Array(args as ArrayBuffer)
      let bytes = ''
      for (let i = 0; i < piece.length; i += 30_000) bytes += btoa(String.fromCharCode(...piece.subarray(i, i + 30_000)))
      return (window as unknown as { left_: (...a: unknown[]) => Promise<void> }).left_(Number(h['x-version']), Number(h['x-at']), Number(h['x-size']), bytes)
    }
  })
  await p.addInitScript(() => {
    const w = window as unknown as { made_: number; Worker: typeof Worker }, Own = w.Worker
    w.made_ = 0
    w.Worker = class extends Own {
      constructor(...a: ConstructorParameters<typeof Worker>) {
        super(...a)
        this.addEventListener('message', (e) => { if ((e.data as { small?: Blob } | null)?.small) w.made_++ })
      }
    }
  })
  await p.context().route('**/app/photos/thumb/**', (r) => /edit=1/.test(r.request().url()) ? r.fulfill({ contentType: 'image/jpeg', body: given }) : r.fulfill({ contentType: 'image/png', body: PIXEL }))
  const thread = await f.demo.kimaki.threads.create({ name: 'Eight photos' })
  await thread.send('Ready')
  await f.go(p, `#/c/${thread.id}`)
  await box(p).waitFor()
  try {
    await network(p, 'up cellular')
    // Every byte stands still on its way.
    await p.context().route(/\/client\/(uploads|channels\/\d+\/messages$)/, (r) => { if (r.request().method() === 'GET') void r.fallback() })
    await pick(p, 0, 1, 2, 3, 4, 5, 6, 7)
    // He chooses for as long as they take.
    await expect.poll(() => p.evaluate(() => (window as unknown as { made_: number }).made_), { timeout: 60_000 }).toBe(8)
    await box(p).fill('All of them')
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await p.waitForTimeout(1000)
    await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const head = () => JSON.parse(app.bytes.subarray(4, 4 + app.bytes.readUInt32BE()).toString()) as { messages: Array<{ content: string }>; files: Array<{ size: number }> }
    await expect.poll(() => app.size > 1_000_000 && app.bytes.length === app.size, { timeout: 15_000 }).toBe(true)
    expect(head().messages.map((m) => m.content)).toEqual(['All of them'])
    expect(head().files.length).toBe(8)
    // iOS brings it.
    const r = await p.context().request.post(`${f.origin}/client/left-behind`, { data: app.bytes, headers: { 'content-type': 'application/octet-stream', origin: f.origin } })
    expect(r.status()).toBe(200)
    await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].find((m) => m.content === 'All of them')?.attachments.size).toBe(8)
  } finally { await p.context().close() }
}, 120_000)
