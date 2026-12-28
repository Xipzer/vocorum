// A voice note shows in the chat the moment it is let go, as a typed message does: the sending
// look, its waveform and length from the recording on this device, playable from it. It becomes
// the hub's message when the send completes. A send the hub refuses leaves the row where it
// is, failed, with Retry, as a typed message's. The hub's conversion is slowed here by holding
// the upload.
//
// PENDING_DIST  another build's web/dist, drawn with the same steps for pairs (checks skipped)
// PENDING_SHOTS a folder for stills: <stage>-<view>.png, a second after letting go
// PENDING_STAGE the stage name in the stills (default: after)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page, type Route } from 'playwright-core'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const other = process.env['PENDING_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['PENDING_SHOTS']
const stage = process.env['PENDING_STAGE'] ?? 'after'
const checks = !other
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string

beforeAll(async () => {
  if (!ready) return
  if (shots) fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 90_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const SLOW = { timeout: 30_000 }
const timerAt = (page: Page, seconds: number) => page.waitForFunction((s) => { const t = document.querySelector('.recording-label .num')?.textContent; return !!t && Number(t.slice(2)) >= s }, seconds, { polling: 'raf', ...SLOW })
const pageWait = (page: Page, ms: number) => page.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms)

async function open(view: 'phone' | 'desktop') {
  const phone = view === 'phone'
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 402, height: 874 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 3 : 1, ...(phone && { hasTouch: true, isMobile: true }), serviceWorkers: 'block', reducedMotion: 'reduce' })
  // Bytes of audio the recorder has handed over: a note with nothing in it is not sent.
  await context.addInitScript(() => {
    const w = window as unknown as { heard: number }
    w.heard = 0
    window.MediaRecorder = class extends MediaRecorder { constructor(stream: MediaStream, options?: MediaRecorderOptions) { super(stream, options); this.addEventListener('dataavailable', (e) => { w.heard += e.data.size }) } }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`chromium-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  if (phone) await page.reload()
  await page.locator('.message').last().waitFor()
  const mic = page.getByRole('button', { name: 'Record a voice message' })
  await mic.waitFor()
  // On a starved machine the encoder can be a second behind the clock.
  const heard = () => page.waitForFunction(() => (window as unknown as { heard: number }).heard >= 4096, undefined, SLOW)
  // Records a little over two seconds and lets go: a held touch on a phone, a click and Enter on a desktop.
  const record = async () => {
    if (phone) {
      // Until the mic has stopped moving (the box settles after the load).
      await page.waitForFunction(() => {
        const w = window as unknown as { micAt?: string[] }, r = document.querySelector('[aria-label="Record a voice message"]')?.getBoundingClientRect()
        const at = r ? `${r.x},${r.y},${r.width}` : ''
        w.micAt = [...(w.micAt ?? []), at].slice(-10)
        return at !== '' && w.micAt.length === 10 && w.micAt.every((x) => x === at)
      }, null, { polling: 'raf', ...SLOW })
      const box = (await mic.boundingBox())!, at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
      await page.locator('.recording-label').waitFor()
      await timerAt(page, 2)
      await heard()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await mic.click()
      await page.locator('.recording-label').waitFor()
      await timerAt(page, 2)
      await heard()
      await page.keyboard.press('Enter')
    }
    await page.locator('.recording-label').waitFor({ state: 'detached' })
  }
  return { context, page, record }
}

// The hub's conversion, held: the upload is answered only once `release` is called.
async function holdUploads(page: Page, answer: 'pass' | 'fail' = 'pass') {
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  const seen: Route[] = []
  await page.route('**/client/uploads/parts**', async (route) => {
    seen.push(route)
    await held
    if (answer === 'fail') await route.fulfill({ status: 400, body: 'Bad multipart body' })
    else await route.fallback()
  })
  return { release: () => release(), seen }
}

const rows = (page: Page) => page.locator('.message .voice-message')
const sending = (page: Page) => page.locator('.message.sending')

test.skipIf(!ready)('let go: the note shows at once as sending, plays from this device, and becomes the hub\'s message', async () => {
  for (const view of ['phone', 'desktop'] as const) {
    const { context, page, record } = await open(view)
    try {
      const before = await rows(page).count()
      const hold = await holdUploads(page)
      await record()
      // A second after letting go, the hub still converting.
      await pageWait(page, 1000)
      await page.mouse.move(0, 0)
      if (shots) await page.screenshot({ path: path.join(shots, `${stage}-${view}.png`), animations: 'disabled' })
      let length = ''
      if (checks) {
        expect(hold.seen.length).toBe(1)
        const row = sending(page)
        expect(await row.count()).toBe(1)
        // Its waveform and length come from the recording here.
        const note = row.locator('.voice-message')
        expect(await note.count()).toBe(1)
        length = await note.locator('.voice-time').innerText()
        expect(length).toMatch(/^0:0\d$/)
        expect(await note.locator('.voice-wave i, .voice-wave span, svg rect, .voice-bars > *').count()).toBeGreaterThan(0)
        expect(await row.getByText('Voice note', { exact: true }).count()).toBe(1)
        // Played from this device: the audio is the recording's own bytes.
        expect(await note.locator('audio').getAttribute('src')).toMatch(/^blob:/)
        // The message box is free: no unsent note waits in it.
        expect(await page.getByRole('group', { name: 'Voice recording' }).count()).toBe(0)
        expect(await rows(page).count()).toBe(before + 1)
      }
      hold.release()
      // The hub's message takes its place: one row, no longer sending. Here it still plays the recording's
      // own bytes, or he would wait for his own note to come back; opened afresh, its audio is the hub's.
      await page.locator('.message:not(.sending) .voice-message').nth(before).waitFor(SLOW)
      if (checks) {
        await sending(page).waitFor({ state: 'detached', ...SLOW })
        expect(await rows(page).count()).toBe(before + 1)
        const audio = rows(page).last().locator('audio'), time = rows(page).last().locator('.voice-time')
        expect(await audio.getAttribute('src')).toMatch(/^blob:/)
        // The same length as it showed while sending: both are the recording's own.
        expect(await time.innerText()).toBe(length)
        await page.reload()
        await rows(page).nth(before).waitFor(SLOW)
        expect(await audio.getAttribute('src')).toMatch(/^\/attachments\//)
        expect(await time.innerText()).toBe(length)
      }
      await page.unroute('**/client/uploads/parts**')
    } finally {
      await context.close()
    }
  }
}, 180_000)

test.skipIf(!ready || !checks)('a send that fails: the note stays in the chat, failed, with Retry, and Retry shows it sending again', async () => {
  for (const view of ['phone', 'desktop'] as const) {
    const { context, page, record } = await open(view)
    try {
      const before = await rows(page).count()
      const hold = await holdUploads(page, 'fail')
      await record()
      await sending(page).waitFor()
      hold.release()
      // Refused: it stays where it was sent, failed, and the box holds nothing.
      const failed = page.locator('.message.unsent'), draft = page.getByRole('group', { name: 'Voice recording' })
      await failed.locator('.send-failed').waitFor(SLOW)
      await sending(page).waitFor({ state: 'detached' })
      expect([await rows(page).count(), await draft.count()]).toEqual([before + 1, 0])
      if (shots) await page.screenshot({ path: path.join(shots, `${stage}-failed-${view}.png`), animations: 'disabled' })
      // Retry (in the row's sheet on a phone): sending again in the chat.
      await page.unroute('**/client/uploads/parts**')
      const again = await holdUploads(page)
      if (view === 'phone') {
        await failed.locator('.error-row-text').click()
        await page.locator('.sheet-layer').getByText('Retry', { exact: true }).click()
      } else await failed.getByRole('button', { name: 'Retry', exact: true }).click()
      await sending(page).waitFor()
      expect(await draft.count()).toBe(0)
      again.release()
      await page.locator('.message:not(.sending) .voice-message').nth(before).waitFor(SLOW)
      await sending(page).waitFor({ state: 'detached', ...SLOW })
      expect(await rows(page).count()).toBe(before + 1)
      await page.unroute('**/client/uploads/parts**')
    } finally {
      await context.close()
    }
  }
}, 180_000)
