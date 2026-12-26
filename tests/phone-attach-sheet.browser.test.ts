// The + sheet on a phone, as Discord's on iPhone. + turns to an X and a sheet opens under the
// message box, where the keyboard was, with the chat still in view above. In a browser or a
// home-screen app it is a bar of actions: Photos, Files, Schedule and Voice (Photos, the system's
// picker, offers the camera there). In the iPhone app it also has a grid of recent photos from the
// library, the camera its first tile: a tap ticks a photo and puts
// its thumbnail above the box, nothing is uploaded until Send, and the app then sends each
// original straight to the hub, with its progress on the thumbnail and on Send.
// The app's shell is stood in for here: the commands and addresses of the photo bridge, with a
// library of 150 drawn photos. Screenshots go to $HUB_SCREENSHOTS.

import fs from 'node:fs'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, rewriteState, startTestHub, visit, waitFor } from './helpers.ts'
import { appKeyboard, overlayOn } from './fold-kit.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

// A picture in two tones with a band across it, taller than wide as a phone's photo is.
function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const line = (k: number) => { const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set([r * k, g * k, b * k].map((v) => Math.round(v * (0.7 + (0.3 * x) / width))), 1 + x * 3); return row }
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, (_, y) => line(y > height * 0.55 && y < height * 0.7 ? 0.45 : 1 - (0.35 * y) / height))))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const hue = (i: number): [number, number, number] => { const h = (i * 47) % 360, f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (0.5 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))) }; return [f(0), f(8), f(4)] }

type Shell = { picked: number; pickSome: unknown[]; running: number; most: number; statused?: number; access: string; answer: string; asked: number; managed: number; settings: number; listed: number; shared: number; gone: string[]; fail: Record<string, string | { status?: number; message: string }>; held: boolean; release: () => void; uploads: Array<{ id: string; filename: string; token: string; state: string }>; cancelled: string[] }
declare global {
  interface Window { __shell: Shell; overlapAudio: { streams: MediaStream[]; chunks: Blob[] } }
}

// The iPhone app's shell, standing in for the native side: the page is told it is the app, its
// events come from the hub's own socket, and the photo bridge answers from a library of 150
// items, every ninth a video. An upload goes to the hub from here, as the shell's does, and can
// be held half way, refused with a reason, or cancelled by its token.
const shell = `(() => {
  const callbacks = new Map(); let next = 1
  const shell = (window.__shell = { picked: 0, pickSome: [], running: 0, most: 0, access: 'granted', answer: 'granted', asked: 0, managed: 0, settings: 0, listed: 0, shared: 5, gone: [], fail: {}, held: false, release: () => {}, uploads: [], cancelled: [] })
  let gate = Promise.resolve()
  Object.defineProperty(shell, 'held', { get: () => false, set: (on) => { if (on) gate = new Promise((done) => (shell.release = done)) } })
  const newest = Date.UTC(2026, 10, 30, 12)
  const all = Array.from({ length: 150 }, (_, i) => {
    const video = i % 9 === 4
    return { id: 'P' + String(i).padStart(3, '0') + '-L0-001', kind: video ? 'video' : 'image', width: 3024, height: 4032, created: newest - i * 600000, name: 'IMG_' + (4150 - i) + (video ? '.mov' : '.jpg'), ...(video && { durationSecs: 7.4 + i }) }
  })
  const visible = () => all.filter((p) => !shell.gone.includes(p.id)).slice(0, shell.access === 'limited' ? shell.shared : all.length)
  const stops = new Map()
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events'); window.__ws = ws
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'set_focus') { if (window.__ws?.readyState === 1) window.__ws.send(JSON.stringify({ op: 'focus', d: args.focus })); return null }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      if (cmd === 'photos_status') { shell.statused = (shell.statused ?? 0) + 1; return shell.access }
      if (cmd === 'photos_request') { shell.asked++; if (shell.access === 'undetermined') shell.access = shell.answer; return shell.access }
      if (cmd === 'photos_manage') { shell.managed++; shell.shared += 3; return null }
      if (cmd === 'photos_settings') { shell.settings++; return null }
      if (cmd === 'photos_recent') { shell.listed++; return visible().filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) }
      if (cmd === 'photos_get') return visible().filter((p) => args.ids.includes(p.id))  // pick- ids are not kept past a relaunch
      if (cmd === 'photos_upload') {
        const item = visible().find((p) => p.id === args.id) ?? (String(args.id).startsWith('pick-') && !shell.gone.includes(args.id) ? { id: args.id, kind: 'image', name: args.id + '.jpg' } : undefined)
        const entry = { id: args.id, filename: args.filename, token: args.token, state: 'going' }
        shell.uploads.push(entry)
        let n = 0
        const tell = (sent, total) => callbacks.get(args.progress.id)?.({ index: n++, message: { sent, total } })
        const stopped = new Promise((_, reject) => stops.set(args.token, () => { entry.state = 'cancelled'; reject('cancelled') }))
        let started = false
        const work = (async () => {
          // Two at a time, the rest queued (and cancellable while they wait), as the app runs them.
          while (shell.running >= 2) { await new Promise((r) => setTimeout(r, 5)); if (entry.state === 'cancelled') throw 'cancelled' }
          shell.running++; started = true; shell.most = Math.max(shell.most, shell.running)
          if (!item) throw 'This photo is no longer in the library.'
          const bytes = await (await fetch('/app/photos/thumb/' + item.id + '?w=512')).blob()
          tell(0, bytes.size); tell(Math.round(bytes.size / 2), bytes.size)
          if (args.id !== shell.failEarly) await gate
          if (entry.state === 'cancelled') throw 'cancelled'
          if (args.id in shell.fail) { entry.state = 'failed'; throw shell.fail[args.id] }
          const r = await fetch('/client/uploads', { method: 'POST', headers: { 'content-type': item.kind === 'video' ? 'video/quicktime' : 'image/jpeg', 'x-filename': encodeURIComponent(args.filename ?? item.name) }, body: await bytes.arrayBuffer(), credentials: 'same-origin' })
          if (!r.ok) { entry.state = 'failed'; throw (await r.json().catch(() => ({}))).error ?? '' }
          tell(bytes.size, bytes.size); entry.state = 'done'
          return r.json()
        })()
        work.catch(() => {}).finally(() => { if (started) shell.running-- })
        return Promise.race([work, stopped])
      }
      if (cmd === 'photos_pick') { shell.picked++; const items = shell.pickSome; await gate; return items }
      if (cmd === 'photos_upload_cancel') { shell.cancelled.push(args.token); stops.get(args.token)?.(); return null }
      return null
    },
  }
})()`

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub)
  browser = await chromium.launch({ executablePath: chrome, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

async function thread(name: string) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (const line of ['First of three lines in the thread.', 'The second line.', 'The last line before the box.']) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: line } })
  return id
}
// `app`: inside the iPhone app, with its photo bridge. Otherwise a phone's browser.
// `features`: what the app says it can do in /app/info; absent, an app from before it said so.
async function phone(viewport: { width: number; height: number }, app: boolean, features?: string[]) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', ...(app && { userAgent: IPHONE }) })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  if (app) {
    await context.addInitScript(shell)
    await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.41', platform: 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'phone', pendingLink: null, ...(features && { features }) } }))
    // A thumbnail is a picture on the page's own origin; one the library no longer has answers 404.
    await context.route('**/app/photos/thumb/**', async (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)
      const gone = await route.request().frame().evaluate(() => window.__shell.gone).catch(() => [] as string[])
      if (gone.includes(id)) return route.fulfill({ status: 404, body: '' })
      // At an editing size (photos-edit): larger, as a JPEG would be; a PNG stands in.
      if (new URL(route.request().url()).searchParams.get('edit') === '1') return route.fulfill({ contentType: 'image/jpeg', body: png(600, 800, hue(Number(id.slice(1, 4)))) })
      return route.fulfill({ contentType: 'image/png', body: png(96, 128, hue(Number(id.slice(1, 4)))), headers: { 'cache-control': 'max-age=3600' } })
    })
  }
  return context
}
async function open(context: BrowserContext, id: string, name: string) {
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: new RegExp(`^Message "?${name}`) }).waitFor()
  return page
}
// Where an element shows: what of it is on the screen. The photo drawer is always its full height
// and stands lower by a transform, so at its half height its foot is below the screen's bottom edge.
const rect = (page: Page, selector: string, nth = 0) => page.locator(selector).nth(nth).evaluate((el) => { const r = el.getBoundingClientRect(), bottom = Math.min(r.bottom, innerHeight); return { x: r.x, y: r.y, w: r.width, h: bottom - r.y, right: r.right, bottom } })
const still = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }) } }
// A finger put down at `at` and drawn `dy` down (up if negative), as touch events sent in one go,
// each stamped with the time the finger would have been there (the page reads speed from the
// events' own times): a flick by default (8 moves 16ms apart, lifted at once), or `slow` (40ms
// apart, then held still 200ms before it lifts, so it carries no speed). However busy the machine,
// the gesture is the same. Whether no move was taken from the page (the page's own scroll had it).
const pull = (page: Page, at: [number, number], dy: number, slow = false) => page.evaluate(([x, y, dy, slow]) => {
  const target = document.elementFromPoint(x, y)!
  const step = slow ? 40 : 16, t0 = performance.now()
  const send = (type: string, cy: number, t: number) => {
    const touch = new Touch({ identifier: 1, target, clientX: x, clientY: cy })
    const down = type === 'touchend' ? [] : [touch]
    const event = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] })
    Object.defineProperty(event, 'timeStamp', { value: t })
    return target.dispatchEvent(event)
  }
  send('touchstart', y, t0)
  let held = true
  for (let i = 1; i <= 8; i++) held = send('touchmove', y + (dy * i) / 8, t0 + i * step) && held
  send('touchend', y + dy, t0 + 8 * step + (slow ? 200 : 16))
  return held
}, [at[0], at[1], dy, slow] as const)
const plus = (page: Page) => page.getByRole('button', { name: 'Add to message' })
const sheet = (page: Page) => page.getByRole('region', { name: 'Add to message' })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Add to message' })
// A message whose files are still going up: in the chat from Send on, with a ring on each tile (uploads.ts).
const goingUp = (page: Page) => page.locator('.message.uploading')
const rings = (page: Page) => goingUp(page).locator('.tile-upload').evaluateAll((all) => all.map((el) => el.getAttribute('aria-valuenow')))
const focused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.composer textarea'))
const shellState = <T,>(page: Page, read: (s: Shell) => T) => page.evaluate(`(${read.toString()})(window.__shell)`) as Promise<T>

const overlayPhone = async (theme: string) => {
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  // A send can still be on its way through a test's route when the test is done: closing must not fail the run.
  const close = context.close.bind(context)
  context.close = async (options) => {
    for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
    await context.unrouteAll({ behavior: 'ignoreErrors' })
    await close(options)
  }
  return context
}
const resume = (p: Page) => p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 1500 } })))

for (const theme of ['vocorum', 'dark']) {
  for (const access of ['denied', 'limited']) test.skipIf(!ready)(`revoked photo during full reversal cannot reappear with its delayed thumbnail ${access} ${theme}`, async () => {
    const context = await overlayPhone(theme)
    const gate = Promise.withResolvers<void>()
    const name = 'Photo access', id = await thread(name)
    let requested = 0, delivered = 0
    try {
      await context.route('**/app/photos/thumb/P001-*', async route => {
        requested++
        await gate.promise
        await route.fulfill({ contentType: 'image/png', body: png(96, 128, hue(1)) }).catch(() => {})
        delivered++
      })
      const p = await open(context, id, name)
      await overlayOn(p)
      const posts: string[] = []
      p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.method()) })
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep this caption')
      await appKeyboard(p, 310)
      await plus(p).tap()
      await appKeyboard(p, 0)
      const tiles = p.locator('.attach-tile[aria-pressed]')
      await tiles.first().tap()
      await tiles.nth(1).tap()
      await expect.poll(() => requested).toBeGreaterThan(0)
      expect(await p.locator('.upload-thumb').count()).toBe(2)
      const h = await rect(p, '.attach-grab')
      await pull(p, [h.x + h.w / 2, h.y + h.h / 2], -305)
      await expect.poll(() => sheet(p).getAttribute('data-height')).toBe('full')
      const c = await context.newCDPSession(p)
      const grab = await rect(p, '.attach-grab')
      const point = (dy: number) => [{ x: grab.x + grab.w / 2, y: grab.y + grab.h / 2 + dy }]
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) })
      for (const dy of [20, 100, 200, 150, 95]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(dy) })
      expect(await sheet(p).evaluate(el => el.hasAttribute('data-dragging'))).toBe(true)
      await p.evaluate(a => { window.__shell.access = a; window.__shell.shared = 1 }, access)
      await resume(p)
      await expect.poll(() => tiles.count()).toBe(access === 'limited' ? 1 : 0)
      gate.resolve()
      await expect.poll(() => delivered).toBeGreaterThan(0)
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await still(p, `revoked-${access}-${theme}`)
      expect.soft(await p.locator('.upload-thumb').count()).toBe(access === 'limited' ? 1 : 0)
      expect.soft(await p.locator('img[src*="P001-"]').count()).toBe(0)
      expect(await p.locator('.attach-tile.camera').count()).toBe(1)
      expect(await p.locator('.sheet-layer, .attach-sheet[data-dragging]').count()).toBe(0)
      expect(await shellState(p, s => s.uploads.length)).toBe(0)
      expect(await box.inputValue()).toBe('Keep this caption')
      if (access === 'limited') expect(await tiles.first().getAttribute('aria-pressed')).toBe('true')
      if (await sheet(p).getAttribute('data-height') === 'full') {
        const top = await rect(p, '.attach-grab')
        await pull(p, [top.x + top.w / 2, top.y + top.h / 2], 365, true)
        await expect.poll(() => sheet(p).getAttribute('data-height'), { timeout: 1500 }).toBe('half')
      }
      await plus(p).tap()
      await appKeyboard(p, 310)
      await expect.poll(() => focused(p)).toBe(true)
      await p.keyboard.insertText('!')
      expect(await box.inputValue()).toBe('Keep this caption!')
      expect(posts).toEqual([])
      expect(await shellState(p, s => s.uploads.length)).toBe(0)
    } finally { gate.resolve(); await context.close() }
  })

  for (const order of ['grant-first', 'lift-first']) for (const way of ['interrupt', 'queue', 'fork']) test.skipIf(!ready)(`a locked recording and edited waiting file survive stale events ${order} ${theme} ${way}`, async () => {
    const context = await overlayPhone(theme)
    const receipt = Promise.withResolvers<void>()
    const name = 'Hold and edit', id = await thread(name)
    const stored = async () => (await owner.json(`/client/channels/${id}/messages?limit=10`)).messages as Array<{ id: string; content: string; attachments: Array<{ size: number; content_type: string }> }>
    const seeded = new Set((await stored()).map(m => m.id))
    const added = async () => (await stored()).filter(m => !seeded.has(m.id))
    const file = Buffer.from('Keep these exact bytes')
    const writes: Buffer[] = [], audio: Buffer[] = [], posts: string[] = []
    let oldDone = false
    try {
      await rewriteState(context, state => ({ ...state, features: ['delivery', 'message-nonce'] }))
      const p = await open(context, id, name)
      await overlayOn(p)
      const deliveries: Array<string | undefined> = []
      await p.route(`**/client/channels/${id}/messages`, async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        const { delivery, ...body } = r.request().postDataJSON()
        deliveries.push(delivery)
        // The local fixture can store the voice note but has no agent.
        const response = await r.fetch({ postData: JSON.stringify(body) })
        await r.fulfill({ response })
      })
      await p.route('**/client/uploads', async r => {
        const bytes = r.request().postDataBuffer()!
        if (!bytes.equals(file)) {
          // A voice upload carries metadata too. Compare the actual file part
          // with the encoder chunks, excluding the multipart envelope.
          const headers = { 'content-type': r.request().headers()['content-type']! }
          const form = await new Response(new Uint8Array(bytes), { headers }).formData()
          for (const part of form.values()) if (typeof part !== 'string') audio.push(Buffer.from(await part.arrayBuffer()))
          return r.fallback()
        }
        writes.push(bytes)
        if (writes.length === 1) return r.fulfill({ status: 503, json: { error: 'Offline' } })
        if (writes.length !== 2) return r.fallback()
        const response = await r.fetch()
        await receipt.promise
        await r.fulfill({ response }).catch(() => {})
        oldDone = true
      })
      p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().nonce) })
      await p.evaluate(() => {
        const ctx = new AudioContext(), osc = ctx.createOscillator(), out = ctx.createMediaStreamDestination()
        osc.connect(out); osc.start(); void ctx.resume()
        const streams: MediaStream[] = [], chunks: Blob[] = []
        Object.assign(window, { overlapAudio: { streams, chunks } })
        navigator.mediaDevices.getUserMedia = async () => {
          const stream = out.stream.clone()
          streams.push(stream)
          if (streams.length === 1) await new Promise<void>(done => window.addEventListener('old-grant', () => done(), { once: true }))
          return stream
        }
        window.MediaRecorder = class extends MediaRecorder {
          override start(ms?: number) {
            this.addEventListener('dataavailable', e => { if (e.data.size) chunks.push(e.data) })
            super.start(ms)
          }
        }
      })
      const box = p.locator('.composer textarea').first()
      const send = p.locator('.composer .send')
      await box.fill('Caption stays')
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: file })
      await p.locator('.upload-thumb.waiting').waitFor({ timeout: 3000 })
      await p.locator('.upload-thumb-open').tap()
      await expect.poll(() => writes.length).toBe(2)
      await p.locator('.upload-thumb-open').tap()
      await p.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
      await p.locator('.upload-thumb.spoilered').waitFor()
      await expect.poll(() => writes.length).toBe(3)
      const record = async () => {
        await plus(p).tap()
        await bar(p).getByText('Voice', { exact: true }).tap()
      }
      await record()
      await p.locator('.recording-label[aria-busy=true]').waitFor()
      // The microphone is asked for once the press has been drawn (recorder.ts): the old grant is the one
      // this press asked for. Resumed before it had asked, the next press's was taken for it and held.
      await p.waitForFunction(() => window.overlapAudio.streams.length === 1)
      await resume(p)
      await box.waitFor()
      await box.focus()
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 7))
      await record()
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      await p.waitForFunction(() => window.overlapAudio.chunks.length >= 2)
      const b = (await send.boundingBox())!
      const c = await context.newCDPSession(p)
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await resume(p)
      const lift = () => c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const grant = () => p.evaluate(() => window.dispatchEvent(new Event('old-grant')))
      if (order === 'grant-first') await grant(); else await lift()
      receipt.resolve()
      await expect.poll(() => oldDone).toBe(true)
      if (order === 'grant-first') await lift(); else await grant()
      if (way === 'interrupt') await still(p, `locked-${order}-${theme}`)
      else await p.waitForFunction(() => window.overlapAudio.streams[0]!.getTracks()[0]!.readyState === 'ended')
      expect.soft(audio).toHaveLength(0)
      expect.soft(posts).toHaveLength(0)
      expect(await p.locator('.recording-label').count()).toBe(1)
      expect(await p.evaluate(() => window.overlapAudio.streams.map(s => s.getTracks()[0]!.readyState))).toEqual(['ended', 'live'])
      if (way === 'interrupt') await send.tap()
      else {
        // The offer arrives after the interruption. Only the explicit choice
        // below can select a delivery, never the old tap or file receipt.
        await p.evaluate(id => {
          const socket = (window as unknown as { __ws: WebSocket }).__ws
          socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Hold and edit', state: 'busy', sendChoice: true, server_time_ms: Date.now() } }) }))
        }, id)
        const choice = p.locator(`.spoken-way[data-way="${way}"]`)
        await choice.waitFor({ state: 'attached', timeout: 2500 })
        await choice.evaluate((el: HTMLElement) => el.click())
      }
      await expect.poll(() => posts.length, { timeout: 4000 }).toBe(1)
      expect(deliveries).toEqual([way === 'interrupt' ? undefined : way])
      const saved = await p.evaluate(async () => {
        const data = window.overlapAudio
        const bytes = await new Blob(data.chunks).arrayBuffer()
        const decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.slice(0))
        return { bytes: [...new Uint8Array(bytes)], frames: decoded.length, signal: decoded.getChannelData(0).some(n => Math.abs(n) > 0.1) }
      })
      expect(saved.signal).toBe(true)
      expect(audio).toEqual([Buffer.from(saved.bytes)])
      expect(await box.inputValue()).toBe('Caption stays')
      await box.focus()
      expect(await box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 7])
      expect(await p.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_keep.txt')
      expect(writes).toEqual([file, file, file])
      expect(posts).toEqual([expect.stringMatching(/^\d+$/)])
      // Beyond the starter and seeded rows, exactly one voice. The replacement
      // file stays local to the next draft, even when the old receipt wins.
      await expect.poll(async () => (await added()).length, { timeout: 3000 }).toBe(1)
      const message = (await added())[0]!
      expect(message.content).toBe('')
      expect(message.attachments).toHaveLength(1)
      // Storage may remux the uploaded WebM to Ogg. Byte equality belongs
      // at the upload boundary; the stored receipt must be one audio file.
      expect(message.attachments[0]!.content_type).toMatch(/^audio\//)
      expect(message.attachments[0]!.size).toBeGreaterThan(0)
      if (way === 'interrupt') {
        await p.reload()
        await overlayOn(p)
        await expect.poll(() => box.inputValue()).toBe('Caption stays')
        await expect.poll(() => p.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_keep.txt')
        expect((await added()).map(m => m.id)).toEqual([message.id])
        expect(posts).toHaveLength(1)
      }
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        fs.appendFileSync(path.join(shots, 'encoded.jsonl'), JSON.stringify({ theme, order, way, frames: saved.frames, signal: saved.signal, bytes: saved.bytes.length }) + '\n')
      }
    } finally { receipt.resolve(); await context.close() }
  }, 30_000)
}

for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 874 }]) {
  const at = `${viewport.width}x${viewport.height}`

  test.skipIf(!ready)(`a phone's browser at ${at}: + opens a bar of actions under the box, with no grid`, async () => {
    const id = await thread(`Bar ${viewport.width}`)
    const context = await phone(viewport, false)
    const page = await open(context, id, `Bar ${viewport.width}`)
    try {
      const box = await rect(page, '.composer-box')
      expect(await plus(page).getAttribute('aria-expanded')).toBe('false')
      await plus(page).tap()
      await sheet(page).waitFor()
      await still(page, `sheet-${at}-browser`)
      // Not a layer over the app: it lies under the box, edge to edge, down to the bottom of the
      // screen, and the box has moved up by its height.
      expect(await page.locator('.sheet-layer, .modal-layer').count()).toBe(0)
      expect(await plus(page).evaluate((el) => [el.getAttribute('aria-expanded'), el.classList.contains('on'), getComputedStyle(el.querySelector('svg')!).transform !== 'none'])).toEqual(['true', true, true])
      const [panel, boxUp, tools] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box'), await rect(page, '.attach-bar')]
      expect([panel.x, panel.w, panel.bottom, Math.round(panel.y - boxUp.bottom)]).toEqual([0, viewport.width, viewport.height, 10])
      expect(boxUp.h).toBe(box.h)
      expect(await page.locator('.attach-sheet').evaluate((el) => [el.classList.contains('grid'), el.querySelector('.attach-grid, .attach-photos') !== null, getComputedStyle(el).borderTopLeftRadius])).toEqual([false, false, '22px'])
      // The chat above stays as it is, as Discord's: it dims once a file is picked (below).
      expect(await page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      expect(await page.locator('.composer-box').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      // Discord's bar: 68pt tall with 16pt corners, a 24pt glyph over a 12pt label. As Discord's: no
      // Camera in the bar (it is the grid's first tile), Photos before Files. With no grid under it the
      // bar spans the sheet, 8 in from each edge, its actions sharing the width: Discord's 68pt-wide
      // card alone in the middle of a full-width drawer looked unfinished (the phone audit's
      // lesser point 10). Over the grid it keeps Discord's 68pt actions.
      expect(await bar(page).getByRole('button').allInnerTexts()).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
      expect([tools.h, tools.w, Math.round(tools.x + tools.w / 2)]).toEqual([68, viewport.width - 16, viewport.width / 2])
      expect(await bar(page).evaluate((el) => { const b = el.querySelector('button')!, g = b.querySelector('svg')!.getBoundingClientRect(); return [getComputedStyle(el).borderRadius, g.width, g.height, getComputedStyle(b).fontSize] })).toEqual(['16px', 24, 24, '12px'])
      // The chat is still there above, at its end.
      const last = await rect(page, '.messages .message >> nth=-1')
      expect(last.y).toBeGreaterThan(0)
      expect(last.bottom).toBeLessThanOrEqual(boxUp.y)
      expect(await page.locator('.messages').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThanOrEqual(1)

      // Camera and Photos are the system's own, through file inputs (the camera's is the grid's tile).
      expect(await page.locator('.attach-sheet input[type=file]').evaluateAll((all) => all.map((i) => [(i as HTMLInputElement).accept, i.hasAttribute('capture'), (i as HTMLInputElement).multiple]))).toEqual([['image/*,video/*', true, false], ['image/*,video/*', false, true]])
      let chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Photos' }).tap()
      await (await chooser).setFiles([{ name: 'IMG_0001.png', mimeType: 'image/png', buffer: icon }, { name: 'IMG_0002.png', mimeType: 'image/png', buffer: icon }])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(2)
      expect(await bar(page).getByRole('button', { name: 'Camera' }).count()).toBe(0)
      chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Photos' }).tap()
      await (await chooser).setFiles([{ name: 'image.png', mimeType: 'image/png', buffer: icon }])
      chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Files' }).tap()
      expect((await chooser).isMultiple()).toBe(true)
      await (await chooser).setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes\n') }])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(4)
      // The sheet stays open, and the thumbnails are above the box.
      expect(await sheet(page).count()).toBe(1)
      expect((await rect(page, '.upload-row')).bottom).toBeLessThanOrEqual((await rect(page, '.composer-box')).y)
      await expect.poll(() => page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.7')
      expect(await page.locator('.composer-box').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      await still(page, `sheet-${at}-browser-files`)

      // The X closes it and gives the box the keyboard; the thumbnails stay.
      await plus(page).tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect([await focused(page), await plus(page).getAttribute('aria-expanded'), await page.locator('.upload-thumb').count()]).toEqual([true, 'false', 4])
      expect(await page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      expect((await rect(page, '.composer-box')).bottom).toBe(box.bottom)
      // A tap in the box closes it too.
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      await sheet(page).waitFor()
      expect(await focused(page)).toBe(false)
      await page.locator('.composer textarea').tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect(await page.locator('.upload-thumb').count()).toBe(4)
      // Pulled down by its handle it goes, and the keyboard is not called back.
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      const handle = await rect(page, '.attach-grab')
      await pull(page, [handle.x + handle.w / 2, handle.y + 8], 120)
      await sheet(page).waitFor({ state: 'detached' })
      expect(await focused(page)).toBe(false)

      // Schedule asks when, as from the desktop menu (with files: schedule-files.browser.test.ts).
      await page.locator('.composer textarea').fill('see you at nine')
      await page.locator('.composer textarea').blur()
      for (const name of ['IMG_0001.png', 'IMG_0002.png', 'image.png', 'notes.txt']) await page.getByRole('button', { name: `Remove ${name}` }).tap()
      await plus(page).tap()
      await bar(page).getByRole('button', { name: 'Schedule' }).tap()
      const when = page.locator('.sheet-layer.phone .sheet')
      await when.getByText('Schedule message').waitFor()
      expect(await when.getByRole('menuitem').allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Send now', 'In 1 hour', 'Tomorrow', 'Next week', 'Pick a time'])
      expect(await sheet(page).count()).toBe(0)
      await page.keyboard.press('Escape')
      await when.waitFor({ state: 'detached' })
      await page.locator('.composer textarea').fill('')

      // Voice: the recording starts locked on, as from the desktop menu, and the sheet is gone.
      await plus(page).tap()
      await bar(page).getByRole('button', { name: 'Voice' }).tap()
      await page.locator('.recording-label').waitFor()
      expect(await sheet(page).count()).toBe(0)
      await page.getByRole('button', { name: 'Discard voice message' }).tap()
      await page.locator('.recording-label').waitFor({ state: 'detached' })
    } finally { await context.close() }
  }, 90_000)

  test.skipIf(!ready)(`the iPhone app at ${at}: a grid of recent photos; a tap ticks one, and they go up at Send`, async () => {
    const id = await thread(`Grid ${viewport.width}`)
    const context = await phone(viewport, true)
    const page = await open(context, id, `Grid ${viewport.width}`)
    try {
      const box = await rect(page, '.composer-box')
      const tiles = page.locator('.attach-grid > li > .attach-tile')
      const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
      const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
      await plus(page).tap()
      await expect.poll(() => photos.count()).toBe(60)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.attach-grid img')].slice(0, 12).every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `sheet-${at}-grid`)

      // In the keyboard's place: as tall as a keyboard, down to the bottom of the screen, 10pt under the box.
      const [panel, boxUp] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box')]
      expect([panel.x, panel.w, panel.h, panel.bottom, Math.round(panel.y - boxUp.bottom), boxUp.h]).toEqual([0, viewport.width, 336, viewport.height, 10, box.h])
      // Discord's grid: 32pt down and 12pt in, four columns 4pt apart, square, 16pt corners, the picture cropped to fill.
      const [cam, first, second, fifth] = [await rect(page, '.attach-tile', 0), await rect(page, '.attach-tile', 1), await rect(page, '.attach-tile', 2), await rect(page, '.attach-tile', 4)]
      const side = (viewport.width - 24 - 12) / 4
      expect([cam.x, cam.y - panel.y, cam.w, cam.h, first.x - cam.right, fifth.y - cam.bottom, fifth.x].map((v) => Math.round(v * 10) / 10)).toEqual([12, 32, side, side, 4, 4, 12])
      expect(Math.round(viewport.width - (await rect(page, '.attach-tile', 3)).right)).toBe(12)
      expect(await tiles.nth(1).evaluate((el) => [getComputedStyle(el).borderRadius, getComputedStyle(el.querySelector('img')!).objectFit, new URL(el.querySelector('img')!.src).pathname + new URL(el.querySelector('img')!.src).search])).toEqual(['16px', 'cover', '/app/photos/thumb/P000-L0-001?w=312'])
      // The camera first; then the newest photo. Every ninth is a video, with its length.
      expect(await tiles.nth(0).evaluate((el) => [el.classList.contains('camera'), el.getAttribute('aria-label'), el.querySelector('svg') !== null])).toEqual([true, 'Camera', true])
      expect(await tiles.nth(1).getAttribute('aria-label')).toMatch(/^Photo, /)
      expect([await tiles.nth(5).getAttribute('aria-label'), await tiles.nth(5).locator('.attach-length').innerText()]).toEqual([expect.stringMatching(/^Video, /), '0:11'])
      // The bar floats over the grid: Photos, Files, Schedule, Voice. No Camera in it: that is the first tile.
      expect(await bar(page).getByRole('button').allInnerTexts()).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
      const tools = await rect(page, '.attach-bar')
      expect([tools.h, tools.w, Math.round(tools.x + tools.w / 2), await bar(page).evaluate((el) => getComputedStyle(el).position)]).toEqual([68, 4 * 68 + 14, viewport.width / 2, 'absolute'])
      expect(tools.bottom).toBeLessThanOrEqual(viewport.height - 16)
      expect(second.y).toBeLessThan(tools.y)
      // The camera tile is the system's camera, through a file input.
      const chooser = page.waitForEvent('filechooser')
      await tiles.nth(0).tap()
      await (await chooser).setFiles([])

      // A tap ticks a photo: a 24pt disc 6pt inside its corner, and its thumbnail above the box.
      // Nothing is uploaded: the photo is not in the page, only its id and the library's thumbnail.
      const uploads: string[] = []
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/uploads')) uploads.push(r.url()) })
      const marks = () => photos.evaluateAll((all) => all.slice(0, 6).map((el) => (el.getAttribute('aria-pressed') === 'true' ? el.querySelector('.attach-tick')!.textContent || 'tick' : '')))
      await photos.nth(2).tap()
      await expect.poll(marks).toEqual(['', '', 'tick', '', '', ''])
      // A white disc, the tick in the theme's accent, as Discord's.
      expect(await page.locator('.attach-tile.on .attach-tick').first().evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--accent)'
        const accent = getComputedStyle(probe).color; probe.remove()
        return [getComputedStyle(el).backgroundColor, getComputedStyle(el).color === accent, getComputedStyle(el.querySelector('path')!).stroke === accent]
      })).toEqual(['rgb(255, 255, 255)', true, true])
      await photos.nth(4).tap()
      await photos.nth(0).tap()
      await expect.poll(() => thumbs.count()).toBe(3)
      // Alone it is a tick; with others, each shows its place in the order they go.
      expect(await marks()).toEqual(['3', '', '1', '', '2', ''])
      await photos.nth(2).tap()
      await expect.poll(marks).toEqual(['2', '', '', '', '1', ''])
      await photos.nth(4).tap()
      await expect.poll(marks).toEqual(['tick', '', '', '', '', ''])
      await photos.nth(2).tap()
      await photos.nth(4).tap()
      await expect.poll(() => thumbs.count()).toBe(3)
      expect(await photos.evaluateAll((all) => all.slice(0, 6).map((el) => el.getAttribute('aria-pressed')))).toEqual(['true', 'false', 'true', 'false', 'true', 'false'])
      // The tick pops in, as Discord's does, and goes the same way; with reduced
      // motion it is simply there or not. Only an unticked photo's tick is hidden.
      const tickMotion = (sel: string) => page.locator(sel).first().evaluate((el) => { const c = getComputedStyle(el); return [c.transitionDuration, c.opacity] })
      expect(await tickMotion('.attach-tile.on .attach-tick')).toEqual(['0s', '1'])
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect.poll(() => tickMotion('.attach-tile.on .attach-tick')).toEqual(['0.12s, 0.12s', '1'])
      expect(await tickMotion('.attach-tile:not(.on):not(.camera):not(.more) .attach-tick')).toEqual(['0.12s, 0.12s', '0'])
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const [tile, tick] = [await rect(page, '.attach-tile.on'), await rect(page, '.attach-tile.on .attach-tick')]
      expect([tick.w, tick.h, Math.round(tick.y - tile.y), Math.round(tile.right - tick.right)]).toEqual([24, 24, 6, 6])
      expect(await page.locator('.attach-tile.on .attach-tick .num').first().evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.parentElement!).backgroundColor])).toEqual(['rgb(17, 17, 17)', 'rgb(255, 255, 255)'])
      expect(await thumbs.evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname, el.classList.contains('busy')]))).toEqual([['IMG_4150.jpg', '/app/photos/thumb/P000-L0-001', false], ['IMG_4148.jpg', '/app/photos/thumb/P002-L0-001', false], ['IMG_4146.mov', '/app/photos/thumb/P004-L0-001', false]])
      const [strip, a] = [await rect(page, '.upload-row'), await rect(page, '.upload-thumb')]
      expect([a.w, a.h, a.x, Math.round((await rect(page, '.composer-box')).y - a.bottom)]).toEqual([60, 60, 20, 12])
      expect(strip.y).toBeGreaterThan(0)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-row img')].every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `sheet-${at}-ticked`)
      // Send is there with a ticked photo alone.
      expect(await page.locator('.composer .send').count()).toBe(1)
      // Unticked in the grid, its thumbnail goes; removed by its mark above the box, its tick goes.
      await photos.nth(2).tap()
      await expect.poll(() => thumbs.count()).toBe(2)
      await page.getByRole('button', { name: 'Remove IMG_4146.mov' }).tap()
      await expect.poll(() => photos.nth(4).getAttribute('aria-pressed')).toBe('false')
      await photos.nth(1).tap()
      await expect.poll(() => thumbs.count()).toBe(2)
      expect([uploads, await shellState(page, (s) => s.uploads.length)]).toEqual([[], 0])

      // Scrolled, the grid asks for the photos before the oldest it has: 60 at a time, to all 150.
      const grid = page.locator('.attach-photos')
      for (const count of [120, 150]) {
        await grid.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
        await expect.poll(() => photos.count()).toBe(count)
      }
      // (At half a finger does not scroll the photos, it draws the drawer up: the last row clearing
      // the bar is checked where they scroll, drawn up to full, below.)
      await grid.evaluate((el) => el.scrollTo({ top: 0 }))

      // The X closes the sheet: the keyboard's turn, and the thumbnails are still there.
      await plus(page).tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect([await focused(page), await thumbs.count()]).toEqual([true, 2])
      // A name and a description before Send only change what it goes up as.
      await page.locator('.composer textarea').blur()
      await thumbs.nth(1).locator('.upload-thumb-open').tap()
      await page.locator('.sheet-layer.phone .sheet').getByRole('menuitem', { name: 'Image Description' }).tap()
      await page.getByLabel('File name').focus()
      await page.getByLabel('File name').fill('harbour.jpg')
      await page.getByPlaceholder('Add a description').fill('the harbour at dusk')
      await page.getByRole('button', { name: 'Save', exact: true }).tap()
      await expect.poll(() => thumbs.nth(1).getAttribute('aria-label')).toBe('harbour.jpg')
      expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
      // Open again: the list is fresh, and what is in the message is still ticked.
      await page.locator('.composer textarea').blur()
      const listed = await shellState(page, (s) => s.listed)
      await plus(page).tap()
      await expect.poll(() => photos.count()).toBe(60)
      // The cached first page can be visible before the refresh has started.
      await expect.poll(() => shellState(page, (s) => s.listed)).toBe(listed + 1)
      expect(await photos.evaluateAll((all) => all.slice(0, 3).map((el) => el.getAttribute('aria-pressed')))).toEqual(['true', 'true', 'false'])

      // Send: the message is in the chat and the box is free; both go up from the app, their progress on
      // its tiles and its line, and the hub has it when both are there.
      await page.evaluate(() => { window.__shell.held = true })
      await page.locator('.composer textarea').fill('two from today')
      await sheet(page).waitFor({ state: 'detached' })
      await page.locator('.composer .send').tap()
      await expect.poll(() => rings(page)).toEqual(['50', '50'])
      expect(await goingUp(page).locator('.upload-line-text').innerText()).toBe('Uploading 0 of 2 files')
      expect(await goingUp(page).locator('.media-cell img').evaluateAll((all) => all.map((el) => new URL((el as HTMLImageElement).src).pathname))).toEqual(['/app/photos/thumb/P000-L0-001', '/app/photos/thumb/P001-L0-001'])
      expect([await thumbs.count(), await page.locator('.composer textarea').inputValue()]).toEqual([0, ''])
      await still(page, `sheet-${at}-sending`)
      expect(await owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ content: string }> }) => r.messages[0]!.content)).not.toBe('two from today')
      await page.evaluate(() => window.__shell.release())
      await expect.poll(() => goingUp(page).count()).toBe(0)
      await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ content: string }> }).messages[0]!.content).toBe('two from today')
      const { messages } = (await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ content: string; attachments: Array<{ filename: string; description?: string; content_type?: string }> }> }
      expect([messages[0]!.content, messages[0]!.attachments.map((x) => [x.filename, x.description])]).toEqual(['two from today', [['IMG_4150.jpg', undefined], ['harbour.jpg', 'the harbour at dusk']]])
      expect(await shellState(page, (s) => s.uploads.map((u) => [u.id, u.filename, u.state]))).toEqual([['P000-L0-001', 'IMG_4150.jpg', 'done'], ['P001-L0-001', 'harbour.jpg', 'done']])
      // Two uploads in all, both the shell's.
      expect(uploads.length).toBe(2)
    } finally { await context.close() }
  }, 120_000)
}

for (const stop of ['failed', 'removed'] as const) test.skipIf(!ready)(`interrupted pair: ${stop} second photo leaves the box free before the first finishes`, async () => {
  const id = await thread('Interrupted pair'), context = await overlayPhone('dark')
  try {
    const p = await open(context, id, 'Interrupted pair')
    const box = p.locator('.composer textarea').first()
    const posts: Array<{ content: string; attachmentIds?: string[]; message_reference?: { message_id: string } }> = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON()) })
    const reply = async (line: string) => {
      const row = p.locator('.message[id]', { hasText: line }).first()
      await row.focus(); await p.keyboard.press('r')
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor({ timeout: 1500 })
      return (await row.getAttribute('id'))!.slice(2)
    }
    const first = await reply('First of three lines')
    await box.fill('First attempt')
    await plus(p).tap()
    const photos = p.locator('.attach-tile[aria-pressed]')
    await photos.first().tap(); await photos.nth(1).tap()
    await p.evaluate(stop => {
      window.__shell.held = true
      if (stop === 'failed') {
        Object.assign(window.__shell, { failEarly: 'P001-L0-001' })
        window.__shell.fail['P001-L0-001'] = 'Unavailable'
      }
    }, stop)
    const send = p.locator('.composer .send')
    await send.tap()
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(2)
    // Sent: words, photos and reply are the message's, and the box is free.
    await expect.poll(() => box.inputValue()).toBe('')
    expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(0)
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    if (stop === 'failed') {
      const note = goingUp(p).getByRole('alert')
      await note.waitFor()
      expect(await note.locator('.error-note-text').innerText()).toBe('IMG_4149.jpg was not uploaded.')
      await p.evaluate(() => { delete window.__shell.fail['P001-L0-001'] })
      await goingUp(p).getByRole('button', { name: 'Retry', exact: true }).tap()
      await note.waitFor({ state: 'detached' })
    } else {
      // Taken back: all of it is in the box again, the reply too.
      await goingUp(p).getByRole('button', { name: 'Cancel', exact: true }).tap()
      await expect.poll(() => box.inputValue()).toBe('First attempt')
      expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(1)
      await expect.poll(() => p.locator('.upload-thumb').count()).toBe(2)
      await p.getByRole('button', { name: 'Remove IMG_4149.jpg' }).tap()
      await p.getByRole('button', { name: 'Cancel reply' }).tap()
    }
    const target = await reply('The second line')
    await box.fill('New attempt')
    await box.press('Enter')
    await expect.poll(() => box.inputValue()).toBe('')
    expect(posts).toEqual([])
    await p.evaluate(() => window.__shell.release())
    const sent = () => posts.map(m => [m.content, m.attachmentIds?.length ?? 0, m.message_reference?.message_id])
    await expect.poll(sent, { timeout: 4000 }).toEqual(stop === 'failed' ? [['First attempt', 2, first], ['New attempt', 0, target]] : [['New attempt', 1, target]])
    expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(0)
  } finally { await context.close() }
})

test.skipIf(!ready)('reset boundary: a stalled ordinary file taken back and removed is out of the message before its late response', async () => {
  const id = await thread('Interrupted file'), context = await overlayPhone('vocorum')
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  try {
    const p = await open(context, id, 'Interrupted file')
    const box = p.locator('.composer textarea').first()
    const posts: string[] = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().content) })
    let started = false
    await p.route('**/client/uploads', async r => {
      const response = await r.fetch()
      started = true
      await held
      await r.fulfill({ response })
    })
    await box.fill('First file')
    await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') })
    await expect.poll(() => started).toBe(true)
    await box.press('Enter')
    await goingUp(p).getByRole('button', { name: 'Cancel', exact: true }).tap()
    const ended = p.waitForEvent('requestfailed', r => r.url().endsWith('/client/uploads'))
    await p.getByRole('button', { name: 'Remove notes.txt' }).tap()
    await ended
    await box.fill('Replacement')
    await box.press('Enter')
    await expect.poll(() => posts, { timeout: 2000 }).toEqual(['Replacement'])
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('First file')
    release()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await box.inputValue()).toBe('First file')
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    expect(posts).toEqual(['Replacement'])
  } finally { release(); await context.close() }
})

for (const edge of ['picker', 'upload', 'viewer'] as const) test.skipIf(!ready)(`reset boundary: ${edge} cannot act on the next viewer`, async () => {
  const id = await thread('Reset boundary')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'])
  try {
    let changed = false, gap!: () => void
    await rewriteState(context, s => {
      if (changed) {
        if (edge === 'viewer') s.device.id = 'new-device'
        else s.bot.id = 'synthetic-replacement-bot'
        s.channels.find(c => c.id === general)!.name = 'replacement'
      }
      return s
    })
    await context.routeWebSocket('**/client/events', ws => {
      ws.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} }))
      gap = () => ws.send(JSON.stringify({ t: 'PRESENCE_UPDATE', s: 2, d: { user_id: 'synthetic-absent-user', status: 'online' } }))
    })
    const p = await open(context, id, 'Reset boundary')
    const box = p.locator('.composer textarea').first()
    const posts: string[] = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().content) })
    await box.fill('Identical caption')
    await plus(p).tap()
    await p.evaluate(() => {
      window.__shell.held = true
      window.__shell.pickSome = [{ id: 'P000-L0-001', name: 'IMG_4150.jpg', kind: 'image', width: 640, height: 480, created: 1 }]
    })
    if (edge === 'picker') {
      await bar(p).getByRole('button', { name: 'Photos' }).tap()
      await expect.poll(() => shellState(p, s => s.picked)).toBe(1)
    } else {
      await p.locator('.attach-tile[aria-pressed]').first().tap()
      await p.locator('.composer .send').tap()
      await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(1)
    }
    changed = true; gap()
    await p.locator('.sidebar .channel', { hasText: 'replacement' }).first().waitFor({ state: 'attached', timeout: 2500 })
    await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    await box.waitFor({ timeout: 2000 })
    await box.fill('Identical caption')
    await p.evaluate(() => window.__shell.release())
    await expect.poll(() => shellState(p, s => s.running)).toBe(0)
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await p.getByText('Photos not added.', { exact: false }).count()).toBe(0)
    expect(await box.inputValue()).toBe('Identical caption')
    // Another account's message stays where it is; the same person's, signed in as another device, goes once.
    const sent = edge === 'viewer' ? ['Identical caption'] : []
    await expect.poll(() => posts).toEqual(sent)
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    await box.press('Enter')
    await expect.poll(() => posts, { timeout: 2500 }).toEqual([...sent, 'Identical caption'])
  } finally { await context.close() }
})

for (const boundary of ['send', 'switch', 'cancel'] as const) test.skipIf(!ready)(`pending native picker cannot populate a replacement draft after ${boundary}`, async () => {
  const id = await thread('Native import'), other = await thread('Other import')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'])
  try {
    const p = await open(context, id, 'Native import')
    const box = p.locator('.composer textarea').first()
    await box.fill('First caption')
    await plus(p).tap()
    await p.evaluate(() => {
      window.__shell.held = true
      window.__shell.pickSome = [{ id: 'P000-L0-001', name: 'IMG_4150.jpg', kind: 'image', width: 640, height: 480, created: 1 }]
    })
    await bar(p).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => shellState(p, s => s.picked)).toBe(1)
    if (boundary === 'send') {
      await p.locator('.composer .send').tap()
      await expect.poll(() => box.inputValue()).toBe('')
    } else if (boundary === 'switch') {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, other)
      await p.getByRole('textbox', { name: /^Message "?Other import/ }).waitFor()
    } else {
      await p.locator('.chat-header').tap({ position: { x: 260, y: 20 } })
      await sheet(p).waitFor({ state: 'detached' })
    }
    await box.fill('Next caption')
    await p.evaluate(() => { window.__shell.release(); return new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    expect(await box.inputValue()).toBe('Next caption')
    expect(await shellState(p, s => s.uploads.length)).toBe(0)
  } finally { await context.close() }
})

for (const back of ['away', 'returned', 'edited'] as const) test.skipIf(!ready)(`pending library send settles against its original draft: ${back}`, async () => {
  const id = await thread('Original batch'), other = await thread('Other batch')
  const context = await overlayPhone('dark')
  try {
    await rewriteState(context, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
    const p = await open(context, id, 'Original batch')
    const requests: Array<{ channel: string; delivery?: string; content: string }> = []
    await p.route('**/client/channels/*/messages', async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const { delivery, ...body } = r.request().postDataJSON()
      requests.push({ channel: new URL(r.request().url()).pathname.split('/')[3]!, delivery, content: body.content })
      await r.fulfill({ response: await r.fetch({ postData: JSON.stringify(body) }) })
    })
    const box = p.locator('.composer textarea').first()
    await box.fill('One caption')
    await plus(p).tap()
    await p.locator('.attach-tile[aria-pressed]').first().tap()
    await p.evaluate(id => {
      const socket = (window as unknown as { __ws: WebSocket }).__ws
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Original batch', state: 'busy', sendChoice: true, runStartedAt: Date.now(), server_time_ms: Date.now() } }) }))
    }, id)
    await p.locator('.spoken-way[data-way="queue"]').waitFor({ state: 'attached', timeout: 2000 })
    await p.evaluate(() => { window.__shell.held = true })
    await box.press('Alt+Enter')
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(1)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, other)
    await p.getByRole('textbox', { name: /^Message "?Other batch/ }).waitFor()
    await box.fill('Other caption')
    const goBack = async () => {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
      await p.getByRole('textbox', { name: /^Message "?Original batch/ }).waitFor()
    }
    if (back !== 'away') {
      await goBack()
      expect(await goingUp(p).filter({ hasText: 'One caption' }).count()).toBe(1)
      expect(await box.inputValue()).toBe('')
      if (back === 'edited') {
        await box.fill('Changed')
        await box.fill('One caption')
      } else await box.press('Control+Shift+Enter')
    }
    await p.evaluate(() => window.__shell.release())
    const matches = async (id: string) => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'One caption')
    await expect.poll(async () => (await matches(id)).length).toBe(1)
    expect((await matches(id))[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg'])
    expect(await matches(other)).toHaveLength(0)
    expect(requests).toEqual([{ channel: id, delivery: 'queue', content: 'One caption' }])
    if (back === 'away') {
      expect(await box.inputValue()).toBe('Other caption')
      expect(await p.locator('.upload-thumb').count()).toBe(0)
      await goBack()
    }
    expect(await box.inputValue()).toBe(back === 'edited' ? 'One caption' : '')
    expect(await p.locator('.upload-thumb').count()).toBe(0)
  } finally { await context.close() }
})

test.skipIf(!ready)('two library files: only retry the failed item, then post both original identities once', async () => {
  const id = await thread('Retry pair'), context = await overlayPhone('vocorum')
  try {
    const p = await open(context, id, 'Retry pair')
    const box = p.locator('.composer textarea').first()
    await box.fill('Pair caption')
    await plus(p).tap()
    const photos = p.locator('.attach-tile[aria-pressed]')
    await photos.first().tap(); await photos.nth(1).tap()
    await p.evaluate(() => { window.__shell.fail['P001-L0-001'] = 'Try again' })
    const send = p.locator('.composer .send')
    await send.tap()
    const retry = goingUp(p).getByRole('button', { name: 'Retry', exact: true })
    await retry.waitFor()
    await expect.poll(() => shellState(p, s => s.uploads.map(u => u.state))).toEqual(['done', 'failed'])
    expect(await box.inputValue()).toBe('')
    const matches = async () => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'Pair caption')
    expect(await matches()).toHaveLength(0)
    await p.evaluate(() => { delete window.__shell.fail['P001-L0-001']; window.__shell.held = true })
    await retry.tap()
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(3)
    const attempts = await shellState(p, s => s.uploads)
    expect(attempts.map(a => a.id)).toEqual(['P000-L0-001', 'P001-L0-001', 'P001-L0-001'])
    expect(new Set(attempts.map(a => a.token)).size).toBe(3)
    await p.evaluate(() => window.__shell.release())
    await expect.poll(async () => (await matches()).length).toBe(1)
    expect((await matches())[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg', 'IMG_4149.jpg'])
    expect(await shellState(p, s => s.uploads.length)).toBe(3)
    expect(await box.inputValue()).toBe('')
  } finally { await context.close() }
})

test.skipIf(!ready)('the iPhone app: a flick up while the drawer is still rising takes it to full, a small slow drag up leaves it open, a flick down closes it', async () => {
  const id = await thread('Flicked as it opens')
  const context = await phone({ width: 440, height: 956 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  try {
    const page = await open(context, id, 'Flicked as it opens')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    // The rise is held at its third part while the finger comes down and lets go, then runs on.
    const rise = (how: 'hold' | 'run') => page.evaluate(async (how) => {
      const moves = () => document.getAnimations().filter((a) => a.id === 'kb-move')
      while (how === 'hold' && !moves().length) await new Promise(requestAnimationFrame)
      for (const a of moves()) if (how === 'run') a.play(); else { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().endTime) * 0.15 }
    }, how)
    const early = async (dy: number, slow = false) => {
      const held = rise('hold')
      await plus(page).tap()
      await held
      const { x, y, w } = await rect(page, '.attach-sheet')
      expect(y).toBeLessThan(956 - 40)
      expect(y).toBeGreaterThan(956 - 336 + 40)
      await pull(page, [x + w / 2, y + 12], dy, slow)
      await rise('run')
    }
    const settled = () => sheet(page).evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))) })
    await early(-90)
    await expect.poll(() => sheet(page).getAttribute('data-height')).toBe('full')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).getAttribute('data-height')).toBe('half')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).count()).toBe(0)
    await early(-20, true)
    await page.waitForTimeout(600)
    expect(await sheet(page).getAttribute('data-height')).toBe('half')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).count()).toBe(0)
    await early(90)
    await expect.poll(() => sheet(page).count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`full photo drawer: send the selected batch once, keep the next pick ${theme}`, async () => {
  const id = await thread('Full photos')
  const context = await phone({ width: theme === 'dark' ? 320 : 440, height: theme === 'dark' ? 640 : 956 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Full photos')
    if (theme === 'vocorum') await page.emulateMedia({ reducedMotion: 'no-preference' })
    const box = page.locator('.composer textarea').first()
    await box.fill('Two photos')
    await plus(page).tap()
    const drawer = sheet(page), photos = drawer.locator('.attach-tile[aria-pressed]')
    const quick = drawer.getByRole('button', { name: 'Send', exact: true })
    const flick = async (dy: number) => {
      await drawer.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))) })
      const r = await rect(page, '.attach-sheet')
      await pull(page, [r.x + r.w / 2, r.y + 12], dy)
      await expect.poll(() => drawer.getAttribute('data-height')).toBe(dy < 0 ? 'full' : 'half')
      await drawer.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))) })
    }
    await photos.first().waitFor()
    await flick(-100)
    expect(await quick.count()).toBe(0)
    await photos.first().tap()
    await photos.nth(1).tap()
    const slot = drawer.locator('.attach-quick')
    await expect.poll(() => slot.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
    await still(page, `full-picks-${theme}`)
    expect(await quick.count()).toBe(1)
    const hit = (await quick.boundingBox())!, toolbar = (await bar(page).boundingBox())!
    expect(hit.y + hit.height).toBeLessThan(toolbar.y)
    expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(44)
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(1)
    const grid = drawer.locator('.attach-photos')
    await grid.evaluate(el => { el.scrollTop = 120 })
    expect(await quick.boundingBox()).toEqual(hit)
    await grid.evaluate(el => { el.scrollTop = 0 })
    await flick(100)
    expect(await quick.count()).toBe(0)
    expect(await page.locator('.composer .send').count()).toBe(1)
    await flick(-100)
    expect(await shellState(page, s => s.uploads.length)).toBe(0)
    await page.evaluate(() => { window.__shell.held = true })
    await quick.tap()
    // A second tap where Send was ticks no photo under it.
    await page.touchscreen.tap(hit.x + hit.width / 2, hit.y + hit.height / 2)
    await expect.poll(() => rings(page)).toEqual(['50', '50'])
    expect(await drawer.locator('.attach-tile.on').count()).toBe(0)
    await photos.nth(2).tap()
    expect(await shellState(page, s => s.uploads.length)).toBe(2)
    await page.evaluate(() => window.__shell.release())
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(1)
    expect(await photos.nth(2).getAttribute('aria-pressed')).toBe('true')
    expect(await box.inputValue()).toBe('')
    const matches = async () => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'Two photos')
    await expect.poll(async () => (await matches()).length).toBe(1)
    expect((await matches())[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg', 'IMG_4149.jpg'])
    await photos.nth(2).tap()
    expect(await quick.count()).toBe(0)
    expect(await slot.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none')
    await expect.poll(() => slot.evaluate(el => getComputedStyle(el).opacity)).toBe('0')
  } finally { await context.close() }
}, 35_000)

test.skipIf(!ready)('full photo drawer: a cancelled hold keeps the draft and a slide queues exactly once', async () => {
  const id = await thread('Choose a way'), context = await overlayPhone('vocorum')
  try {
    await rewriteState(context, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
    const page = await open(context, id, 'Choose a way')
    await overlayOn(page)
    const sent: string[] = []
    let answered = 0
    await page.route(`**/client/channels/${id}/messages`, async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const { delivery, ...body } = r.request().postDataJSON()
      sent.push(delivery)
      await r.fulfill({ response: await r.fetch({ postData: JSON.stringify(body) }) })
      answered++
    })
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    const r = await rect(page, '.attach-sheet')
    await pull(page, [r.x + r.w / 2, r.y + 12], -100)
    const control = sheet(page).getByRole('button', { name: 'Send', exact: true })
    await control.waitFor()
    // The initial session list has no agent. Announce live delivery after
    // entering the drawer and verify that the choice reached this button.
    await page.evaluate(id => {
      const socket = (window as unknown as { __ws: WebSocket }).__ws
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Choose a way', state: 'busy', sendChoice: true, server_time_ms: Date.now() } }) }))
    }, id)
    await page.locator('.spoken-way[data-way="queue"]').waitFor({ state: 'attached' })
    expect(await control.getAttribute('title')).toContain('hold')
    const way = page.locator('.hold-way[data-way="queue"]')
    const touch = await context.newCDPSession(page)
    const holdSend = async () => {
      await control.tap({ trial: true })
      const b = (await control.boundingBox())!
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await way.waitFor()
    }
    await holdSend()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await way.waitFor({ state: 'detached' })
    expect(await shellState(page, s => s.uploads.length)).toBe(0)
    expect(sent).toEqual([])
    await holdSend()
    const b = (await way.boundingBox())!
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
    await page.locator('.hold-way[data-way="queue"][data-over]').waitFor()
    expect(await sheet(page).getAttribute('data-height')).toBe('full')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => sent).toEqual(['queue'])
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    // The send is answered before the page goes. Closed with the hub's answer still on its way through
    // the stub above, the run ended with an unhandled "route.fulfill: Fetch response has been disposed"
    // (seen at a machine load of 25).
    await expect.poll(() => answered).toBe(1)
  } finally { await context.close() }
}, 35_000)

// Exercise the wire form, including the unmodified choice. The browser loses
// its HTTP reply, then the receiver disconnects before accepting the photo.
for (const way of ['queue', 'interrupt', 'fork'] as const) test.skipIf(!ready)(`photo hold through receiver reconnect: ${way}`, async () => {
  const machine = `photo-${way}`
  const minted = await t.hub.store.addBot(machine)
  await t.hub.reload()
  const credential = `${minted.clientId}:${minted.secret}`
  const post = (route: string, body: object) => fetch(t.hub.localUrl + route, {
    method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  type Frame = { id: string; channel_id: string; content: string; nonce: string; delivery?: string; attachments: { id: string }[]; obligation: { id: string; revision: number } }
  const arrivals: Frame[] = []
  let client: Client | undefined
  const connect = async () => {
    const bot = client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
    const up = once(bot, 'clientReady')
    bot.on('raw', frame => { if (frame.t === 'MESSAGE_CREATE' && frame.d.obligation) arrivals.push(frame.d as Frame) })
    await bot.login(credential)
    await up
    expect((await post('/hub/hello', { features: ['delivery', 'delivery-v1'] })).status).toBe(200)
    return bot
  }
  const context = await overlayPhone(way === 'interrupt' ? 'dark' : 'vocorum')
  try {
    const first = await connect()
    const guild = first.guilds.cache.get(t.config.guildId)!
    const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
    const project = await guild.channels.create({ name: 'pictures', type: ChannelType.GuildText, parent: category.id })
    const room = await project.threads.create({ name: `Photo ${way}` })
    await room.send('-# ┣ read photos.ts')
    const id = room.id
    await waitFor(() => t.hub.sessions.summaryOf(id)?.sendChoice && t.hub.sessions.summaryOf(id)?.state === 'busy')
    const page = await open(context, id, room.name)
    await overlayOn(page)
    const path = `/client/channels/${id}/messages`
    const sent: Array<{ content: string; delivery?: string; nonce: string; attachmentIds: string[] }> = []
    const lost = Promise.withResolvers<number>()
    await page.route(`**${path}`, async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      sent.push(route.request().postDataJSON())
      const reply = await route.fetch()
      await route.abort('failed')
      lost.resolve(reply.status())
    })
    const box = page.locator('.composer textarea').first()
    const caption = `Sketch for ${way}`
    await box.fill(caption)
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    const drawer = await rect(page, '.attach-sheet')
    await pull(page, [drawer.x + drawer.w / 2, drawer.y + 12], -100)
    const send = sheet(page).getByRole('button', { name: 'Send', exact: true })
    await send.tap({ trial: true })
    const start = (await send.boundingBox())!
    const touch = await context.newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x + start.width / 2, y: start.y + start.height / 2 }] })
    const choice = page.locator(`.hold-way[data-way="${way}"]`)
    await choice.waitFor()
    const pick = (await choice.boundingBox())!
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pick.x + pick.width / 2, y: pick.y + pick.height / 2 }] })
    await page.locator(`.hold-way[data-way="${way}"][data-over]`).waitFor()
    expect(await sheet(page).getAttribute('data-height')).toBe('full')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await touch.detach()
    await expect.poll(() => sent.length).toBe(1)
    expect(await lost.promise).toBe(200)
    const delivery = way === 'interrupt' ? undefined : way
    const request = sent[0]!
    expect(request.delivery).toBe(delivery)
    expect(request.content).toBe(caption)
    expect(request.nonce).toBeTruthy()
    expect(request.attachmentIds).toHaveLength(1)
    const copies = () => arrivals.filter(frame => frame.channel_id === id)
    const original = await waitFor(() => copies()[0])
    expect(original).toMatchObject({ nonce: request.nonce, content: caption, attachments: [{ id: request.attachmentIds[0] }] })
    expect(original.delivery).toBe(delivery)
    const receipt = page.locator(`#m-${original.id} .send-waiting`)
    await expect.poll(() => receipt.textContent()).toBe(`Waiting for Photo-${way}`)
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('Next draft')
    await first.destroy()
    await waitFor(() => !t.hub.twin.connectedGatewayTokens().has(credential))
    await connect()
    const replay = await waitFor(() => copies()[1])
    expect(replay).toMatchObject({ id: original.id, nonce: request.nonce, content: caption, obligation: original.obligation, attachments: [{ id: request.attachmentIds[0] }] })
    expect(replay.delivery).toBe(delivery)
    expect(await receipt.textContent()).toBe(`Waiting for Photo-${way}`)
    const ack = { messageId: original.id, threadId: id, revision: original.obligation.revision, outcome: 'accepted' }
    for (let attempt = 0; attempt < 2; attempt++) expect((await post(`/hub/delivery/${original.obligation.id}/ack`, ack)).status).toBe(200)
    await expect.poll(() => receipt.textContent()).toBe(`Received by Photo-${way}`)
    const { messages } = await owner.json<{ messages: Array<{ id: string; content: string; attachments: { id: string; url: string }[] }> }>(path)
    const rows = messages.filter(row => row.content === caption)
    expect(rows).toMatchObject([{ id: original.id, attachments: [{ id: request.attachmentIds[0] }], inbox: { state: 'accepted' } }])
    const response = await owner.fetch(new URL(rows[0]!.attachments[0]!.url, owner.origin).pathname)
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer()).equals(png(96, 128, hue(0)))).toBe(true)
    expect(await box.inputValue()).toBe('Next draft')
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    expect(sent).toHaveLength(1)
    expect(copies()).toHaveLength(2)
  } finally { await context.close(); await client?.destroy() }
}, 35_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a message going up keeps to its own photos, not later draft photos ${theme}`, async () => {
  const id = await thread('Two batches')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Two batches')
    const box = page.locator('.composer textarea').first()
    await box.fill('First caption')
    await plus(page).tap()
    const photos = page.locator('.attach-tile[aria-pressed]')
    await photos.first().tap()
    await page.evaluate(() => { window.__shell.held = true })
    await page.locator('.composer .send').tap()
    await expect.poll(() => rings(page)).toEqual(['50'])
    await photos.nth(1).tap()
    await still(page, `batch-${theme}`)
    expect.soft(await rings(page)).toEqual(['50'])
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    await box.fill('Next caption')
    await page.evaluate(() => window.__shell.release())
    await expect.poll(() => goingUp(page).count()).toBe(0)
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(1)
    expect(await page.locator('.upload-thumb').getAttribute('aria-label')).toBe('IMG_4149.jpg')
    expect(await box.inputValue()).toBe('Next caption')
    const sent = async () => (await owner.json(`/client/channels/${id}/messages?limit=1`)).messages[0]
    await expect.poll(async () => (await sent()).content).toBe('First caption')
    expect((await sent()).attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg'])
  } finally { await context.close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a cancelled library upload never earns a completion tick ${theme}`, async () => {
  const id = await thread('Cancel upload')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Cancel upload')
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    await page.evaluate(() => { window.__shell.held = true })
    await page.locator('.composer .send').tap()
    await expect.poll(() => rings(page)).toEqual(['50'])
    await goingUp(page).getByRole('button', { name: 'Cancel', exact: true }).tap()
    await page.locator('.upload-thumb-open').tap()
    await page.emulateMedia({reducedMotion: 'no-preference'})
    await page.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
    await page.locator('.upload-thumb.spoilered').waitFor()
    expect(await shellState(page, s => s.uploads[0]!.state)).toBe('cancelled')
    expect.soft(await page.locator('.upload-progress.up').count()).toBe(0)
    await still(page, `cancelled-upload-${theme}`)
    await page.evaluate(() => window.__shell.release())
    expect(await page.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_IMG_4150.jpg')
    expect(await goingUp(page).count()).toBe(0)
  } finally { await context.close() }
})

// The hub restarted for an update with the file on its way.
// The app's shell gives that as words ("Can't reach the hub…"), and the page took any words from the shell
// for a refusal: a red Retry, nothing more by itself, and the message never went. A file the app could
// not get to the hub waits, as a page's own upload does: it goes again by itself, and its message with it. A reason of the hub's own is still a refusal.
test.skipIf(!ready)('the iPhone app: a photo that could not reach the hub waits and goes again by itself, and its message with it', async () => {
  const id = await thread('Restart')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Restart')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(0).tap()
    await expect.poll(() => thumbs.count()).toBe(1)
    // The fourth and fifth are the shell's other ways of saying a status in words (lib.rs, hub.rs): no
    // full stop, and the status with its name. The last two are a shell that says it in fields.
    let sent = 0
    const withPhotos = () => owner.json(`/client/channels/${id}/messages`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages.filter((m) => m.attachments.length === 1).length)
    const line = goingUp(page).locator('.upload-state')
    for (const refusal of ["Can't reach the hub. Check the connection and try again.", 'The hub closed the connection.', 'The hub answered 503.', 'The hub answered 503', 'The hub answered 503 Service Unavailable',
      { status: 503, message: 'The hub is busy.' }, { status: 0, message: 'No way to the hub.' }]) {
      const said = typeof refusal === 'string' ? refusal : JSON.stringify(refusal)
      const before = await shellState(page, (s) => s.uploads.length)
      await page.evaluate((refusal) => { window.__shell.fail['P000-L0-001'] = refusal }, refusal)
      await page.locator('.composer .send').tap()
      // Waiting, not failed: no error on the message, and Retry for who will not wait.
      await expect.poll(() => line.locator('.upload-line-text').allInnerTexts(), { message: said, timeout: 4000 }).toEqual(['Waiting for connection'])
      expect.soft(await goingUp(page).getByRole('alert').count(), said).toBe(0)
      expect.soft(await line.getByRole('button').allInnerTexts(), said).toEqual(['Retry', 'Cancel'])
      expect(await thumbs.count()).toBe(0)
      // The hub is back: it goes again by itself, and the message is sent with it. 3 s at the latest; 10 s where the
      // machine was so slow that the second try came before this line and missed too.
      await page.evaluate(() => { delete window.__shell.fail['P000-L0-001'] })
      await expect.poll(withPhotos, { message: `${said}: sent by itself`, timeout: 14_000 }).toBe(++sent)
      await expect.poll(() => goingUp(page).count()).toBe(0)
      // It went up twice: the one that could not reach the hub, and the one the page sent after it by itself.
      const tries = await shellState(page, (s) => s.uploads.filter((u) => u.id === 'P000-L0-001').map((u) => u.state))
      expect(tries.at(-1)).toBe('done')
      expect(tries.length - before).toBeGreaterThanOrEqual(2)
      // The next photo, for the next way of saying it.
      await plus(page).tap().catch(() => {})
      if (!(await photos.count())) await plus(page).tap()
      await photos.nth(0).tap()
      await expect.poll(() => thumbs.count()).toBe(1)
    }
    // A reason of the hub's own is a refusal, as before.
    await page.evaluate(() => { window.__shell.fail['P000-L0-001'] = 'The hub answered 500.' })
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.upload-failed-note .error-note-text').allInnerTexts()).toEqual(['IMG_4150.jpg was not uploaded.'])
    expect(await goingUp(page).locator('.upload-failed-note').getAttribute('title')).toContain('The hub answered 500.')
    expect(await goingUp(page).locator('.media-cell.upload-failed').count()).toBe(1)
  } finally { await context.close() }
}, 120_000)

// A hub that never left the page's socket and turned only the upload away (its checks answering 503
// while it restarts a part of itself): the page heard no connection come back, so the file sat out its
// timer, 10 s after the second miss and 30 s from the third on. Any answer the hub gives this page
// says it is there: the file goes 3 s after its last try, not at the end of the long wait.
test.skipIf(!ready)('the iPhone app: a waiting photo goes when the hub next answers the page, not at the end of its timer', async () => {
  const id = await thread('Half back')
  const elsewhere = await thread('Elsewhere')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Half back')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(0).tap()
    await expect.poll(() => thumbs.count()).toBe(1)
    // The hub turns the upload away twice, then takes it. Told and timed inside the page, on its own
    // clock: `second` is when the second try had failed, `third` when the third was started. (A try
    // that has ended reads 'cancelled' once the next starts: the page drops it by its token.)
    type Tries = { second: number; third: number }
    await page.evaluate(() => {
      const shell = window.__shell, times = ((window as unknown as { tries: Tries }).tries = { second: 0, third: 0 })
      shell.fail['P000-L0-001'] = 'The hub answered 503.'
      const timer = setInterval(() => {
        const mine = shell.uploads.filter((u) => u.id === 'P000-L0-001')
        if (!times.second && mine.length === 2 && mine[1]!.state === 'failed') { times.second = performance.now(); delete shell.fail['P000-L0-001'] }
        if (mine.length === 3) { times.third = performance.now(); clearInterval(timer) }
      }, 20)
    })
    await page.locator('.composer .send').tap()
    const times = () => page.evaluate(() => (window as unknown as { tries: Tries }).tries)
    const tries = () => shellState(page, (s) => s.uploads.filter((u) => u.id === 'P000-L0-001').map((u) => u.state))
    // Two misses: the first try, and the one its 3 s timer made. The next is 10 s away.
    await expect.poll(async () => (await times()).second > 0, { timeout: 8000 }).toBe(true)
    await goingUp(page).getByText('Waiting for connection').waitFor()
    // The hub answers the page something else: another chat is opened.
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere)
    await page.getByRole('textbox', { name: /^Message "?Elsewhere/ }).waitFor()
    // It goes 3 s after its last try: not at once, and well inside the 10 s. The message is sent with it.
    await expect.poll(async () => { const all = await tries(); return [all.length, all.at(-1)] }, { message: 'went again on the hub\'s answer', timeout: 6000 }).toEqual([3, 'done'])
    const { second, third } = await times()
    expect(third - second, 'from the second miss to the third try, ms').toBeGreaterThan(2500)
    expect(third - second, 'from the second miss to the third try, ms').toBeLessThan(6500)
    await expect.poll(() => owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages[0]!.attachments.length), { timeout: 8000 }).toBe(1)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('the iPhone app: a photo the hub turns away says why, one removed on its way is cancelled, and a draft comes back by id after a relaunch', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Later')
  const context = await phone(viewport, true)
  let page = await open(context, id, 'Later')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    for (const n of [0, 1, 2]) await photos.nth(n).tap()
    await expect.poll(() => thumbs.count()).toBe(3)

    // Send with the second refused by the hub and the uploads held half way.
    await page.evaluate(() => { window.__shell.held = true; window.__shell.fail['P001-L0-001'] = 'The hub has no room left for this file.' })
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.tile-upload').count()).toBe(3)
    // Taken back: their uploads are cancelled by their tokens, and all three are picked again, as before Send.
    await goingUp(page).getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect.poll(() => thumbs.evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), el.classList.contains('busy')]))).toEqual([['IMG_4150.jpg', false], ['IMG_4149.jpg', false], ['IMG_4148.jpg', false]])
    await expect.poll(() => shellState(page, (s) => [s.uploads.map((u) => u.state), [...s.cancelled].sort().join() === s.uploads.map((u) => u.token).sort().join()])).toEqual([['cancelled', 'cancelled', 'cancelled'], true])
    await page.getByRole('button', { name: 'Remove IMG_4148.jpg' }).tap()
    await expect.poll(() => thumbs.count()).toBe(2)
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.tile-upload').count()).toBe(2)
    await page.evaluate(() => window.__shell.release())
    // The refused one says why, in the hub's words, on the message; nothing was sent.
    const note = goingUp(page).locator('.upload-failed-note')
    const why = () => note.evaluateAll((all) => all.map((el) => [el.querySelector('.error-note-text')!.textContent, el.getAttribute('title')]))
    await expect.poll(why).toEqual([['IMG_4149.jpg was not uploaded.', 'IMG_4149.jpg: The hub has no room left for this file.']])
    expect(await goingUp(page).locator('.media-cell').evaluateAll((all) => all.map((el) => el.classList.contains('upload-failed')))).toEqual([false, true])
    expect(await owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages[0]!.attachments.length)).toBe(0)
    await still(page, 'sheet-390x844-refused')
    // A reason the shell does not give is the plain one.
    const retry = note.getByRole('button', { name: 'Retry', exact: true })
    await page.evaluate(() => { window.__shell.fail['P001-L0-001'] = '' })
    await retry.tap()
    await expect.poll(why).toEqual([['IMG_4149.jpg was not uploaded.', 'IMG_4149.jpg: Upload failed']])
    // A shell that says it in fields: a status that will not pass by itself, and no status at all, are
    // refusals too, with its words.
    for (const [refusal, reason] of [[{ status: 413, message: 'Too large for this hub.' }, ' The file is too large.'], [{ message: 'This photo is not on this device.' }, '']] as const) {
      await page.evaluate((refusal) => { window.__shell.fail['P001-L0-001'] = refusal }, refusal)
      await retry.tap()
      await expect.poll(why, { message: refusal.message }).toEqual([[`IMG_4149.jpg was not uploaded.${reason}`, `IMG_4149.jpg: ${refusal.message}`]])
    }
    // Taken back into the box it says so there.
    await note.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect.poll(() => page.locator('.upload-reasons li').allInnerTexts()).toEqual(['IMG_4149.jpg: This photo is not on this device.'])
    await page.getByRole('button', { name: 'Remove IMG_4149.jpg' }).tap()
    await expect.poll(() => thumbs.count()).toBe(1)

    // Left as a draft with two photos, then the app is closed. One is deleted from the library meanwhile.
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(7).tap()
    await expect.poll(() => thumbs.count()).toBe(2)
    await page.waitForTimeout(300)
    await page.close()
    page = await context.newPage(); page.setDefaultTimeout(10_000)
    await context.addInitScript(() => { window.__shell.gone.push('P007-L0-001') })
    await visit(page, `${owner.origin}/#/c/${id}`)
    await page.getByRole('textbox', { name: /^Message "?Later/ }).waitFor()
    await expect.poll(() => page.locator('.footer > .upload-row > .upload-thumb').count()).toBe(1)
    expect(await page.locator('.upload-thumb').evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname]))).toEqual([['IMG_4150.jpg', '/app/photos/thumb/P000-L0-001']])
    await page.getByText('IMG_4143.jpg could not be restored to your draft.').waitFor()
    // It was already at the hub from the send he took back, so it does not go up twice.
    await page.locator('.composer .send').tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    // The box clears at once (the outbox has it); the hub has it a moment later.
    const sent = async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: Array<{ filename: string }> }> }).messages[0]!.attachments.map((x) => x.filename)
    await expect.poll(sent).toEqual(['IMG_4150.jpg'])
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('the iPhone app: the drawer has two heights, as Discord\'s: drawn or flicked up to full, down to half, and further down it goes', async () => {
  const id = await thread('Drawer')
  const context = await phone({ width: 402, height: 874 }, true)
  const page = await open(context, id, 'Drawer')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const height = () => sheet(page).getAttribute('data-height')
    // At rest: nothing on the sheet runs, and it stands where it stood a frame before.
    const settled = async () => {
      for (;;) {
        const still = await page.evaluate(() => new Promise<boolean>((done) => {
          const el = document.querySelector('.attach-sheet')
          if (!el) return done(true)
          const before = el.getBoundingClientRect()
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const now = el.getBoundingClientRect()
            done(el.isConnected && !el.getAnimations().some((a) => a.playState === 'running') && now.top === before.top && now.height === before.height)
          }))
        }))
        if (still) return
      }
    }
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await settled()
    const half = await rect(page, '.attach-sheet'), header = await rect(page, '.chat-header'), box = await rect(page, '.composer-box')
    const bar0 = await rect(page, '.attach-bar')
    // Laid out once at its full height: the drawer's own box never changes while it is moved.
    const laid = () => page.locator('.attach-sheet').evaluate((el) => [(el as HTMLElement).offsetHeight, document.querySelector<HTMLElement>('.attach-photos')!.clientHeight, document.querySelector<HTMLElement>('.attach-grid')!.offsetHeight].join(' '))
    const laidOut = await laid()
    const first = await rect(page, '.attach-tile', 1)
    expect(await height()).toBe('half')
    // A tap on a photo is the photo's, near the handle too.
    await page.touchscreen.tap(first.x + first.w / 2, half.y + 40)
    await expect.poll(() => photos.first().getAttribute('aria-pressed')).toBe('true')
    // Drawn up from half by its handle, it follows the finger 1:1 while held.
    // (Stamped 16ms apart, as a finger moves; held still 300ms before it lifts, so no flick.)
    const t0 = await page.evaluate(([x, y]) => {
      const target = document.elementFromPoint(x!, y!)!, touch = (cy: number) => new Touch({ identifier: 1, target, clientX: x!, clientY: cy })
      const t0 = performance.now()
      const send = (type: string, cy: number, t: number) => { const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: [touch(cy)], changedTouches: [touch(cy)] }); Object.defineProperty(e, 'timeStamp', { value: t }); target.dispatchEvent(e) }
      send('touchstart', y!, t0)
      ;[y! - 10, y! - 160, y! - 310].forEach((cy, i) => send('touchmove', cy, t0 + 16 * (i + 1)))
      return t0
    }, [half.x + half.w / 2, half.y + 12])
    await expect.poll(async () => Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(half.y) - 310)
    // Held 310pt up, including the first move, the drawer and photos are the size they were.
    expect(await laid()).toBe(laidOut)
    expect(Math.round((await rect(page, '.attach-bar')).bottom)).toBe(Math.round(bar0.bottom))
    // The box and the chat stay where they are: the drawer lies over them.
    expect((await rect(page, '.composer-box')).y).toBe(box.y)
    await page.evaluate(([x, y, t]) => {
      const target = document.elementFromPoint(x!, y!)!, touch = new Touch({ identifier: 1, target, clientX: x!, clientY: y! })
      const e = new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [touch] })
      Object.defineProperty(e, 'timeStamp', { value: t! + 48 + 300 })
      target.dispatchEvent(e)
    }, [half.x + half.w / 2, half.y - 298, t0])
    // Let go past halfway up, held still: it settles at full, its top on the header's bottom.
    await expect.poll(height).toBe('full')
    await settled()
    expect(await laid()).toBe(laidOut)
    if (shots) await page.screenshot({ path: path.join(shots, 'drawer-full.png') })
    expect(Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(header.bottom))
    expect(Math.round((await rect(page, '.attach-sheet')).bottom)).toBe(874)
    expect(await photos.count()).toBeGreaterThanOrEqual(60)
    // The bar is at the foot of the screen at either height, and the last row scrolls clear of it.
    expect(Math.round((await rect(page, '.attach-bar')).bottom)).toBe(Math.round(bar0.bottom))
    // (Scrolling to the end brings older photos in: to the end of those too.)
    await expect.poll(async () => {
      await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
      return (await rect(page, '.attach-grid > li >> nth=-1')).bottom <= (await rect(page, '.attach-bar')).y
    }).toBe(true)
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 0 }))
    // Full: a finger up on the photos scrolls them; scrolled, down scrolls them back.
    const mid = await rect(page, '.attach-tile', 9)
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], -150, true)).toBe(true)
    expect(await height()).toBe('full')
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 300 }))
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 150, true)).toBe(true)
    expect(await height()).toBe('full')
    // At the photos' top, a pull down moves the drawer: a short one settles back at full...
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 0 }))
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 60, true)).toBe(false)
    await settled()
    expect(await height()).toBe('full')
    // ...a long slow one settles at half, nearer...
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 380, true)).toBe(false)
    await settled()
    expect(await height()).toBe('half')
    expect(Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(half.y))
    // ...a flick up from half goes to full, a flick down from full to half, a flick down from half closes.
    const grab = async () => { const r = await rect(page, '.attach-sheet'); return [r.x + r.w / 2, r.y + 12] as [number, number] }
    expect(await pull(page, await grab(), -100)).toBe(false)
    await expect.poll(height).toBe('full')
    await settled()
    expect(await pull(page, await grab(), 100)).toBe(false)
    await expect.poll(height).toBe('half')
    await settled()
    expect(await pull(page, await grab(), 100)).toBe(false)
    await sheet(page).waitFor({ state: 'detached' })
    // Full, Back and a touch on the header put it away too.
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await settled()
    expect(await pull(page, await grab(), -100)).toBe(false)
    await expect.poll(height).toBe('full')
    await settled()
    await page.goBack()
    await sheet(page).waitFor({ state: 'detached' })
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('every control in the sheet, the thumbnails\' remove marks and the file options are 44pt touch targets', async () => {
  const id = await thread('Targets')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Targets')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    for (const n of [0, 1, 2]) await photos.nth(n).tap()
    // Every button in the sheet, and the + itself, is at least 44pt each way. (Not the handle: the
    // sheet's whole width, 32pt down to the photos.)
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.attach-sheet button:not(.attach-grab), .composer .attach')].map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect()] as const).filter(([, r]) => r.width < 44 || r.height < 44).map(([n]) => n))
    expect(small).toEqual([])
    // A remove mark is a 20pt disc that answers over 44pt each way, reaching up (the scroller does
    // not cut it) rather than down over the picture, and inward over its own thumbnail's corner
    // rather than past it: the thumbnail's middle stays the thumbnail's.
    const marks = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.upload-thumb-remove')].map((b) => {
      const r = b.getBoundingClientRect(), cx = r.x + r.width / 2, top = r.y - 17, bottom = r.bottom + 5
      const t = b.closest('.upload-thumb')!.getBoundingClientRect()
      return [r.width, ...[[cx - 31, top], [cx + 11, top], [cx - 31, bottom], [cx + 11, bottom], [cx, top], [cx, bottom]].map(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.upload-thumb-remove') === b), Math.round(bottom - (t.y + t.height / 2)) < -6]
    }))
    expect(marks).toEqual([[20, true, true, true, true, true, true, true], [20, true, true, true, true, true, true, true], [20, true, true, true, true, true, true, true]])
    // The row takes touches in its own space too: a finger there scrolls it.
    const row = await rect(page, '.upload-row')
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.upload-row') !== null, [row.right - 20, row.y + 30])).toBe(true)
    // The file options are 44pt rows or taller; the button under them is drawn 40 and answers over 44.
    await plus(page).tap()
    await sheet(page).waitFor({ state: 'detached' })
    await page.locator('.composer textarea').blur()
    await page.locator('.upload-thumb-open').first().tap()
    const options = page.locator('.sheet-layer.phone .sheet')
    await options.waitFor()
    expect(await options.locator('.sheet-wide').evaluate((b: HTMLElement) => [b.offsetHeight, b.offsetHeight - 2 * parseFloat(getComputedStyle(b, '::before').top)])).toEqual([40, 44])
    expect(await options.locator('button:not(.sheet-wide)').evaluateAll((all) => all.map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)).every((d) => d >= 44))).toBe(true)
    // The empty states' button is one as everywhere, 32 tall.
    await page.keyboard.press('Escape')
    await page.evaluate(() => { window.__shell.access = 'denied' })
    await plus(page).tap()
    await page.getByText('Vocorum cannot see your photos.').waitFor()
    expect(await sheet(page).getByRole('button', { name: 'Settings' }).evaluate((b) => b.getBoundingClientRect().height)).toBe(32)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('a phone on its side: the sheet leaves the chat room above the box, shows whole rows, and keeps clear of the notch and the home indicator', async () => {
  const id = await thread('Side')
  const context = await phone({ width: 667, height: 375 }, true)
  const page = await open(context, id, 'Side')
  try {
    // The notch on the left and the home indicator below, as a phone on its side has them.
    const cdp = await context.newCDPSession(page)
    const insets = await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 0, left: 47, bottom: 21, right: 47 } } as never).then(() => true, () => false)
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    // So short a screen leaves the photos little room above the bar: ticked here as by a tap.
    for (const n of [0, 1]) await photos.nth(n).dispatchEvent('click')
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(2)
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.attach-grid img')].slice(0, 8).every((i) => i.complete))
    await still(page, 'sheet-667x375-side')
    const [panel, box, head, msgs, first, tools] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box'), await rect(page, '.chat-header'), await rect(page, '.messages'), await rect(page, '.attach-tile', 0), await rect(page, '.attach-bar')]
    // The whole box shows under the header, with the chat still there between.
    expect(box.y).toBeGreaterThan(head.bottom)
    expect(msgs.h).toBeGreaterThanOrEqual(1)
    expect(panel.h).toBeLessThanOrEqual(Math.round(375 * 0.55))
    // Nothing goes past the bottom of the screen, the row of files included.
    expect(panel.bottom).toBeLessThanOrEqual(375)
    // More than four columns, each about the upright size.
    const columns = await page.locator('.attach-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
    expect(columns).toBeGreaterThan(4)
    expect(first.h).toBeLessThan(120)
    if (insets) {
      // Clear of the notch on either side, once: the app keeps clear of it, and the photos sit
      // their 12pt in from there, as upright. The bar clear of the home indicator.
      expect(Math.round(first.x)).toBe(47 + 12)
      const last = await page.locator('.attach-grid > li').nth(columns - 1).evaluate((el) => el.getBoundingClientRect().right)
      expect(Math.round(last)).toBe(667 - 47 - 12)
      expect(tools.bottom).toBeLessThanOrEqual(375 - 12)
    }
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('the app says whether it has the photo library: then there is no probe; an older app is asked once', async () => {
  const id = await thread('Features')
  for (const [features, grid, probed] of [[['upload-pieces', 'photos'], true, 0], [['upload-pieces'], false, 0], [undefined, true, 1]] as const) {
    const context = await phone({ width: 390, height: 844 }, true, features as string[] | undefined)
    const page = await open(context, id, 'Features')
    try {
      // Before the sheet opens: the only status call is an older app's probe.
      await page.waitForTimeout(300)
      expect(await shellState(page, (s) => s.statused ?? 0)).toBe(probed)
      await plus(page).tap()
      await bar(page).waitFor()
      await page.waitForTimeout(400)
      await still(page, `features-${(features ?? ['none']).join('-')}`)
      if (grid) await page.locator('.attach-grid').waitFor()
      else { await page.waitForTimeout(300); expect(await page.locator('.attach-grid, .attach-photos').count()).toBe(0) }
      expect(await bar(page).getByRole('button').first().innerText()).toBe('Photos')
    } finally { await context.close() }
  }
}, 90_000)

test.skipIf(!ready)('an iPad window narrower than the desktop layout (Slide Over, Split View): the sheet and its bar fit, the photos stay near the upright size', async () => {
  const id = await thread('Pad')
  for (const [width, app] of [[320, false], [320, true], [507, true], [694, true]] as const) {
    const context = await phone({ width, height: 1024 }, app)
    const page = await open(context, id, 'Pad')
    try {
      await plus(page).tap()
      await bar(page).waitFor()
      if (app) await expect.poll(() => page.locator('.attach-grid > li').count()).toBeGreaterThan(30)
      await page.waitForTimeout(300)
      await still(page, `sheet-ipad-${width}${app ? '-app' : ''}`)
      // Every action shows whole, inside the window, at least 44pt wide.
      const tools = await page.locator('.attach-bar button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.right, r.width] }))
      for (const [left, right, w] of tools) { expect(left).toBeGreaterThanOrEqual(0); expect(right).toBeLessThanOrEqual(width); expect(w).toBeGreaterThanOrEqual(44) }
      const outer = await page.locator('.attach-bar').evaluate((el) => [el.scrollWidth <= el.clientWidth, el.getBoundingClientRect().left >= 0, el.getBoundingClientRect().right <= innerWidth])
      expect(outer).toEqual([true, true, true])
      expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth)).toBe(true)
      if (app) {
        const tile = await rect(page, '.attach-tile', 1)
        expect(tile.w).toBeGreaterThanOrEqual(68)
        expect(tile.w).toBeLessThanOrEqual(124)
      }
    } finally { await context.close() }
  }
}, 120_000)

test.skipIf(!ready)('the iPhone app: Photos opens iOS\'s own picker; 173 picked come back at once as thumbnails, go up two at a time at Send, and a cancel adds nothing', async () => {
  const id = await thread('Pick')
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-pick'])
  const page = await open(context, id, 'Pick')
  try {
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    // What iOS's picker hands back: most with library ids, some only for this run of the app.
    const chosen = await page.evaluate(() => Array.from({ length: 173 }, (_, i) => (i % 10 === 3 || i >= 150 ? { id: `pick-${i}-a1b2`, kind: 'image', width: 0, height: 0, created: 0, name: `IMG_${9000 + i}.jpg` } : { id: 'P' + String(i).padStart(3, '0') + '-L0-001', kind: 'image', width: 3024, height: 4032, created: Date.UTC(2026, 10, 30, 12) - i * 600000, name: 'IMG_' + (4150 - i) + '.jpg' })))
    // Cancelled: nothing is added, and no file input was used.
    const inputs: string[] = []
    page.on('filechooser', () => inputs.push('file input'))
    await plus(page).tap()
    await bar(page).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => shellState(page, (s) => s.picked)).toBe(1)
    await page.waitForTimeout(200)
    expect(await thumbs.count()).toBe(0)
    // 173 picked: back at once as thumbnails above the box, nothing read or uploaded yet.
    await page.evaluate((items) => { window.__shell.pickSome = items }, chosen)
    await bar(page).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => thumbs.count(), { timeout: 5000 }).toBe(173)
    expect(inputs).toEqual([])
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    expect(await thumbs.nth(3).evaluate((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname])).toEqual(['IMG_9003.jpg', '/app/photos/thumb/pick-3-a1b2'])
    // Those also in the grid show their tick there.
    await expect.poll(() => page.locator('.attach-grid .attach-tile.on').count()).toBeGreaterThanOrEqual(50)
    if (shots) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, 'pick-173.png') }) }
    // A relaunch: the pick-only ones are gone quietly; the library ones come back.
    await page.reload()
    await page.getByRole('textbox', { name: /^Message "?Pick/ }).waitFor()
    const kept = chosen.filter((c) => !c.id.startsWith('pick-')).length
    await expect.poll(() => thumbs.count(), { timeout: 10_000 }).toBe(kept)
    expect(await page.getByText('could not be restored', { exact: false }).count()).toBe(0)
    // Send: every one goes up, two at a time, and the message carries them all.
    await page.locator('.composer .send').tap()
    await expect.poll(() => thumbs.count()).toBe(0)
    await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: unknown[] }> }).messages[0]!.attachments.length, { timeout: 60_000 }).toBe(kept)
    expect(await shellState(page, (s) => [s.uploads.filter((u) => u.state === 'done').length, s.most])).toEqual([kept, 2])
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('the iPhone app: the system asks once; limited access offers more photos; denied points to Settings', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Access')
  const context = await phone(viewport, true)
  // Not asked yet: the first opening asks, and the person allows a few photos only.
  await context.addInitScript(() => { const s = window.__shell; s.access = 'undetermined'; s.answer = 'limited' })
  const page = await open(context, id, 'Access')
  try {
    const tiles = page.locator('.attach-grid > li > .attach-tile')
    await plus(page).tap()
    await expect.poll(() => tiles.count()).toBe(7)
    expect(await shellState(page, (s) => [s.asked, s.access])).toEqual([1, 'limited'])
    // Limited: after the camera, a tile for the system's sheet to share more; the list is read again after it.
    expect(await tiles.evaluateAll((all) => all.slice(0, 3).map((el) => el.classList.contains('camera') ? 'camera' : el.classList.contains('more') ? el.textContent : 'photo'))).toEqual(['camera', 'Select more photos', 'photo'])
    await still(page, 'sheet-390x844-limited')
    await tiles.nth(1).tap()
    await expect.poll(() => tiles.count()).toBe(10)
    expect(await shellState(page, (s) => [s.managed, s.asked])).toEqual([1, 1])
    // Back from another app with all photos allowed: the list is read again, and the tile is gone.
    await page.evaluate(() => { window.__shell.access = 'granted'; document.dispatchEvent(new Event('visibilitychange')) })
    await expect.poll(() => tiles.count()).toBe(61)
    expect(await page.locator('.attach-tile.more').count()).toBe(0)
    // Denied: no photos, the camera tile alone, a quiet line and the way to Settings. The bar is still there.
    await plus(page).tap()
    await page.evaluate(() => { window.__shell.access = 'denied' })
    await page.locator('.composer textarea').blur()
    await plus(page).tap()
    await page.getByText('Vocorum cannot see your photos.').waitFor()
    expect([await tiles.count(), await tiles.first().getAttribute('aria-label'), await bar(page).getByRole('button').allInnerTexts()]).toEqual([1, 'Camera', ['Photos', 'Files', 'Schedule', 'Voice']])
    await still(page, 'sheet-390x844-denied')
    await sheet(page).getByRole('button', { name: 'Settings' }).tap()
    await expect.poll(() => shellState(page, (s) => [s.settings, s.asked])).toEqual([1, 1])
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('the iPhone app: a photo held in the grid opens its sheet, as Discord\'s: the picture, Edit Image, and a green Add file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Peek')
  const context = await phone(viewport, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  const page = await open(context, id, 'Peek')
  try {
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    const cdp = await context.newCDPSession(page)
    const held = page.locator('.sheet-layer .sheet:has(.sheet-preview)')
    const hold = async () => {
      const tile = (await photos.first().boundingBox())!
      const at = { x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
      await held.waitFor()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await hold()
    await held.waitFor()
    const geometry = async () => {
      await held.locator('img').evaluate((image: HTMLImageElement) => image.decode())
      return Promise.all(['.sheet-layer.phone .sheet', '.sheet-preview img', '.sheet-wide', '.attach-sheet'].map((s) => rect(page, s)))
    }
    const gridPreview = await geometry()
    expect(await held.locator('.sheet-title').isVisible()).toBe(false)
    // Opening a preview is not a selection. An action on it may add the file.
    expect(await photos.first().getAttribute('aria-pressed')).toBe('false')
    expect(await held.getByRole('menuitem').allInnerTexts().then((all) => all.map((s) => s.trim()))).toEqual(['Image Description', 'Edit Image', 'Add file'])
    await held.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).waitFor()
    expect(await held.locator('.sheet-wide').evaluate((el) => el.classList.contains('success'))).toBe(true)
    await still(page, 'sheet-390x844-held')
    await held.getByRole('menuitem', { name: 'Add file' }).tap()
    await expect.poll(() => photos.first().getAttribute('aria-pressed')).toBe('true')
    await page.locator('.upload-thumb-open').first().tap()
    await held.waitFor()
    expect(await geometry()).toEqual(gridPreview)
    expect(await held.locator('.sheet-title').isVisible()).toBe(false)
    await held.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
    await held.waitFor({ state: 'detached' })
    // Held again, now in the message: Remove file, red.
    await hold()
    await held.waitFor()
    expect(await held.locator('.sheet-wide').innerText()).toBe('Remove file')
    expect(await held.getByRole('menuitemcheckbox').getAttribute('aria-checked')).toBe('true')
    // Edit Image: the editor opens on it as the sheet showed it, and it lies still once the app has made the one to edit.
    const { promise: made, resolve: give } = Promise.withResolvers<void>()
    await context.route('**/app/photos/thumb/*?edit=1*', async (route) => { await made; await route.fallback() })
    await held.getByRole('menuitem', { name: 'Edit Image' }).tap()
    await page.getByRole('dialog', { name: 'Edit image' }).waitFor()
    const stands = page.locator('.image-editor-picture > img'), lies = () => rect(page, '.image-editor canvas')
    await stands.waitFor()
    expect(new URL(await stands.evaluate((img: HTMLImageElement) => img.src)).searchParams.get('w')).toBe('512')
    const first = await lies()
    give()
    await stands.waitFor({ state: 'detached' })
    expect(await lies()).toEqual(first)
  } finally { await context.close() }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!ready || !shots)(`app: preview comparison in ${theme}`, async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    await context.addInitScript((name) => localStorage.setItem('theme', name), theme)
    const page = await open(context, await thread('Preview'), 'Preview')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    expect(await page.evaluate(() => document.documentElement.dataset['theme'] ?? 'vocorum')).toBe(theme)
    await plus(page).tap()
    const tile = page.locator('.attach-tile:not(.camera):not(.more)').first()
    await tile.tap()
    const thumb = page.locator('.upload-thumb-open').first()
    await thumb.waitFor()
    const panel = page.locator('.sheet-layer.phone .sheet:has(.sheet-preview)')
    const cdp = await context.newCDPSession(page)
    for (const path of ['grid', 'draft']) {
      if (path === 'grid') {
        await tile.tap({ trial: true })
        const r = (await tile.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
        await panel.waitFor()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await thumb.tap()
      await panel.locator('.sheet-preview img').evaluate((el: HTMLImageElement) => el.decode())
      await still(page, `attachment-${theme}-${path}`)
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
    }
  } finally { await context.close() }
}, 45_000)

// The open drawer reaches far below the screen: whatever asks to see a photo there (a screen reader, a script) moves its
// list, and moved the whole app too, its header off the screen, with nothing to bring it back.
test.skipIf(!ready)('app: a photo below the screen asked into view leaves the app in its place', async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Attachment reach'), 'Attachment reach')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await plus(page).tap()
    await page.locator('.attach-tile:not(.camera):not(.more)').first().waitFor()
    await page.locator('.attach-tile').last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const place = () => page.evaluate(() => ({ app: document.querySelector('.app')!.getBoundingClientRect().top, frame: document.getElementById('root')!.scrollTop }))
    await expect.poll(place).toEqual({ app: 0, frame: 0 })
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: the preview starts at the pressed thumbnail and the drawer stays still behind it', async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Attachment motion'), 'Attachment motion')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await plus(page).tap()
    const tile = page.locator('.attach-tile:not(.camera):not(.more)').first()
    await tile.tap()
    const thumbnail = page.locator('.upload-thumb-open').first()
    await thumbnail.waitFor()
    await page.waitForFunction(() => document.querySelector('.chat-foot')!.getAnimations({ subtree: true }).every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity))
    const from = (await thumbnail.boundingBox())!
    const drawer = await rect(page, '.attach-sheet')
    // Read the actual opening frames even on a machine too busy to sample
    // the first frame via a Playwright round trip.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const panel = document.querySelector<HTMLElement>('.sheet-layer.phone .sheet:has(.sheet-preview)')
        if (!panel) return
        observer.disconnect()
        const animations = panel.getAnimations()
        for (const a of animations) { a.pause(); a.currentTime = 0 }
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    await page.touchscreen.tap(from.x + from.width / 2, from.y + from.height / 2)
    const panel = page.locator('.sheet-layer.phone .sheet')
    await panel.waitFor()
    const start = await rect(page, '.sheet-preview img')
    expect(Math.abs(start.x + start.w / 2 - from.x - from.width / 2)).toBeLessThan(1)
    expect(Math.abs(start.y + start.h / 2 - from.y - from.height / 2)).toBeLessThan(1)
    await panel.evaluate((el) => el.getAnimations().forEach((a) => a.finish()))
    expect((await rect(page, '.sheet-preview img')).h).toBeGreaterThan(start.h)
    expect(await rect(page, '.attach-sheet')).toEqual(drawer)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    expect(await rect(page, '.attach-sheet')).toEqual(drawer)
    expect(await tile.getAttribute('aria-pressed')).toBe('true')
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: grid and attached video both play muted with scrubbing, leaving the drawer and upload queue alone', async () => {
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-video', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Video preview'), 'Video preview')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    // The app serves a silent, seekable MP4. Some Chromium builds lack H.264;
    // use a seekable WebM there to exercise the identical media controls.
    const mp4 = await page.evaluate(() => !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'))
    const format = mp4 ? 'mp4' : 'webm'
    const file = path.join(t.paths.root, `test-preview.${format}`)
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=144x192:rate=10', '-t', '4', '-an', '-pix_fmt', 'yuv420p', '-c:v', mp4 ? 'libx264' : 'libvpx', '-threads', '1', ...(mp4 ? ['-movflags', '+faststart'] : []), file], { timeout: 30_000 })
    const clip = fs.readFileSync(file)
    const visible = (shown: boolean) => page.evaluate(shown => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: shown ? 'visible' : 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, shown)
    let interrupt = false
    await context.route('**/app/photos/video/**', async (r) => {
      if (interrupt) {
        interrupt = false
        await visible(false)
        return r.fulfill({ status: 503, headers: { 'retry-after': '1', 'cache-control': 'no-store' }, body: '' })
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers()['range'] ?? '')
      const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] || clip.length - 1), clip.length - 1, start + 4 * 1024 * 1024 - 1)
      if (start > end) return r.fulfill({ status: 416, headers: { 'content-range': `bytes */${clip.length}` } })
      const partial = range || end < clip.length - 1
      const headers = { 'accept-ranges': 'bytes', ...(partial && { 'content-range': `bytes ${start}-${end}/${clip.length}` }) }
      return r.fulfill({ status: partial ? 206 : 200, headers, body: clip.subarray(start, end + 1), contentType: `video/${format}` })
    })
    await plus(page).tap()
    const tile = page.locator('.attach-tile:has(.attach-length)').first()
    await tile.waitFor()
    const box = (await tile.boundingBox())!
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    const video = page.locator('.sheet-preview video')
    await video.waitFor({ timeout: 3000 })
    expect(await video.getAttribute('src')).toBe('/app/photos/video/P004-L0-001')
    expect(await video.getAttribute('poster')).toBe('/app/photos/thumb/P004-L0-001?w=512')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    for (const action of ['Add file', 'Remove file']) {
      if (action === 'Remove file') {
        // iOS cancels an unfinished preparation on backgrounding. The same
        // preview must recover on return without another tap or upload.
        interrupt = true
        await page.evaluate(() => document.addEventListener('error', e => {
          if (e.target instanceof HTMLVideoElement) document.body.dataset['interrupted'] = 'yes'
        }, true))
        await page.locator('.upload-thumb-open').first().tap()
        await page.waitForFunction(() => document.body.dataset['interrupted'] === 'yes')
        await visible(true)
        await video.waitFor({ timeout: 3000 })
      }
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.muted && el.playsInline && el.controls && el.currentTime > 0)).toBe(true)
      await video.evaluate((el: HTMLVideoElement) => { el.pause(); el.currentTime = 1.5 })
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => !el.seeking && Math.abs(el.currentTime - 1.5) < 0.1)).toBe(true)
      await page.getByRole('menuitem', { name: action, exact: true }).tap()
      await video.waitFor({ state: 'detached' })
      await sheet(page).waitFor()
      expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    }
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('app: an unavailable local video leaves the poster and actions usable without an upload', async () => {
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-video', 'keyboard', 'keyboard-overlay'])
  try {
    let requests = 0
    await context.route('**/app/photos/video/**', (r) => { requests++; return r.fulfill({ status: 404, body: '' }) })
    const page = await open(context, await thread('Video offline'), 'Video offline')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await plus(page).tap()
    await page.locator('.attach-tile:has(.attach-length)').first().tap()
    await page.locator('.upload-thumb-open').first().tap()
    const preview = page.locator('.sheet-preview')
    await preview.getByText('Video preview unavailable').waitFor({ timeout: 4000 })
    await preview.locator('img').evaluate((el: HTMLImageElement) => el.decode())
    expect(await preview.locator('video').count()).toBe(0)
    await page.getByRole('menuitem', { name: 'Remove file', exact: true }).tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    expect(requests).toBe(1)
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('the iPhone app with photos-edit: a library photo in the row opens in Edit Image, and once edited it goes up from the page as a file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Edit photo')
  const context = await phone(viewport, true, ['photos', 'photos-edit'])
  const page = await open(context, id, 'Edit photo')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.first().tap()
    const thumb = page.locator('.footer > .upload-row > .upload-thumb').first()
    await thumb.waitFor()
    await plus(page).tap()
    await thumb.locator('.upload-thumb-open').tap()
    const options = page.locator('.sheet-layer.phone .sheet')
    await options.getByRole('menuitem', { name: 'Edit Image' }).tap()
    const editor = page.getByRole('dialog', { name: 'Edit image' })
    await page.locator('.image-editor canvas').waitFor()
    // Made of the one at the editing size, not of the 512 thumbnail that stands there first.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('edit=1')).length)).toBe(1)
    await editor.getByRole('radio', { name: 'Square' }).tap()
    await editor.getByRole('button', { name: 'Done' }).tap()
    await editor.waitFor({ state: 'detached' })
    // Now a picture in the page: its preview is ours (a blob), and it goes up as a file.
    await expect.poll(() => thumb.locator('img').getAttribute('src')).toMatch(/^blob:/)
    expect(await thumb.getAttribute('aria-label')).toMatch(/\.jpg$/)
    await page.locator('.composer .send').tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: Array<{ filename: string; width?: number; height?: number }> }> }).messages[0]?.attachments.length ?? 0).toBe(1)
    // The app was not asked to send the original.
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('words in the box: the + sheet offers them As file, as Discord\'s Upload message as file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('As file')
  const context = await phone(viewport, false)
  const page = await open(context, id, 'As file')
  try {
    await plus(page).tap()
    await bar(page).waitFor()
    expect(await bar(page).getByRole('button', { name: 'As file' }).count()).toBe(0)
    await plus(page).tap()
    await page.locator('.composer textarea').fill('A long note that should go up as a file')
    await plus(page).tap()
    await bar(page).getByRole('button', { name: 'As file' }).tap()
    await page.locator('.upload-row > .upload-thumb[aria-label="message.txt"]').waitFor()
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('desktop: + is still the menu', async () => {
  const id = await thread('Desk')
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await open(context, id, 'Desk')
  try {
    await plus(page).click()
    expect(await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).toEqual(['Upload a file', 'Schedule message', 'Record voice message'])
    expect(await page.locator('.attach-sheet').count()).toBe(0)
    expect(await plus(page).evaluate((el) => [el.classList.contains('on'), getComputedStyle(el.querySelector('svg')!).transform])).toEqual([false, 'none'])
  } finally { await context.close() }
}, 60_000)
