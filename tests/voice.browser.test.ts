// Voice notes in the built PWA, with Chromium's fake microphone: click to
// record on desktop (Enter sends, Esc cancels) and hold to record on a touch
// phone. The demo bot answers voice notes. Screenshots go to $HUB_SCREENSHOTS.
// Wherever a recording ends, the microphone, the recorder and the level meter are let go.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, listedThread, sharedFile, startTestHub, tips, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOICE_TEST_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string

async function pair(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`chromium-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  return cdp
}

const voiceBrowser = () => chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await voiceBrowser()
  origin = `http://localhost:${hub.port}`
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

type MediaSeen = { asked: number; tracks: MediaStreamTrackState[]; recorders: RecordingState[]; contexts: AudioContextState[] }
declare global {
  interface Window {
    mediaWatch: { hold: () => void; open: () => void; unplug: () => void; read: () => MediaSeen; heard: () => number }
  }
}

// Every microphone stream, MediaRecorder and AudioContext the page opens, so a test can see
// each one let go. `hold` keeps the next microphone from opening until `open`; `unplug` ends
// the tracks the way a pulled headset does.
function watchMedia(localTrack = false) {
  if (!navigator.mediaDevices) return
  const streams: MediaStream[] = [], recorders: MediaRecorder[] = [], contexts: AudioContext[] = []
  let asked = 0, gate: Promise<void> | null = null, open = () => {}
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  // The rapid Escape/reopen case tests the input sequence. Give each open a
  // new track without reopening Chromium's shared fake device three times.
  // Keep the test source separate from the recorder's measured contexts.
  const SourceContext = window.AudioContext
  let source: MediaStreamAudioDestinationNode | undefined
  const local = async () => {
    if (!source) {
      const context = new SourceContext()
      source = context.createMediaStreamDestination()
      const tone = context.createOscillator()
      tone.connect(source)
      tone.start()
      await context.resume()
    }
    return source.stream.clone()
  }
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    asked++
    const wait = gate, stream = await (localTrack ? local() : get(constraints))
    streams.push(stream)
    await wait
    return stream
  }
  window.AudioContext = class extends AudioContext { constructor(options?: AudioContextOptions) { super(options); contexts.push(this) } }
  let heard = 0
  window.MediaRecorder = class extends MediaRecorder { constructor(stream: MediaStream, options?: MediaRecorderOptions) { super(stream, options); recorders.push(this); this.addEventListener('dataavailable', (e) => { heard += e.data.size }) } }
  window.mediaWatch = {
    hold: () => { gate = new Promise((done) => { open = () => { gate = null; done() } }) },
    open: () => open(),
    unplug: () => { for (const stream of streams) for (const track of stream.getTracks()) { track.stop(); track.dispatchEvent(new Event('ended')) } },
    // Bytes of audio the recorders have handed over so far.
    heard: () => heard,
    read: () => ({ asked, tracks: streams.flatMap((s) => s.getTracks().map((t) => t.readyState)), recorders: recorders.map((r) => r.state), contexts: contexts.map((c) => c.state) }),
  }
}
const media = (page: Page) => page.evaluate(() => window.mediaWatch.read())
// Nothing of a recording is left open: no live track, no running recorder, no open audio context.
const released = (page: Page) => expect.poll(async () => {
  const m = await media(page)
  return [...m.tracks.filter((s) => s !== 'ended'), ...m.recorders.filter((s) => s !== 'inactive'), ...m.contexts.filter((s) => s !== 'closed')]
}, SLOW).toEqual([])

// The hub's voice notes: a note still on its way shows sending in the chat, and is not counted.
const voiceNotes = (page: Page) => page.locator('.message:not(.sending) .voice-message')
// Waits are on the page's own state and clock, so they hold however busy the machine is.
const SLOW = { timeout: 30_000 }
// Until the n-th voice note (0-based) is in the chat.
const noteArrives = (page: Page, n: number) => voiceNotes(page).nth(n).waitFor(SLOW)
// Until an audio element in the row is playing.
const playing = (row: import('playwright-core').Locator) => row.locator('audio').evaluate((a: HTMLAudioElement) => new Promise<void>((done) => { const ok = () => a.currentTime > 0 && done(); a.addEventListener('timeupdate', ok); ok() }))
// Time on the page's own timers.
const pageWait = (page: Page, ms: number) => page.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms)
const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
// The controls appear at pointer down, even if the microphone is still opening. Wait for
// actual capture separately so a slow device cannot use up the clock's observation window.
async function timerAt(page: Page, seconds: number) {
  await page.locator('.recording-label[aria-busy="false"]').waitFor(SLOW)
  await page.waitForFunction((s) => {
    const label = document.querySelector('.recording-label .num')?.textContent
    if (!label) return false
    const [minutes, seconds] = label.split(':').map(Number)
    return minutes! * 60 + seconds! >= s
  }, seconds, { polling: 'raf', ...SLOW })
}

// The recording timer against the page's clock. Armed before the input that starts it: stamps
// the input and the first frame of capture, then reads the timer on every animation frame until
// checked. The timer is never ahead of the time since the input, never goes back, and, wherever
// frames have been flowing for the last 1.2 s (no gap over 250 ms), is at most a second behind
// the time since capture began. The opening frames must stay at zero.
// Pointer down precedes touchstart. The latter can target an already detached
// mic when the first frame replaces it with the recording controls.
async function watchTimer(page: Page, input: 'pointerdown') {
  await page.evaluate((input) => {
    type Watch = { inputAt: number; liveAt: number; samples: Array<[number, string, number]>; stop: boolean }
    const w = { inputAt: 0, liveAt: 0, samples: [], stop: false } as Watch
    ;(window as unknown as { timerWatch: Watch }).timerWatch = w
    addEventListener(input, () => { w.inputAt ||= performance.now() }, { capture: true, once: true })
    let last = 0, flowing = 0
    const tick = () => {
      const now = performance.now()
      flowing = last && now - last <= 250 ? flowing + (now - last) : 0
      last = now
      const bar = document.querySelector('.recording-label')
      const label = bar?.querySelector('.num')?.textContent
      if (label) {
        if (bar!.getAttribute('aria-busy') === 'false') w.liveAt ||= now
        w.samples.push([now, label, flowing])
      }
      if (!w.stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, input)
  return async () => {
    const w = await page.evaluate(() => { const w = (window as unknown as { timerWatch: { inputAt: number; liveAt: number; samples: Array<[number, string, number]>; stop: boolean } }).timerWatch; w.stop = true; return w })
    expect(w.inputAt).toBeGreaterThan(0)
    expect(w.liveAt).toBeGreaterThanOrEqual(w.inputAt)
    expect(w.samples.length).toBeGreaterThan(0)
    let before = 0
    for (const [t, label, flowing] of w.samples) {
      expect(label).toMatch(/^0:\d\d$/)
      const shown = Number(label.slice(2))
      expect(shown).toBeLessThanOrEqual(Math.floor((t - w.inputAt) / 1000))
      expect(shown).toBeGreaterThanOrEqual(before)
      if (t < w.liveAt) expect(shown).toBe(0)
      else if (flowing >= 1200) expect(shown).toBeGreaterThanOrEqual(Math.floor((t - w.liveAt) / 1000) - 1)
      before = shown
    }
    return before
  }
}

test.skipIf(!ready)('a rejected voice upload survives a reload and retries the original audio', async () => {
  const context = await browser.newContext({extraHTTPHeaders:{'tailscale-user-login':LOGIN},serviceWorkers:'block'})
  try {
    const p = await context.newPage(); await pair(p); await visit(p, `${origin}/#/c/${demo.website.id}`)
    await p.route('**/client/uploads/parts**', r => r.fulfill({status:400,body:'Bad multipart body'}))
    await p.getByRole('button',{name:'Record a voice message'}).click(); await p.locator('.recording-label').waitFor(); await timerAt(p, 1); await p.keyboard.press('Enter')
    // Refused: the note stays in the chat, failed, with the hub's reason, and is there again after a reload.
    const failed = p.locator('.message.unsent'); await failed.getByText('Message not sent.').waitFor(); await p.reload()
    const local = failed.getByRole('button',{name:'Save audio'}); await local.waitFor()
    const download = p.waitForEvent('download'); await local.click()
    expect(fs.statSync((await (await download).path())!).size).toBeGreaterThan(1024)
    await p.unroute('**/client/uploads/parts**'); await failed.getByRole('button',{name:'Retry',exact:true}).click()
    await voiceNotes(p).last().waitFor(SLOW); await failed.waitFor({state:'detached'}); await p.reload(); await voiceNotes(p).last().waitFor(); expect(await failed.count()).toBe(0)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('identical words stay typed or spoken on both paths; only local recordings play', async () => {
  const words = 'Meet beside the blue gate.'
  const rows: Array<{ id: string }> = []
  for (let i = 0; i < 6; i++) rows.push(await demo.website.send(words))
  const bytes = fs.readFileSync(path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg'))
  const saved = await hub.attachments.save({ id: rows[1]!.id, filename: 'clip.ogg', contentType: 'audio/ogg', data: bytes, uploadedBy: 'fixture' })
  const u = new URL(saved.url), clip = { id: saved.id, filename: 'clip.ogg', size: bytes.length, url: u.pathname + u.search, content_type: 'audio/ogg' }
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', deviceScaleFactor: 2 })
  try {
    const p = await context.newPage(); await pair(p)
    await p.route(`**/client/channels/${demo.website.id}/messages?*`, async route => {
      const response = await route.fetch(), body = await response.json()
      for (const [i,r] of rows.entries()) {
        const m = body.messages.find((x: {id:string}) => x.id === r.id)
        Object.assign(m, { flags: i % 3 === 0 ? 0 : 8192, origin: i >= 3 ? 'discord' : undefined, voice_note: i === 4 ? { attachment_id: clip.id } : i === 5 ? {} : undefined, attachments: i % 3 === 1 ? [clip] : [] })
      }
      await route.fulfill({response,json:body})
    })
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    for (const width of [1280,390,320]) {
      await p.setViewportSize({width,height:800})
      for (const [i,r] of rows.entries()) {
        const row = p.locator(`#m-${r.id}`); await row.getByText(words,{exact:true}).waitFor()
        expect(await row.getByText('Voice note',{exact:true}).count()).toBe(i % 3 === 0 ? 0 : 1)
        // Without the note a mirrored one carries, the words were written beside it by who sent it.
        expect(await row.locator('.voice-transcript').count()).toBe(i % 3 === 0 || i === 1 ? 0 : 1)
        const play = row.getByRole('button',{name:'Play voice note'})
        expect(await row.locator('audio').count()).toBe(i % 3 === 1 ? 1 : 0)
        if (width === 1280 && i % 3 === 1) { await play.click(); await playing(row) }
      }
    }
  } finally { await context.close() }
})

test.skipIf(!ready)('a mirrored voice message plays its own local bytes after reload; identical typed text stays plain', async () => {
  const words = 'The pocket guide is ready.'
  const ids = Array.from({length: 4}, (_, i) => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(8000 + i)))
  const [typed, spoken, silent, file] = ids as [string,string,string,string]
  const bytes = fs.readFileSync(path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg'))
  const msg = { channel_id: demo.website.id, author: { id: '4005551234', username: 'reader' }, content: words }
  // All inputs and bytes are local; there is no CDN URL to fetch.
  await hub.mirror.message(null, { ...msg, id: typed })
  await hub.mirror.message(null, { ...msg, id: spoken, flags: 8192, attachments: [{ id: file, filename: 'field.ogg', content_type: 'audio/ogg', size: bytes.length }] }, { files: new Map([[file, bytes]]) })
  await hub.mirror.message(null, { ...msg, id: silent, flags: 8192 })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  try {
    const p = await context.newPage(); await pair(p)
    // The app may still be choosing its landing page (Overview when a session waits) after pairing;
    // reload only once the channel is open, or the reload can bring that landing page back.
    const opened = () => p.locator('.chat-title', { hasText: 'website' }).waitFor()
    await visit(p, `${origin}/#/c/${msg.channel_id}`); await opened(); await p.reload(); await opened()
    for (const id of [typed, spoken, silent]) {
      const row = p.locator(`#m-${id}`); await row.getByText(words, { exact: true }).waitFor()
      expect(await row.locator('.voice-note-label').count()).toBe(id === typed ? 0 : 1)
      expect(await row.locator('audio').count()).toBe(id === spoken ? 1 : 0)
    }
    const row = p.locator(`#m-${spoken}`), url = new URL((await row.locator('audio').getAttribute('src'))!, origin)
    expect(url.origin).toBe(origin)
    expect(await (await context.request.get(url.href)).body()).toEqual(bytes)
    await row.getByRole('button', { name: 'Play voice note' }).click()
    await playing(row)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('desktop: click the mic, see the timer and level, Enter sends; Esc cancels', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  await pair(page)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const before = await voiceNotes(page).count()
  // What a screen reader is told: one status element, there before any recording, whose text changes.
  const said = page.locator('.footer [role=status].rec-live')
  await said.waitFor({ state: 'attached' })
  expect(await said.textContent()).toBe('')
  const told = await said.elementHandle()
  const timer = await watchTimer(page, 'pointerdown')
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await expect.poll(() => said.textContent()).toBe('Recording a voice message. Enter sends it, Escape discards it.')
  await timerAt(page, 1)
  await pageWait(page, 500)
  // The timer counts real seconds on the page's clock.
  expect(await timer()).toBeGreaterThanOrEqual(1)
  await page.screenshot({ path: path.join(shots, 'voice-desktop-recording.png') })
  await page.keyboard.press('Enter')
  await noteArrives(page, before)
  expect(await voiceNotes(page).count()).toBe(before + 1)
  await expect.poll(() => said.textContent()).toBe('Voice message sent.')
  await released(page)
  await page.getByRole('button', { name: 'Play voice note' }).last().click()
  await playing(voiceNotes(page).last())
  await page.locator('.message', { hasText: 'Got it: your voice message' }).last().waitFor(SLOW)

  // Cancel: nothing is sent.
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await timerAt(page, 0)
  await page.keyboard.press('Escape')
  await page.locator('.recording-label').waitFor({ state: 'detached' })
  expect(await said.textContent()).toBe('Recording discarded.')
  expect(await told!.evaluate((el) => el.isConnected)).toBe(true)
  await released(page)
  expect((await media(page)).asked).toBe(2)
  // Long enough on the page's clock for a send to show, had there been one.
  await pageWait(page, 1500)
  await expect(voiceNotes(page).count()).resolves.toBe(before + 1)
  await context.close()
}, 120_000)

test.skipIf(!ready)('desktop: + opens a menu to upload, schedule or record; keys open, move and close it', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  await pair(page)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const plus = page.getByRole('button', { name: 'Add to message' })
  const menu = page.getByRole('menu')
  await plus.focus()
  await page.keyboard.press('Enter')
  await expect(menu.getByRole('menuitem').allTextContents()).resolves.toEqual(['Upload a file', 'Schedule message', 'Record voice message'])
  // Above the button, its left edge on the button's.
  const [b, m] = [(await plus.boundingBox())!, (await menu.boundingBox())!]
  expect(m.y + m.height).toBeLessThanOrEqual(b.y)
  expect(Math.round(m.x)).toBe(Math.round(b.x))
  await page.waitForFunction(() => document.activeElement?.textContent === 'Upload a file', null, { polling: 'raf' })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => document.activeElement?.textContent === 'Schedule message', null, { polling: 'raf' })
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Add to message', null, { polling: 'raf' })

  await page.keyboard.press(' ')
  const chooser = page.waitForEvent('filechooser')
  await menu.getByRole('menuitem', { name: 'Upload a file' }).click()
  await chooser

  await page.locator('.composer textarea').fill('Later, please')
  await plus.click()
  await menu.getByRole('menuitem', { name: 'Schedule message' }).click()
  await page.getByRole('menuitem', { name: /In 1 hour/ }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'detached' })

  // Recording from the menu keeps the typed text and sends only the voice note.
  const before = await voiceNotes(page).count()
  await plus.click()
  await menu.getByRole('menuitem', { name: 'Record voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await timerAt(page, 1)
  await page.getByRole('button', { name: 'Send voice message' }).click()
  await noteArrives(page, before)
  expect(await voiceNotes(page).count()).toBe(before + 1)
  await released(page)
  await expect(page.locator('.composer textarea').inputValue()).resolves.toBe('Later, please')
  // The hub's row plays from the recording made here, and from the hub's copy once that will not play.
  const sent = voiceNotes(page).last().locator('audio')
  expect(await sent.getAttribute('src')).toMatch(/^blob:/)
  await sent.dispatchEvent('error')
  await expect.poll(() => sent.getAttribute('src')).toMatch(/^\/attachments\//)
  await context.close()
}, 120_000)

// A paired desktop page on the session thread, watching what it opens and what it uploads.
async function desktop(localTrack = false) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia, localTrack)
  const page = await context.newPage()
  await pair(page)
  page.setDefaultTimeout(8000)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  const uploads: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && ['/client/uploads', '/client/uploads/parts'].includes(new URL(r.url()).pathname)) uploads.push(r.url()) })
  // A native confirm() would be dismissed unseen: the app asks in its own sheet.
  page.on('dialog', (d) => { uploads.push(`dialog: ${d.message()}`); void d.dismiss() })
  const mic = page.getByRole('button', { name: 'Record a voice message' }), bar = page.locator('.recording-label')
  // No note is on its way, waiting or refused.
  const quiet = async () => {
    expect(uploads).toEqual([])
    expect(await page.getByText(/voice note|Nothing was recorded/).count()).toBe(0)
  }
  return { context, page, uploads, mic, bar, quiet }
}

test.skipIf(!ready)('discard after a failed recording save removes the interrupted take as well', async () => {
  const { context, page, mic, uploads } = await desktop()
  try {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
        if (this.name === 'drafts') throw new DOMException('full', 'QuotaExceededError')
        return put.apply(this, args)
      }
    })
    await mic.click()
    await page.waitForFunction(() => window.mediaWatch.heard() > 4096, undefined, SLOW)
    await page.keyboard.press('Enter')
    const kept = page.getByRole('group', { name: 'Voice recording' })
    await kept.getByRole('link', { name: 'Save audio' }).waitFor()
    expect(uploads).toEqual([])
    await kept.getByRole('button', { name: 'Discard', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Discard' }).click()
    await kept.waitFor({ state: 'detached' })
    expect(await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const db = indexedDB.open('vocorum-voice-drafts')
      db.onerror = () => reject(db.error)
      db.onsuccess = () => {
        const count = db.result.transaction('audio').objectStore('audio').count()
        count.onsuccess = () => { db.result.close(); resolve(count.result) }
      }
    }))).toBe(0)
    await page.reload()
    await mic.waitFor()
    expect(await kept.count()).toBe(0)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('closing a recording tab recovers playable audio in its own chat, never as a send', async () => {
  const { context, page, mic, uploads } = await desktop()
  try {
    const url = page.url()
    await mic.click()
    await page.waitForFunction(() => window.mediaWatch.heard() >= 8192, undefined, SLOW)
    const other = await context.newPage()
    await visit(other, url)
    await other.locator('.message').first().waitFor()
    const draft = other.getByRole('group', { name: 'Voice recording' })
    expect(await draft.count()).toBe(0)
    await page.close()
    await other.reload()
    const link = draft.getByRole('link', { name: 'Save audio' })
    await link.waitFor({ timeout: 5000 })
    const saved = other.waitForEvent('download')
    await link.click()
    const bytes = fs.readFileSync((await (await saved).path())!)
    expect(await other.evaluate(async (data) => {
      const ac = new AudioContext()
      try { return (await ac.decodeAudioData(Uint8Array.from(data).buffer)).duration }
      finally { await ac.close() }
    }, [...bytes])).toBeGreaterThan(0.2)
    await other.reload()
    await link.waitFor()
    expect(uploads).toEqual([])
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    await other.getByRole('menuitem', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })
    await other.reload()
    await other.locator('.message').first().waitFor()
    expect(await draft.count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('leaving the channel keeps the recording there and lets go of the microphone even if still opening', async () => {
  const { context, page, mic, bar, quiet } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    const leave = async () => { await page.locator('.sidebar .channel', { hasText: 'website' }).first().click(); await page.locator('.chat-title', { hasText: 'website' }).waitFor() }
    const back = async () => {
      const row = await listedThread(page, 'Fix footer on short turns', { channel: 'kimaki' })
      await row.click()
      await page.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
    }
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, SLOW)
    expect(await media(page)).toMatchObject({ asked: 1, tracks: ['live'], recorders: ['recording'] })
    await leave()
    await released(page)
    const draft = page.getByRole('group', { name: 'Voice recording' })
    expect(await draft.count()).toBe(0)
    await back()
    await draft.getByRole('link', { name: 'Save audio' }).waitFor()
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })

    // The microphone opens after the chat has gone: closed at once, and never recorded from.
    await page.evaluate(() => window.mediaWatch.hold())
    await mic.click()
    await expect.poll(async () => (await media(page)).tracks).toEqual(['ended', 'live'])
    await leave()
    await page.evaluate(() => window.mediaWatch.open())
    await released(page)
    expect(await media(page)).toMatchObject({ asked: 2, recorders: ['inactive'] })

    // Nothing was sent or kept, and the thread's mic is ready again.
    await back()
    expect(await bar.count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    await quiet()
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('Enter, Fork and Send before the mic opens end the take with nothing in it, without an error, and never post an empty take', async () => {
  const { context, page, mic, bar, uploads } = await desktop()
  try {
    for (const key of ['Enter', 'Control+Shift+Enter', 'Send']) {
      await page.evaluate(() => window.mediaWatch.hold())
      await mic.click()
      await page.locator('.recording-label[aria-busy="true"]').waitFor()
      if (key === 'Send') await page.getByRole('button', { name: 'Send voice message' }).click()
      else await page.keyboard.press(key)
      // As a hold let go before the first sound (item 109b): the bar goes, and nothing is blamed.
      await bar.waitFor({ state: 'detached' })
      expect(await page.locator('.snackbar').count()).toBe(0)
      expect(await page.locator('.rec-live').textContent()).toBe('Nothing recorded.')
      await page.evaluate(() => window.mediaWatch.open())
      await released(page)
      await mic.waitFor()
      expect(uploads).toEqual([])
      await page.reload()
      await mic.waitFor()
    }
  } finally { await context.close() }
}, 45_000)

for (const action of ['Enter', 'Control+Shift+Enter', 'Send', 'Escape', 'Discard', 'Grant during press']) {
  test.skipIf(!ready)(`pending voice action cannot send through a grant: ${action}`, async () => {
    const { context, page, mic, bar, uploads } = await desktop(true)
    try {
      const posts: string[] = []
      await page.route(/\/client\/(uploads|uploads\/parts\?.*|channels\/\d+\/messages(\/when-uploaded)?)$/, r => {
        if (r.request().method() !== 'POST') return r.fallback()
        posts.push(new URL(r.request().url()).pathname)
        return r.fulfill({ status: 409 })
      })
      await page.evaluate(() => window.mediaWatch.hold())
      await mic.click()
      await page.locator('.recording-label[aria-busy=true]').waitFor()
      await expect.poll(async () => (await media(page)).tracks).toEqual(['live'])
      const send = page.getByRole('button', { name: 'Send voice message' })
      if (action === 'Grant during press') {
        await send.hover(); await page.mouse.down()
        await page.evaluate(() => window.mediaWatch.open())
        // Even a recording with enough real encoder output to send cannot
        // inherit the press from the empty take.
        await page.waitForFunction(() => window.mediaWatch.heard() > 2048)
        await page.mouse.up(); await frames(page, 3)
        expect((await media(page)).recorders).toEqual(['recording'])
        await page.keyboard.press('Escape')
      } else {
        if (action === 'Send') await send.click()
        else if (action === 'Discard') await page.getByRole('button', { name: 'Discard voice message' }).click()
        else await page.keyboard.press(action)
        await frames(page, 2)
        expect.soft(await bar.count()).toBe(0)
        await page.evaluate(() => window.mediaWatch.open())
        await frames(page, 3)
        expect(await media(page)).toMatchObject({ asked: 1, tracks: ['ended'], recorders: [] })
      }
      await released(page)
      expect(await bar.count()).toBe(0)
      expect(uploads).toEqual([])
      expect(posts).toEqual([])
    } finally { await context.close() }
  })
}

test.skipIf(!ready)('a double click or a held Enter starts one recording; Esc lets go of everything', async () => {
  const { context, page, mic, bar, quiet } = await desktop(true)
  try {
    const box = (await mic.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
    const cancel = async () => { await page.keyboard.press('Escape'); await bar.waitFor({ state: 'detached' }); await released(page) }
    const live = page.locator('.recording-label[aria-busy="false"]')
    // Both clicks land while the microphone is opening.
    await page.evaluate(() => window.mediaWatch.hold())
    await page.mouse.dblclick(x, y)
    await page.evaluate(() => window.mediaWatch.open())
    await live.waitFor()
    expect(await media(page)).toMatchObject({ asked: 1, tracks: ['live'], recorders: ['recording'] })
    await cancel()

    // The microphone opens between the clicks: the second lands on Send and does not send.
    await page.mouse.click(x, y)
    await live.waitFor()
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    await frames(page, 2)
    expect(await bar.count()).toBe(1)
    expect((await media(page)).asked).toBe(2)
    await cancel()

    // Enter held on the mic: its repeats neither open a second microphone nor send the note.
    await mic.focus()
    await page.evaluate(() => window.mediaWatch.hold())
    await page.keyboard.down('Enter')
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
    await page.evaluate(() => window.mediaWatch.open())
    await live.waitFor()
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await frames(page, 2)
    expect(await bar.count()).toBe(1)
    expect(await media(page)).toMatchObject({ asked: 3, recorders: ['inactive', 'inactive', 'recording'] })
    await cancel()
    await quiet()
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('the microphone going away mid-recording sends nothing: the note waits as an unsent draft', async () => {
  const { context, page, uploads, mic, bar } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    const draft = page.getByRole('group', { name: 'Voice recording' })
    // How many recordings the device is keeping.
    const kept = () => page.evaluate(() => new Promise<number>((done, fail) => {
      const open = indexedDB.open('vocorum-voice-drafts')
      open.onerror = () => fail(open.error)
      open.onsuccess = () => { const count = open.result.transaction('drafts').objectStore('drafts').count(); count.onsuccess = () => done(count.result) }
    }))
    const lose = async () => {
      await mic.click()
      await bar.waitFor()
      await timerAt(page, 1)
      // A note needs something in it to be kept: on a starved machine the encoder can be a second behind the clock.
      await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, { timeout: 30_000 })
      await page.evaluate(() => window.mediaWatch.unplug())
      // The shared error (ErrorNote): what failed, and why, as the microphone is his to see to.
      await draft.locator('.error-note-text', { hasText: 'Voice note not sent: The microphone stopped' }).waitFor()
      expect(await bar.count()).toBe(0)
      await released(page)
    }
    await lose()
    expect(uploads).toEqual([])
    expect(await voiceNotes(page).count()).toBe(before)
    // The recording bar is gone for good: the bin has nothing left to pretend to discard.
    expect(await page.getByRole('button', { name: 'Discard voice message' }).count()).toBe(0)
    // Kept on the device: still there after a reload, with the audio to save. Retry sends it.
    await page.reload()
    const saved = page.waitForEvent('download')
    await draft.getByRole('link', { name: 'Save audio' }).click()
    expect(fs.statSync((await (await saved).path())!).size).toBeGreaterThan(1024)
    expect(uploads).toEqual([])
    await draft.getByRole('button', { name: 'Retry', exact: true }).click()
    await noteArrives(page, before)
    await draft.waitFor({ state: 'detached' })
    expect(await kept()).toBe(0)

    // Lost again, and discarded: the app asks first, in its own sheet.
    await lose()
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    expect(await draft.count()).toBe(1)
    await expect.poll(kept).toBe(1)
    await page.getByRole('menuitem', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })
    expect(await kept()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    expect(uploads.length).toBe(1)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('a locked recording leaves Esc to an open menu and Enter to the search field', async () => {
  const { context, page, mic, bar, uploads } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    // Esc closes the menu, and only the menu.
    await page.locator('.message').first().click({ button: 'right' })
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached' })
    expect(await bar.count()).toBe(1)
    // Enter in the search field searches, and only searches.
    await page.keyboard.press('Control+f')
    const search = page.getByRole('textbox', { name: 'Search messages' })
    await search.fill('migration')
    await search.press('Enter')
    await page.getByRole('status').filter({ hasText: /\d+ results?/ }).waitFor()
    await page.locator('.result', { hasText: 'Which strategy should I use for the migration?' }).first().waitFor()
    expect(await bar.count()).toBe(1)
    expect(uploads).toEqual([])
    // Esc there closes the search; the recording is still running.
    await search.press('Escape')
    await search.waitFor({ state: 'detached' })
    expect(await bar.count()).toBe(1)
    expect(await media(page)).toMatchObject({ tracks: ['live'], recorders: ['recording'] })
    // With nothing open and no field in use, Enter sends as before.
    await page.keyboard.press('Enter')
    await noteArrives(page, before)
    await released(page)
    // Enter on the bin is the bin's: it discards, it does not send.
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    await page.getByRole('button', { name: 'Discard voice message' }).focus()
    await page.keyboard.press('Enter')
    await bar.waitFor({ state: 'detached' })
    await released(page)
    expect(uploads.length).toBe(1)
    expect(await page.getByText('Sending voice note…').count()).toBe(0)
  } finally { await context.close() }
}, 120_000)

// Phones record as Discord does on iPhone: hold the mic, release to send, slide up
// onto the lock to keep recording hands-free, the bin to drop it.
const phone = (asApp = false) => touchRecorder('phone', asApp)

async function touchRecorder(device: 'phone' | 'tablet', asApp: boolean, host = browser) {
  const tablet = device === 'tablet'
  const viewport = tablet ? { width: 1024, height: 768 } : { width: 393, height: 852 }
  const context = await host.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport, deviceScaleFactor: tablet ? 2 : 3, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  const cdp = await pair(page)
  if (asApp) await (await import('./fold-kit.ts')).iosApp(context, origin, device)
  page.setDefaultTimeout(8000)
  // A fresh load on the thread: on phones the session list covers it otherwise.
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.reload()
  await page.locator('.message').last().waitFor()
  // Until the mic has stopped moving (the composer settles after the load).
  await page.waitForFunction(() => {
    const w = window as unknown as { micAt?: string[] }, r = document.querySelector('[aria-label="Record a voice message"]')?.getBoundingClientRect()
    const at = r ? `${r.x},${r.y},${r.width}` : ''
    w.micAt = [...(w.micAt ?? []), at].slice(-10)
    return at !== '' && w.micAt.length === 10 && w.micAt.every((x) => x === at)
  }, null, { polling: 'raf', ...SLOW })
  const box = (await page.getByRole('button', { name: 'Record a voice message' }).boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p = at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [p] })
  // Slide in small steps, as a finger does.
  const slide = async (to: { x: number; y: number }) => {
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', { x: at.x + ((to.x - at.x) * i) / 8, y: at.y + ((to.y - at.y) * i) / 8 })
      await frames(page, 1)
    }
    // The finger comes to rest before it lifts. Lifted while still moving, the browser starts a
    // fling, and a tap during a fling only stops it (no click), however soon the next tap comes.
    for (let i = 0; i < 6; i++) { await touch('touchMove', to); await frames(page, 1) }
  }
  return { context, page, at, touch, slide }
}

for (const theme of ['vocorum', 'dark']) for (const device of ['phone', 'tablet'] as const) {
  test.skipIf(!ready)(`drawer Voice interrupted by navigation keeps its caption and recording in the original chat ${theme} ${device}`, async () => {
    const { context, page } = await touchRecorder(device, true)
    try {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
      const writes: string[] = []
      page.on('request', r => { if (r.method() === 'POST' && /\/(uploads|parts\?.*|messages|when-uploaded)$/.test(r.url())) writes.push(r.url()) })
      const box = page.locator('.composer textarea').first()
      const saved = page.getByRole('group', { name: 'Voice recording' }).getByRole('link', { name: 'Save audio' })
      const shot = async (step: string) => {
        const dir = process.env['HUB_SCREENSHOTS']
        if (dir) await page.screenshot({ path: `${dir}/voice-${step}-${theme}-${device}.png` })
      }
      await box.fill('Keep this caption')
      await page.locator('.composer .attach').tap()
      await page.locator('.attach-bar').getByText('Voice', { exact: true }).tap()
      await page.locator('.recording-label').waitFor()
      await timerAt(page, 1)
      await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, SLOW)
      await shot('recording')
      await page.evaluate(id => { location.hash = `#/c/${id}` }, demo.website.id)
      await page.locator('.chat-title', { hasText: 'website' }).waitFor()
      await released(page)
      expect(await saved.count()).toBe(0)
      expect(await box.inputValue()).toBe('')
      await box.fill('Other chat')
      await page.evaluate(id => { location.hash = `#/c/${id}` }, demo.thread.id)
      await saved.waitFor()
      await shot('returned')
      const bytes = () => sharedFile(page, () => saved.click())
      const original = await bytes()
      expect(original.length).toBeGreaterThan(0)
      expect(await box.inputValue()).toBe('Keep this caption')
      await page.reload()
      await saved.waitFor()
      expect(await bytes()).toEqual(original)
      expect(await box.inputValue()).toBe('Keep this caption')
      expect(await page.locator('.attach-sheet, .sheet-layer, .recording-label').count()).toBe(0)
      expect(writes).toEqual([])
    } finally { await context.close() }
  }, 45_000)
}

test.skipIf(!ready)('tablet app: the draft scroller does not clip the voice hint or either lock position', async () => {
  const { context, page, at, touch, slide } = await touchRecorder('tablet', true)
  try {
    await (await import('./fold-kit.ts')).overlayOn(page)
    // A bounding box alone still exists outside the ancestor's scrollport.
    const visibleFraction = (selector: string) => page.locator(selector).evaluate((node) => new Promise<number>((resolve) => {
      const seen = new IntersectionObserver(([entry]) => { seen.disconnect(); resolve(entry!.intersectionRatio) })
      seen.observe(node)
    }))
    await touch('touchStart')
    await page.getByText('Release to Send', { exact: true }).waitFor()
    expect(await Promise.all(['.rec-tip', '.rec-pill'].map(visibleFraction))).toEqual([1, 1])
    await slide({ x: at.x, y: at.y - 100 })
    await page.locator('.rec-lock.on').waitFor()
    await expect.poll(() => visibleFraction('.rec-shut')).toBeCloseTo(1, 3)
    await touch('touchEnd')
    // A second touch must reach Send throughout its return trip, not
    // the chat or a status control underneath the moving button.
    expect(await page.locator('.composer .mic.send').evaluate(async send => {
      do {
        await new Promise(requestAnimationFrame)
        const r = send.getBoundingClientRect()
        if (!send.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false
      } while (send.getAnimations().some(a => a.playState === 'running'))
      return true
    })).toBe(true)
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await released(page)
    const input = page.locator('.composer textarea')
    await input.fill('A long draft\n'.repeat(70))
    await expect.poll(() => page.locator('.composer').evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')).toBe(true)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: the first frame acknowledges touch and a slow microphone cannot hide the locked bar', async () => {
  // After ten rapid opens, later contexts sometimes waited indefinitely for Chromium's
  // fake microphone. Give the stress case its own browser and device lifetime.
  const host = await voiceBrowser()
  try {
    const { page, at, touch, slide } = await touchRecorder('phone', true, host)
    await (await import('./fold-kit.ts')).overlayOn(page)
    const label = page.locator('.recording-label')
    const samples = []
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => {
        window.mediaWatch.hold()
        const result = { frames: 0, ms: 0 }
        Object.assign(window, { onset: result })
        addEventListener('pointerdown', () => {
          const start = performance.now()
          const tick = () => {
            result.frames++
            if (document.querySelector('.recording-label')?.getBoundingClientRect().height) result.ms = performance.now() - start
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }, { once: true, capture: true })
      })
      await touch('touchStart')
      await label.waitFor()
      await frames(page, 2)
      samples.push(await page.evaluate(() => (window as unknown as { onset: { frames: number; ms: number } }).onset))
      // The first paint confirms the touch. Microphone acquisition is
      // asynchronous: release only after this take has reached its gate.
      await page.waitForFunction(n => window.mediaWatch.read().asked >= n, i + 1)
      if (i === 9) break
      await touch('touchEnd')
      await page.evaluate(() => window.mediaWatch.open())
      await label.waitFor({ state: 'detached' })
      await released(page)
      await frames(page, 2)
    }
    console.log('Voice onset ms', samples.map((s) => Math.round(s.ms)).join(','))
    expect(samples.map((s) => s.frames)).toEqual(Array(10).fill(1))
    expect((await media(page)).asked).toBe(10)
    await slide({ x: at.x, y: at.y - 100 })
    await page.getByText('Release to Lock', { exact: true }).waitFor()
    await touch('touchEnd')
    await frames(page, 3)
    expect(await label.isVisible()).toBe(true)
    expect(await page.locator('.rec-lock').count()).toBe(0)
    await page.evaluate(() => window.mediaWatch.open())
    await page.waitForFunction(() => window.mediaWatch.heard() > 4096, undefined, SLOW)
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await released(page)
  } finally { await host.close() }
}, 60_000)

test.skipIf(!ready)('phone: hold the mic to record, release to send', async () => {
  const { context, page, touch } = await phone()
  try {
    const before = await voiceNotes(page).count()
    const timer = await watchTimer(page, 'pointerdown')
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await page.getByText('Release to Send', { exact: true }).waitFor()
    // Discord's bar: the bin where the + was, the timer, the waveform and a 36pt green Send square under the finger.
    expect(await page.getByRole('button', { name: 'Add to message' }).count()).toBe(0)
    await page.getByRole('button', { name: 'Discard voice message' }).waitFor()
    const send = page.getByRole('button', { name: 'Send voice message' })
    const [box, bg, accent] = [(await send.boundingBox())!, await send.evaluate((e) => getComputedStyle(e).backgroundColor), await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())]
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([36, 36])
    expect(box.x + box.width).toBeLessThanOrEqual(393)
    expect(bg).not.toBe('rgba(0, 0, 0, 0)')
    expect(accent).not.toBe('')
    // The bar sits inside the floating message box, 16pt in from each side.
    const inside = await page.evaluate(() => {
      const pill = document.querySelector('.composer-box')!.getBoundingClientRect()
      return ['.rec-trash', '.recording-label', '.composer .send'].map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return r.left >= pill.left && r.right <= pill.right && r.top >= pill.top && r.bottom <= pill.bottom })
        .concat([pill.left === 16, innerWidth - pill.right === 16, pill.height === 58])
    })
    expect(inside).toEqual([true, true, true, true, true, true])
    // Send takes the theme's accent with a white glyph, whichever the accent, cyan or pink.
    for (const tone of ['cyan', 'pink']) {
      const look = () => page.evaluate((tone) => {
        if (tone === 'pink') document.documentElement.dataset['accent'] = 'pink'
        else delete document.documentElement.dataset['accent']
        const probe = document.createElement('i')
        probe.style.cssText = 'background: var(--accent); color: #fff'
        document.body.append(probe)
        // As painted, however the style writes the colour (rgb(), or color() from a color-mix()).
        const ink = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        const painted = (c: string) => { ink.clearRect(0, 0, 1, 1); ink.fillStyle = c; ink.fillRect(0, 0, 1, 1); return `rgb(${[...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).join(', ')})` }
        const want = [getComputedStyle(probe).backgroundColor, getComputedStyle(probe).color].map(painted)
        probe.remove()
        const send = getComputedStyle(document.querySelector('.composer .send')!)
        const got = [send.backgroundColor, send.color].map(painted)
        const lum = (c: string) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
        const [a, b] = got.map(lum).sort((x, y) => y - x)
        return { want, got, contrast: (a! + 0.05) / (b! + 0.05) }
      }, tone)
      // Polled: the fill eases between tones.
      await expect.poll(async () => { const l = await look(); return l.got.join() === l.want.join() }, SLOW).toBe(true)
    }
    await page.evaluate(() => { delete document.documentElement.dataset['accent'] })
    await page.locator('.rec-lock').waitFor()
    const [lock, sendNow] = [(await page.locator('.rec-lock').boundingBox())!, (await send.boundingBox())!]
    expect(lock.x + lock.width).toBe(sendNow.x + sendNow.width)
    // The timer counts real seconds of capture, including any recorded during the checks above.
    await timerAt(page, 1)
    await pageWait(page, 500)
    expect(await timer()).toBeGreaterThanOrEqual(1)
    expect(await page.locator('.rec-wave i').count()).toBeGreaterThan(5)
    await page.screenshot({ path: path.join(shots, 'voice-phone-recording.png') })
    await touch('touchEnd')
    await noteArrives(page, before)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: slide up onto the lock, recording carries on after release, Send sends', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    const timer = await watchTimer(page, 'pointerdown')
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await slide({ x: at.x, y: at.y - 100 })
    await page.getByText('Release to Lock', { exact: true }).waitFor()
    await page.locator('.rec-lock.on').waitFor()
    // The shut lock: the accent square with its ink, centred over Send.
    // (Shut: the accent square that pops in over the pill, the pill fading under it.)
    const [on, send] = await Promise.all(['.rec-lock.on .rec-shut', '.composer .send'].map((s) => page.locator(s).evaluate((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return { mid: r.left + r.width / 2, bg: c.backgroundColor, ink: c.color } })))
    expect(Math.abs(on!.mid - send!.mid)).toBeLessThan(0.5)
    expect(on!.bg).toBe(await page.evaluate(() => { const i = document.createElement('i'); i.style.background = 'var(--accent)'; document.body.append(i); const c = getComputedStyle(i).backgroundColor; i.remove(); return c }))
    await page.screenshot({ path: path.join(shots, 'voice-phone-lock.png') })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    // Locked: the hint and the lock go, the timer keeps counting, nothing is sent yet.
    await page.locator('.rec-lock').waitFor({ state: 'detached' })
    expect(await page.locator('.rec-tip').count()).toBe(0)
    const atRelease = Number((await page.locator('.recording-label .num').textContent())!.slice(2))
    await timerAt(page, atRelease + 1)
    expect(await timer()).toBeGreaterThan(atRelease)
    expect(await voiceNotes(page).count()).toBe(before)
    await page.screenshot({ path: path.join(shots, 'voice-phone-locked.png') })
    await page.getByRole('button', { name: 'Send voice message' }).tap()
    await noteArrives(page, before)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: while held, what the finger moves follows it, as on Discord, and springs back when let go', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await pageWait(page, 350)
    const read = () => page.evaluate(() => {
      const s = (q: string) => document.querySelector<HTMLElement>(q)
      const num = (v: string | undefined) => (v ?? '').split(' ').map((x) => Math.round(parseFloat(x) || 0))
      return { send: num(s('.composer .send')?.style.translate), lock: num(s('.rec-lock')?.style.translate), up: Number(getComputedStyle(s('.rec-up')!).opacity), bin: Number(s('.rec-trash')?.style.scale || 1), label: Number(getComputedStyle(s('.recording-label')!).opacity), lockShown: Number(getComputedStyle(s('.rec-lock')!).opacity) }
    })
    // Up, short of the lock: Send stays put, the lock rises to meet the finger, its chevron fades.
    await slide({ x: at.x, y: at.y - 36 })
    let now = await read()
    expect(now.send.every(v => v === 0)).toBe(true)
    expect(now.lock[1]).toBeLessThan(-6)
    expect(now.up).toBeLessThan(0.7)
    expect(await page.locator('.rec-lock.on').count()).toBe(0)
    await page.screenshot({ path: path.join(shots, 'voice-phone-follow-up.png') })
    // Back down and left, halfway to the bin, as Discord's (X007): Send stays in its place, the
    // timer and waveform stay, the bin grows and the lock gives way.
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const half = { x: (at.x + bin.x + bin.width / 2) / 2, y: at.y }
    await slide(half)
    now = await read()
    expect(now.send.every((v) => v === 0)).toBe(true)
    expect(now.bin).toBeGreaterThan(1.1)
    expect(now.label).toBe(1)
    expect(now.lockShown).toBeLessThan(0.5)
    await page.screenshot({ path: path.join(shots, 'voice-phone-follow-left.png') })
    // Let go there: sent, and everything back where it rests.
    await touch('touchEnd', half)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    expect(await page.evaluate(() => document.querySelector<HTMLElement>('.composer .mic')!.style.translate)).toBe('')
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: the bin drops a recording, locked or held; a quick tap only says how', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    // Locked, then the bin.
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await slide({ x: at.x, y: at.y - 100 })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    await page.locator('.rec-lock').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    // Held, slid onto the bin, released.
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    // Past the 300 ms the app takes for a tap, on its own clock.
    await pageWait(page, 350)
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const over = { x: bin.x + bin.width / 2, y: bin.y + bin.height / 2 }
    await slide(over)
    await page.getByText('Release to Cancel', { exact: true }).waitFor()
    await touch('touchEnd', over)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    // A tap records nothing and shows the hint. The app tells a tap from a hold by the time
    // between its own pointer events, so they are stamped in the page and the release follows
    // the touch at once.
    await page.evaluate(() => {
      const w = window as unknown as { tapAt?: number[] }
      w.tapAt = []
      for (const type of ['pointerdown', 'pointerup']) addEventListener(type, () => w.tapAt!.push(performance.now()), { capture: true, once: true })
    })
    await tips(page)
    await Promise.all([touch('touchStart'), touch('touchEnd')])
    await page.getByText('Hold to record, release to send', { exact: true }).waitFor()
    const [down, up] = await page.evaluate(() => (window as unknown as { tapAt: number[] }).tapAt)
    expect(up! - down!).toBeLessThan(300)
    // Long enough on the page's clock for a recording or a send to show, had there been one.
    await pageWait(page, 1500)
    expect(await page.locator('.recording-label').count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    // The tap's microphone, opened after the finger had gone, was closed too.
    await released(page)
  } finally { await context.close() }
}, 120_000)

// A tap is told from a hold, and a note's length counted, on the page's own clock. Read from the wall
// clock, a clock set forward under the finger (a network time correction; a machine here steps 2 s
// every 32 s) made a hold of a tap, and a minute of a second.
test.skipIf(!ready)('phone: a clock set forward under the finger makes no hold of a tap and no longer note', async () => {
  const { context, page, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    // The wall clock, which the test sets forward; the page's own time runs on as it did.
    await page.evaluate(() => {
      const real = Date.now.bind(Date)
      let ahead = 0
      Date.now = () => real() + ahead
      ;(window as unknown as { setForward: (ms: number) => void }).setForward = (ms) => { ahead += ms }
    })
    const setForward = (ms: number) => page.evaluate((ms) => (window as unknown as { setForward: (ms: number) => void }).setForward(ms), ms)
    // A tap, the clock set forward 2 s as the finger lifts (before the app hears the lift): the hint,
    // and nothing recorded.
    await page.evaluate(() => addEventListener('pointerup', () => (window as unknown as { setForward: (ms: number) => void }).setForward(2000), { capture: true, once: true }))
    await tips(page)
    await Promise.all([touch('touchStart'), touch('touchEnd')])
    await page.getByText('Hold to record, release to send', { exact: true }).waitFor({ timeout: 8000 })
    await pageWait(page, 1500)
    expect(await page.locator('.recording-label').count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    await released(page)
    // A take, the clock set forward a minute a moment in: its counter goes on from where it was.
    await touch('touchStart')
    await page.locator('.recording-label[aria-busy="false"]').waitFor(SLOW)
    await setForward(60_000)
    await pageWait(page, 700)
    expect(await page.locator('.recording-label .num').textContent()).toMatch(/^0:0\d$/)
    // Dropped in the bin: nothing of it is sent.
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const over = { x: bin.x + bin.width / 2, y: bin.y + bin.height / 2 }
    await slide(over)
    await page.getByText('Release to Cancel', { exact: true }).waitFor()
    await touch('touchEnd', over)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    expect(await voiceNotes(page).count()).toBe(before)
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: typed text shows the Send square in place of the mic', async () => {
  const { context, page } = await phone()
  try {
    const mic = page.getByRole('button', { name: 'Record a voice message' })
    await mic.waitFor()
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0)
    await page.locator('.composer textarea').fill('On my way')
    const send = page.getByRole('button', { name: 'Send', exact: true })
    await send.waitFor()
    expect(await mic.count()).toBe(0)
    const box = (await send.boundingBox())!
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([36, 36])
    await page.locator('.composer textarea').fill('')
    await mic.waitFor()
  } finally { await context.close() }
})

// --- A voice note is never lost (docs/never-lost.md): the app's part.

// Each step here waits for what it needs to have happened, with room for a machine running every
// other browser test beside it; none waits a set time for the app.
const LONG = { timeout: 90_000 }

// VOICE_OLDER=1 with VOICE_TEST_WEB: that build is from before this (a note the hub did not answer
// waited in the message box as unsent, for Retry), for its stills beside this tree's.
const older = process.env['VOICE_OLDER'] === '1'

/** A message on its way to #website, and one the hub is told of before its files are up. */
const toHub = () => new RegExp(`/client/channels/${demo.website.id}/messages(/when-uploaded)?$`)
// A paired page on #website, the sends of voice notes it makes (as posted), what it told the hub of before the note
// was up (`told`: the hub sends that one by itself too) and its uploads.
// `hears`: whether the hub's live events reach the page (false: as when the hub is away).
async function noteSender(viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport })
  const line = { hears: true }
  await context.routeWebSocket('**/client/events', (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((m) => server.send(m))
    server.onMessage((m) => { if (line.hears) ws.send(m) })
  })
  await context.addInitScript(watchMedia)
  const p = await context.newPage()
  await pair(p)
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  type Sent = { nonce?: string; enforce_nonce?: boolean; attachmentIds?: string[] }
  const sends: Sent[] = [], told: Sent[] = [], uploads: string[] = []
  p.on('request', (r) => {
    const at = new URL(r.url()).pathname
    if (r.method() === 'POST' && at === `/client/channels/${demo.website.id}/messages`) sends.push(r.postDataJSON())
    if (r.method() === 'POST' && at === `/client/channels/${demo.website.id}/messages/when-uploaded`) told.push(r.postDataJSON())
    if (r.method() === 'POST' && at === '/client/uploads/parts') uploads.push(at)
  })
  // A note is sent only with something in it: on a starved machine the encoder can be behind the
  // clock, so the recording ends when it has heard enough, not after a time.
  const record = async () => {
    const before = await p.evaluate(() => window.mediaWatch.heard())
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await p.locator('.recording-label').waitFor(LONG)
    await p.waitForFunction((n) => window.mediaWatch.heard() >= n + 4096, before, LONG)
    await p.keyboard.press('Enter')
  }
  // The hub's messages in #website sent under this nonce, and how many recordings the device keeps.
  const posted = (nonce: string) => p.evaluate(async ([id, n]) => ((await (await fetch(`/client/channels/${id}/messages?limit=50`)).json()) as { messages: Array<{ nonce?: string }> }).messages.filter((m) => m.nonce === n).length, [demo.website.id, nonce] as const)
  const kept = () => p.evaluate(() => new Promise<number>((done, fail) => {
    const open = indexedDB.open('vocorum-voice-drafts')
    open.onerror = () => fail(open.error)
    open.onsuccess = () => { const count = open.result.transaction('drafts').objectStore('drafts').count(); count.onsuccess = () => done(count.result) }
  }))
  return { context, p, line, sends, told, uploads, record, posted, kept, box: p.getByRole('group', { name: 'Voice recording' }), waiting: p.locator('.message.waiting'), failed: p.locator('.message.unsent') }
}

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready || older)(`only the waiting recording resumes beside damaged notes (${theme})`, async () => {
  const { context, p, sends, record, posted, kept, waiting } = await noteSender()
  try {
    let offline = true
    await p.route(toHub(), route =>
      offline && route.request().method() === 'POST' ? route.abort('connectionreset') : route.fallback())
    await record()
    await waiting.locator('.send-waiting').waitFor(LONG)
    const original = sends[0]!.nonce!
    const count = await p.evaluate(theme => new Promise<number>((resolve, reject) => {
      localStorage.setItem('theme', theme)
      const db = indexedDB.open('vocorum-voice-drafts')
      db.onsuccess = () => {
        const tx = db.result.transaction('drafts', 'readwrite')
        const table = tx.objectStore('drafts'), rows = table.getAll()
        const damaged = [{ wanted: 'false' }, { delivery: 'wrong' }, { failed: 'refused' }, { nonce: 'broken' }]
        rows.onsuccess = () => {
          const d = rows.result[0]
          for (const [i, change] of damaged.entries()) {
            const nonce = change.nonce ?? String(i + 1)
            table.put({ ...d, ...change, nonce, key: d.key.slice(0, -d.nonce.length) + nonce })
          }
        }
        tx.oncomplete = () => resolve(damaged.length)
        tx.onabort = () => reject(tx.error)
      }
    }), theme)
    const resume = p.url()
    await p.goto('about:blank')
    offline = false
    await p.goto(resume)
    await expect.poll(() => posted(original), { timeout: 5000 }).toBe(1)
    await expect.poll(kept).toBe(count)
    expect([...new Set(sends.map(s => s.nonce))]).toEqual([original])
  } finally { await context.close() }
})

test.skipIf(!ready || older)('a live viewer change interrupts recording without dispatch or cross-viewer restore', async () => {
  const {context,p,sends,kept} = await noteSender()
  try {
    const {rewriteState} = await import('./helpers.ts')
    let other = false
    await rewriteState(p, s => other ? {...s,me:{...s.me,id:'1234567'}} : s)
    await p.addInitScript(() => {
      const Socket = window.WebSocket
      window.WebSocket = class extends Socket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (String(url).includes('/client/events')) Object.assign(window,{disconnect:()=>this.close()})
        }
      }
    })
    await p.reload()
    const thread = p.url(), box = p.locator('.composer textarea')
    await box.waitFor()
    const change = async () => {
      other = !other
      await p.evaluate(() => (window as unknown as {disconnect():void}).disconnect())
      await expect.poll(() => p.evaluate(() => location.hash),{timeout:5000}).toBe('#/channels')
      await p.evaluate(url => { location.hash = new URL(url).hash },thread)
      await box.waitFor()
    }
    await p.getByRole('button',{ name: 'Record a voice message' }).click()
    await p.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, LONG)
    await change()
    await expect.poll(kept).toBe(1)
    expect(await p.getByRole('group',{name:'Voice recording'}).count()).toBe(0)
    await change()
    await p.getByRole('group',{name:'Voice recording'}).waitFor({timeout:5000})
    expect(sends).toEqual([])
  } finally { await context.close() }
})

test.skipIf(!ready || older)('a note whose file the hub lost goes up again from this device and is sent, by itself', async () => {
  const { context, p, sends, uploads, record, posted, kept, box, waiting, failed } = await noteSender()
  try {
    // What a machine going down can leave: the upload was answered, and the file is empty.
    let emptied = 0
    // The hub could not be told of the message ahead: the page sends it.
    await p.route('**/messages/when-uploaded', (route) => route.fulfill({ status: 503, json: { message: 'Not now' } }))
    await p.route('**/client/uploads/parts/*/done', async (route) => {
      const response = await route.fetch(), file = (await response.json()) as { id: string; filename: string }
      if (!emptied++) fs.writeFileSync(path.join(t.paths.attachments, file.id, file.filename), '')
      await route.fulfill({ response, json: file })
    })
    await record()
    await expect.poll(() => sends.length, LONG).toBe(2)
    await expect.poll(kept, LONG).toBe(0)
    // Refused once (file-gone), uploaded again, sent again under the same nonce with the new file.
    expect(uploads.length).toBe(2)
    expect(sends[0]!.nonce).toBeTruthy()
    expect(sends[1]).toMatchObject({ nonce: sends[0]!.nonce, enforce_nonce: true })
    expect(sends[1]!.attachmentIds).not.toEqual(sends[0]!.attachmentIds)
    expect(await posted(sends[0]!.nonce!)).toBe(1)
    expect([await box.count(), await waiting.count(), await failed.count()]).toEqual([0, 0, 0])
  } finally { await context.close() }
}, 300_000)

test.skipIf(!ready || older)('the answer to a send is lost: the hub\'s own word that it has the note ends it, with no second send', async () => {
  const { context, p, sends, told, record, posted, kept, box, waiting, failed } = await noteSender()
  try {
    await p.route(toHub(), async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fetch()
      // The hub's live event for it reaches the page first: its copy takes the sending row's place.
      await p.locator('.message.sending').waitFor({ state: 'detached', ...LONG })
      await route.abort('connectionreset')
    })
    const lost = p.waitForEvent('requestfailed', { predicate: (r) => r.method() === 'POST' && toHub().test(r.url()), ...LONG })
    await record()
    await lost
    await expect.poll(kept, LONG).toBe(0)
    // Told of once, and at most once sent by the page as it came up: nothing goes again after that.
    expect(told.length).toBe(1)
    expect(sends.length).toBeLessThanOrEqual(1)
    expect(await posted(told[0]!.nonce!)).toBe(1)
    expect([await box.count(), await waiting.count(), await failed.count()]).toEqual([0, 0, 0])
  } finally { await context.close() }
}, 300_000)

test.skipIf(!ready)('the hub is away: the note waits in the chat as a message, the next can be recorded, and both go by themselves, each once', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const { context, p, line, sends, told, uploads, record, posted, kept, box, waiting, failed } = await noteSender(view === 'phone' ? { width: 390, height: 800 } : undefined)
    try {
      // The hub posts the first send, and neither its answer nor its live event arrives; after that it cannot be reached.
      let hub: 'answer lost' | 'down' | 'up' = 'answer lost'
      await p.route(toHub(), async (route) => {
        if (route.request().method() !== 'POST' || hub === 'up') return route.fallback()
        if (hub === 'answer lost') { hub = 'down'; await route.fetch() }
        await route.abort('connectionreset')
      })
      line.hears = false
      await record()
      if (older) {
        await box.locator('.error-note-text', { hasText: 'Voice note not sent' }).waitFor(LONG)
      } else {
        // In the chat, as the message it is: dimmed, a clock and "Waiting to send", nothing red, no notice, nothing in the box.
        await waiting.locator('.send-waiting').getByText('Waiting to send', { exact: true }).waitFor(LONG)
        expect(await waiting.locator('.voice-message').count()).toBe(1)
        expect([await box.count(), await failed.count(), await p.locator('.snackbar').count()]).toEqual([0, 0, 0])
      }
      // Stills of the note waiting, in both themes, when NEVER_LOST_SHOTS names a folder.
      if (process.env['NEVER_LOST_SHOTS']) {
        for (const theme of ['', '-dark']) {
          await p.evaluate((dark) => { if (dark) document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, Boolean(theme))
          await p.screenshot({ path: path.join(process.env['NEVER_LOST_SHOTS'], `${older ? 'before' : 'after'}-voice-waiting-${view}${theme}.png`), animations: 'disabled' })
        }
      }
      if (older) continue
      expect(await kept()).toBe(1)
      // What can be done with it: beside its line on a wide screen, in the row's sheet on a phone.
      if (view === 'phone') {
        expect(await waiting.getByRole('button', { name: 'Retry', exact: true }).isVisible()).toBe(false)
        await waiting.locator('.send-waiting-text').click()
        const sheet = p.locator('.sheet-layer')
        for (const label of ['Retry', 'Save audio', 'Delete']) await sheet.getByText(label, { exact: true }).waitFor()
        if (process.env['NEVER_LOST_SHOTS']) await p.screenshot({ path: path.join(process.env['NEVER_LOST_SHOTS'], 'after-voice-waiting-sheet-phone.png'), animations: 'disabled' })
        await p.keyboard.press('Escape')
        await sheet.waitFor({ state: 'detached' })
      } else {
        for (const name of ['Retry', 'Save audio', 'Delete']) expect(await waiting.getByRole('button', { name, exact: true }).count()).toBe(1)
      }
      // The box is free: a second note is recorded while the first waits, and waits after it.
      await record()
      await expect.poll(() => waiting.count(), LONG).toBe(2)
      // Its row is drawn a moment before the device has written it down.
      await expect.poll(kept, LONG).toBe(2)
      // The hub is back: nobody presses anything.
      hub = 'up'
      line.hears = true
      await expect.poll(kept, LONG).toBe(0)
      await expect.poll(() => waiting.count()).toBe(0)
      expect(await failed.count()).toBe(0)
      // Each note was one upload and is one message, however often it was sent; the first went first.
      const all = [...told, ...sends], nonces = [...new Set(all.map((s) => s.nonce!))]
      expect(nonces.length).toBe(2)
      expect(all.every((s) => s.enforce_nonce === true)).toBe(true)
      expect(all.filter((s) => s.nonce === nonces[0]).length).toBeGreaterThan(1)
      expect(uploads.length).toBe(2)
      for (const nonce of nonces) expect(await posted(nonce)).toBe(1)
      const order = await p.evaluate(async ([id, ns]) => ((await (await fetch(`/client/channels/${id}/messages?limit=50`)).json()) as { messages: Array<{ id: string; nonce?: string }> }).messages.filter((m) => ns.includes(m.nonce ?? '')).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map((m) => m.nonce), [demo.website.id, nonces] as const)
      expect(order).toEqual(nonces)
    } finally { await context.close() }
  }
}, 480_000)

test.skipIf(!ready || older)('a note that waits goes at the app\'s next start, whichever chat is open; one the hub refused stays, failed, until Retry', async () => {
  const { context, p, line, sends, record, posted, kept, waiting, failed } = await noteSender()
  try {
    let hub: 'down' | 'up' = 'down'
    await p.route(toHub(), (route) => (route.request().method() !== 'POST' || hub === 'up' ? route.fallback() : route.abort('connectionreset')))
    line.hears = false
    await record()
    await waiting.getByText('Waiting to send', { exact: true }).waitFor(LONG)
    const nonce = sends[0]!.nonce!
    // A reload shows it again, waiting, where it was sent.
    await p.reload()
    await waiting.getByText('Waiting to send', { exact: true }).waitFor(LONG)
    // He goes elsewhere and the app starts again there, with the hub back.
    await visit(p, `${origin}/#/c/${demo.thread.id}`)
    hub = 'up'
    line.hears = true
    await p.reload()
    await expect.poll(kept, LONG).toBe(0)
    expect(await posted(nonce)).toBe(1)
    // A send the hub refuses is not sent again by itself: it stays, failed and red, with the reason.
    await p.unroute(toHub())
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    await p.route(toHub(), (route) => (route.request().method() !== 'POST' ? route.fallback() : route.fulfill({ status: 403, json: { message: 'You cannot send here' } })))
    const tries = sends.length
    await record()
    // (No permission is a cause we know, said our way: failure.ts reasonFor.)
    await failed.getByText(/: You can’t post here\.$/).waitFor(LONG)
    expect(await waiting.count()).toBe(0)
    // Longer than the first wait before a resend (1 s): none comes. (A slow machine cannot fail this.)
    await p.waitForTimeout(2500)
    expect(sends.length).toBe(tries + 1)
    await p.unroute(toHub())
    await failed.getByRole('button', { name: 'Retry', exact: true }).click()
    await failed.waitFor({ state: 'detached', ...LONG })
    await expect.poll(kept, LONG).toBe(0)
    expect(sends.at(-1)!.nonce).toBe(sends.at(-2)!.nonce)
    expect(await posted(sends.at(-1)!.nonce!)).toBe(1)
  } finally { await context.close() }
}, 300_000)
