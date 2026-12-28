// What he plays of a message still on its way plays on as the hub takes it over: a voice note, a sound file, and a film
// open in the viewer. Its waiting row gave way to the hub's, which was drawn anew, and the player went with it.
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page, Route } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

// This machine's WebKit opens no sound and ends on a WebM: there the player itself is looked at, not what it plays.
const sounds = engine === 'chromium'
let f: Fold, site: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  site = f.demo.website.id
}, 90_000)
afterAll(async () => { await f?.stop() })

function tone(seconds: number) {
  const n = seconds * 8000, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 900), 44 + i * 2)
  return b
}
let film: Buffer | null | undefined
const clip = () => {
  if (film !== undefined) return film
  try {
    return film = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '20', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 60_000, maxBuffer: 32e6 })
  } catch { return film = null }
}

/** Requests that wait until they are let through. */
async function hold(p: Page, url: RegExp) {
  let go = () => {}
  const held = new Promise<void>((done) => { go = done })
  let seen = 0
  await p.route(url, async (r: Route) => {
    if (r.request().method() === 'GET') return r.fallback()
    seen++
    await held
    await r.fallback()
  })
  return { go: () => go(), seen: () => seen }
}
const UPLOADS = /\/client\/uploads(\/|\?|$)/

/** A voice note he sent that this device keeps, as the app finds it at a start: it goes again when he says so. */
const noteWaits = (p: Page, nonce: string) => p.evaluate(async ([channel, nonce, sound, asBytes]) => {
  const state = await (await fetch('/client/state')).json(), hub = `${state.bot.id}.${state.input_guild_id}`
  const db = await new Promise<IDBDatabase>((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => done(r.result) })
  const type = 'audio/wav', bytes = Uint8Array.from(atob(sound), (c) => c.charCodeAt(0))
  // A WebKit window with no profile on disk keeps no Blob, only bytes (idb-blobs.ts).
  const blob = asBytes ? { bytes: bytes.buffer, type } : new Blob([bytes], { type })
  await new Promise<unknown>((done, fail) => {
    const tx = db.transaction('drafts', 'readwrite')
    tx.objectStore('drafts').put({ key: `${hub}:${state.me.id}:${channel}:${nonce}`, nonce, name: 'voice-message.wav', blob, wanted: false, failed: 'Try again', meta: { durationSecs: 30, waveform: btoa('\x20\x60\xa0\xff'.repeat(16)) }, revision: { id: nonce, blob, size: bytes.length, type } })
    tx.oncomplete = done; tx.onabort = () => fail(tx.error)
  })
  db.close()
}, [site, nonce, tone(30).toString('base64'), engine === 'webkit'] as const)

type Marked = HTMLMediaElement & { mine?: boolean }
/** The player, known again later, and every stop of it from now on. */
const mark = (media: Locator) => media.evaluate((el) => {
  (el as Marked).mine = true
  const log: string[] = (window as unknown as { stops: string[] }).stops = []
  for (const e of ['pause', 'emptied', 'error']) el.addEventListener(e, () => log.push(e))
})
const now = (media: Locator) => media.evaluate((el) => { const m = el as Marked; return { mine: Boolean(m.mine), paused: m.paused, rate: m.playbackRate, at: m.currentTime, stops: (window as unknown as { stops: string[] }).stops } })
/** Where the row's player stands on every frame, until asked. */
const watchTop = (p: Page, sel: string) => p.evaluate((sel) => {
  const w = window as unknown as { tops: number[]; watching: boolean }
  w.tops = []; w.watching = true
  const look = () => {
    const all = document.querySelectorAll(sel), el = all[all.length - 1]
    w.tops.push(el ? Math.round(el.getBoundingClientRect().top) : -1)
    if (w.watching) requestAnimationFrame(look)
  }
  look()
}, sel)
const tops = (p: Page) => p.evaluate(() => { const w = window as unknown as { tops: number[]; watching: boolean }; w.watching = false; return [...new Set(w.tops)] })

// `first`: what tells the page of the hub's message: its live event, or, where that does not come, the answer to the send.
for (const [size, first] of [['phone', 'event'], ['desktop', 'event'], ['desktop', 'answer']] as const) test.skipIf(!behaviour)(`a voice note plays on as the hub takes it: ${size}, ${first} first`, async () => {
  const p = await f.page(size)
  if (!sounds) await p.addInitScript(() => {
    const set = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (k, v) { set.call(this, k === 'src' && this instanceof HTMLMediaElement ? 'data-src' : k, v) }
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set(this: Element, v: string) { this.setAttribute('src', v) } })
  })
  const from = (audio: Locator) => audio.getAttribute(sounds ? 'src' : 'data-src')
  if (first === 'answer') await p.routeWebSocket('**/client/events', (ws) => {
    const hub = ws.connectToServer()
    hub.onMessage((frame) => { if (!String(frame).includes('"MESSAGE_CREATE"')) ws.send(frame) })
  })
  try {
    await f.go(p, `#/c/${site}`)
    await noteWaits(p, `${BigInt(Date.now() - 1420070400000) << 22n}`)
    const uploads = await hold(p, UPLOADS)
    await p.reload()
    if (size === 'phone') {
      await p.locator('.chat .message.unsent .error-row-text').tap()
      await p.locator('.sheet').getByText('Retry', { exact: true }).tap()
      await p.locator('.sheet').waitFor({ state: 'detached' })
    } else await p.locator('.chat .message.unsent').getByRole('button', { name: 'Retry', exact: true }).click()
    await p.locator('.chat .message.sending .voice-message').waitFor()
    await expect.poll(uploads.seen).toBeGreaterThan(0)
    const mineRow = p.locator('.chat .message').filter({ has: p.locator('.voice-message') }).last(), audio = mineRow.locator('audio')
    await mark(audio)
    if (sounds) {
      await mineRow.getByRole('button', { name: 'Play voice note' }).click()
      await mineRow.getByRole('button', { name: 'Playback speed' }).click()
      await expect.poll(async () => (await now(audio)).at).toBeGreaterThan(0.5)
      await p.locator('.voice-mini').waitFor()
    }
    const src = await from(audio), was = await now(audio), id = await mineRow.getAttribute('id')
    await p.waitForTimeout(400)
    await watchTop(p, '.chat .voice-message')
    uploads.go()
    await expect.poll(() => mineRow.getAttribute('id'), { timeout: 20_000 }).not.toBe(id)
    await p.waitForTimeout(1000)
    expect(await tops(p), 'the note stands still').toHaveLength(1)
    expect(await mineRow.getAttribute('class')).not.toMatch(/sending|waiting/)
    expect(src).toMatch(/^blob:/)
    expect(await from(audio)).toBe(src)
    const is = await now(audio)
    expect(is).toMatchObject({ mine: true, stops: [] })
    if (!sounds) return
    expect(is).toMatchObject({ paused: false, rate: 1.5 })
    expect(is.at).toBeGreaterThan(was.at + 1)
    expect(await mineRow.locator('.voice-speed').innerText()).toBe('1.5X')
    // Moved along, it is read from the recording still; and the strip over the chat is the hub's message's now.
    await audio.evaluate((el) => { (el as HTMLAudioElement).currentTime = 20 })
    await expect.poll(async () => (await now(audio)).at).toBeGreaterThan(20.2)
    await p.locator('.voice-mini-source').click()
    await expect.poll(() => mineRow.getAttribute('class')).toMatch(/highlight/)
    await p.locator('.voice-mini-toggle').click()
    await expect.poll(async () => (await now(audio)).paused).toBe(true)
  } finally { await p.context().close() }
}, 90_000)

// A message of files takes no press while it goes. One the hub refused has its players, and goes again on Retry.
const FILES = [['a sound file', 'my song.wav', 'audio/wav', () => tone(30), '.audio-player audio'], ['a film', 'my film.webm', 'video/webm', clip, '.video-attachment video'], ['a film in the viewer', 'my film.webm', 'video/webm', clip, '.lightbox video']] as const
for (const [what, name, mimeType, make, player] of FILES) test.skipIf(!behaviour || !sounds)(`${what} plays on as the hub takes its message`, async (ctx) => {
  const buffer = make(), viewer = player.startsWith('.lightbox')
  if (!buffer) return ctx.skip()
  const p = await f.page('desktop')
  let refuses = true
  await p.route(/\/client\/channels\/\d+\/messages(\/when-uploaded)?$/, (r) => (refuses && r.request().method() === 'POST' ? r.fulfill({ status: 500, json: { error: 'Not now' } }) : r.fallback()))
  try {
    await f.go(p, `#/c/${site}`)
    await p.locator('.composer input[type=file]').first().setInputFiles({ name, mimeType, buffer })
    await p.locator('.composer textarea').first().fill(`Mine: ${what}.`)
    await p.keyboard.press('Enter')
    const row = p.locator('.chat .message').filter({ hasText: `Mine: ${what}.` }), media = viewer ? p.locator(player) : row.locator(player)
    const retry = row.getByRole('button', { name: 'Retry', exact: true, includeHidden: true })
    await retry.waitFor()
    if (viewer) await row.locator('.video-expand').click()
    else await row.locator(player).evaluate((el) => (el as HTMLMediaElement).play())
    await expect.poll(async () => media.evaluate((el) => (el as HTMLMediaElement).currentTime)).toBeGreaterThan(0.5)
    await mark(media)
    const id = await row.getAttribute('id'), was = await now(media)
    refuses = false
    // A viewer lies over it.
    await retry.evaluate((el) => (el as HTMLElement).click())
    await expect.poll(() => row.getAttribute('id'), { timeout: 20_000 }).not.toBe(id)
    await p.waitForTimeout(1000)
    const is = await now(media)
    expect(is).toMatchObject({ mine: true, paused: false, stops: [] })
    expect(is.at).toBeGreaterThan(was.at + 0.8)
    expect(await row.getAttribute('class')).not.toMatch(/sending|unsent/)
    if (what === 'a sound file') await row.getByRole('button', { name: 'Pause' }).waitFor()
    if (!viewer) return
    await p.keyboard.press('Escape')
    await p.locator('.lightbox').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)
