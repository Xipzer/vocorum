// What the tests of the phone's + sheet share: a hub, a phone, and the app's shell with a library of 150 drawn photos.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, beforeAll } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

export const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
export const cache = path.join(os.homedir(), '.cache/ms-playwright')
export const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
export const shots = process.env['HUB_SCREENSHOTS']
export const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
export const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
export const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

// A picture in two tones with a band across it, taller than wide as a phone's photo is.
export function png(width: number, height: number, [r, g, b]: [number, number, number]) {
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
export const hue = (i: number): [number, number, number] => { const h = (i * 47) % 360, f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (0.5 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))) }; return [f(0), f(8), f(4)] }

export type Shell = { prepared?: string[][]; picked: number; pickSome: unknown[]; running: number; most: number; statused?: number; access: string; answer: string; asked: number; managed: number; settings: number; listed: number; shared: number; gone: string[]; fail: Record<string, string | { status?: number; message: string }>; held: boolean; release: () => void; uploads: Array<{ id: string; filename: string; token: string; state: string }>; cancelled: string[] }
declare global {
  interface Window { __shell: Shell; overlapAudio: { streams: MediaStream[]; chunks: Blob[] } }
}

// The iPhone app's shell, standing in for the native side: the page is told it is the app, its
// events come from the hub's own socket, and the photo bridge answers from a library of 150
// items, every ninth a video. An upload goes to the hub from here, as the shell's does, and can
// be held half way, refused with a reason, or cancelled by its token.
export const shell = `(() => {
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
      if (cmd === 'photos_ready') { (shell.prepared ??= []).push(args.ids); return null }
      if (cmd === 'photos_pick') { shell.picked++; const items = shell.pickSome; await gate; return items }
      if (cmd === 'photos_upload_cancel') { shell.cancelled.push(args.token); stops.get(args.token)?.(); return null }
      return null
    },
  }
})()`

export let t: Awaited<ReturnType<typeof startTestHub>>
export let owner: Awaited<ReturnType<typeof pairedDevice>>
export let browser: Browser
export let general: string

/** One hub and one browser for a file. */
export function oneHub() {
  beforeAll(async () => {
    if (!ready) return
    t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
    owner = await pairedDevice(t.hub)
    browser = await chromium.launch({ executablePath: chrome, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
    general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  }, 60_000)
  afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })
}

export async function thread(name: string) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (const line of ['First of three lines in the thread.', 'The second line.', 'The last line before the box.']) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: line } })
  return id
}
// `app`: inside the iPhone app, with its photo bridge. Otherwise a phone's browser.
// `features`: what the app says it can do in /app/info; absent, an app from before it said so.
export async function phone(viewport: { width: number; height: number }, app: boolean, features?: string[]) {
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
export async function open(context: BrowserContext, id: string, name: string) {
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: new RegExp(`^Message "?${name}`) }).waitFor()
  return page
}
// Where an element shows: what of it is on the screen. The photo drawer is always its full height
// and stands lower by a transform, so at its half height its foot is below the screen's bottom edge.
export const rect = (page: Page, selector: string, nth = 0) => page.locator(selector).nth(nth).evaluate((el) => { const r = el.getBoundingClientRect(), bottom = Math.min(r.bottom, innerHeight); return { x: r.x, y: r.y, w: r.width, h: bottom - r.y, right: r.right, bottom } })
export const still = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }) } }
// A finger put down at `at` and drawn `dy` down (up if negative), as touch events sent in one go,
// each stamped with the time the finger would have been there (the page reads speed from the
// events' own times): a flick by default (8 moves 16ms apart, lifted at once), or `slow` (40ms
// apart, then held still 200ms before it lifts, so it carries no speed). However busy the machine,
// the gesture is the same. Whether no move was taken from the page (the page's own scroll had it).
export const pull = (page: Page, at: [number, number], dy: number, slow = false) => page.evaluate(([x, y, dy, slow]) => {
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
export const plus = (page: Page) => page.getByRole('button', { name: 'Add to message' })
export const sheet = (page: Page) => page.getByRole('region', { name: 'Add to message' })
export const bar = (page: Page) => page.getByRole('toolbar', { name: 'Add to message' })
// A message whose files are still going up: in the chat from Send on, with a ring on each tile (uploads.ts).
export const goingUp = (page: Page) => page.locator('.message.uploading')
export const rings = (page: Page) => goingUp(page).locator('.tile-upload').evaluateAll((all) => all.map((el) => el.getAttribute('aria-valuenow')))
export const focused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.composer textarea'))
export const shellState = <T,>(page: Page, read: (s: Shell) => T) => page.evaluate(`(${read.toString()})(window.__shell)`) as Promise<T>

export const overlayPhone = async (theme: string) => {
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
export const resume = (p: Page) => p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 1500 } })))
