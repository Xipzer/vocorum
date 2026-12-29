// A phone call, an alarm or Siri takes the microphone from a voice note: it rests, and goes on by itself in the same note
// once the microphone is given back. The iPhone's app says so in two words (app-mic.ts `rests`, `live`) and is a stand-in
// here, so both engines record; where the page records by itself, the track falls silent and speaks again (Chromium's).
// A call or a talk in the page itself: talk.browser.test.ts.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, IOS_APP_FEATURES, soundless, startFold, type Fold } from './fold-kit.ts'

let f: Fold
// Twenty seconds of a tone as pieces of one MP4, the head first, each a quarter of a second.
let sound: Buffer, pieces: number[]
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'call-pause-')), 'take.mp4')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=20', '-c:a', 'libopus', '-b:a', '64k', '-movflags', 'empty_moov+default_base_moof+frag_keyframe', '-frag_duration', '250000', file])
  sound = fs.readFileSync(file)
  pieces = []
  for (let at = 0; at < sound.length; at += sound.readUInt32BE(at)) if (sound.toString('latin1', at + 4, at + 8) === 'moof') pieces.push(at)
  pieces.push(sound.length)
  await f.hub.telemetry.set(true)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Rig = {
  /** Something takes the microphone, and gives it back. */ take: () => void; give: () => void
  /** The system takes the finger's touch; a finger comes down on the microphone, and up again. */ cancel: () => void; down: () => void; up: () => void
  calls: string[]; /** Seconds it recorded. */ spoke: () => number
}
declare global { interface Window { phoneCall: Rig } }

// The app: its files outlive the page. While a take rests nothing of it comes.
const APP = () => `(() => {
  const all = atob(${JSON.stringify(sound.toString('base64'))}), pieces = ${JSON.stringify(pieces)}, tauri = window.__TAURI_INTERNALS__
  const base = tauri.invoke, transform = tauri.transformCallback, heard = new Map(), calls = []
  const files = () => JSON.parse(localStorage.getItem('app-takes') ?? '{}')
  const keep = (nonce, take) => { const f = files(); if (take) f[nonce] = take; else delete f[nonce]; localStorage.setItem('app-takes', JSON.stringify(f)) }
  tauri.transformCallback = (cb, once) => { const id = transform(cb, once); heard.set(id, cb); return id }
  let take = null, ticks = 0
  // By the clock: a page held up gets what is due with its next turn.
  const due = () => {
    if (!take || take.rests) return
    const now = performance.now()
    take.ms += now - take.at
    take.at = now
    while (ticks < Math.floor(take.ms / 100)) tick()
  }
  const tick = () => {
    ticks++
    take.say({ t: 'level', v: .2 + .1 * (ticks % 3) })
    if (ticks % 5) return
    // Two pieces each half second.
    for (let i = 0; i < 2; i++) {
      const at = take.next ? pieces[take.next - 1] : 0, to = pieces[take.next++]
      take.bytes = to
      keep(take.nonce, { box: take.box, bytes: to })
      take.say({ t: 'data', at, bytes: btoa(all.slice(at, to)) })
    }
  }
  setInterval(due, 100)
  window.phoneCall = { calls, take: () => { due(); take.rests = true; take.say({ t: 'rests' }) }, give: () => { take.rests = false; take.at = performance.now(); take.say({ t: 'live' }) }, spoke: () => (take?.next ?? window.phoneCall.last) / 4 }
  tauri.invoke = async (cmd, args) => {
    if (!cmd.startsWith('mic_')) return base(cmd, args)
    calls.push(cmd)
    if (cmd === 'mic_start') {
      if (args.rests !== true) throw 'An older page: the take would end.'
      let i = 0
      ticks = 0
      take = { nonce: args.nonce, box: args.box, next: 0, bytes: 0, ms: 0, rests: true, say: (message) => heard.get(args.news.id)?.({ index: i++, message }) }
      setTimeout(() => window.phoneCall.give(), 40)
    }
    if (cmd === 'mic_stop') { const { bytes, next } = take; window.phoneCall.last = next; take = null; return { bytes } }
    if (cmd === 'mic_cancel') { take = null; keep(args.nonce) }
    if (cmd === 'mic_have') keep(args.nonce)
    if (cmd === 'mic_left') return { takes: Object.entries(files()).map(([nonce, t]) => ({ nonce, ...t })) }
    if (cmd === 'mic_read') return { bytes: btoa(all.slice(args.from ?? 0, files()[args.nonce].bytes)) }
  }
})()`

// The page's own way: the system silences the track, and lets it speak again.
function own() {
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), Own = window.MediaRecorder
  let track: MediaStreamTrack, silent = false, from = Infinity, before = 0
  navigator.mediaDevices.getUserMedia = async (c) => {
    const stream = await open(c)
    track = stream.getAudioTracks()[0]!
    Object.defineProperty(track, 'muted', { get: () => silent })
    return stream
  }
  window.MediaRecorder = class extends Own { 
    override start(slice?: number) { from = performance.now(); before = 0; super.start(slice) }
    override stop() { if (!silent) before += performance.now() - from; from = Infinity; super.stop() }
  }
  const say = (on: boolean) => { silent = on; track.dispatchEvent(new Event(on ? 'mute' : 'unmute')) }
  window.phoneCall = { calls: [], take: () => { before += performance.now() - from; say(true) }, give: () => { from = performance.now(); say(false) }, spoke: () => (before + (silent ? 0 : Math.max(0, performance.now() - from))) / 1000 } as unknown as Rig
}
function finger() {
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.hasPointerCapture = () => false
  let id = 1, at = { x: 0, y: 0 }
  const say = (type: string) => (document.elementFromPoint(at.x, at.y) ?? document.documentElement)
    .dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: true, clientX: at.x, clientY: at.y }))
  Object.assign(window.phoneCall, {
    down: () => { const b = document.querySelector('.composer .mic')!.getBoundingClientRect(); id++; at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }; say('pointerdown') },
    up: () => say('pointerup'), cancel: () => say('pointercancel'),
  })
}

type Way = 'the app' | 'the page'
async function open(way: Way) {
  const p = await f.page('phone', { theme: 'dark' }, { ios: way === 'the app' ? [...IOS_APP_FEATURES, 'mic'] : IOS_APP_FEATURES, touch: true })
  await soundless(p.context())
  if (way === 'the app') await p.addInitScript(APP())
  else {
    await p.context().grantPermissions(['microphone'])
    await p.addInitScript(own)
  }
  await p.addInitScript(finger)
  const sounds = newNote(), sent: Array<{ nonce: string }> = [], kept: Array<{ k: string; s?: string; ms?: number }> = []
  p.on('request', (r) => {
    if (r.method() !== 'POST') return
    if (/\/channels\/\d+\/messages(\/when-uploaded)?$/.test(r.url()) && !sent.some((s) => s.nonce === r.postDataJSON().nonce)) sent.push(r.postDataJSON())
    if (r.url().endsWith('/client/telemetry')) kept.push(...(r.postDataJSON() as { events: typeof kept }).events)
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await mic(p).waitFor()
  return { p, sent, sounds, rested: async () => { await p.evaluate(() => void window.dispatchEvent(new Event('pagehide'))); await p.waitForTimeout(300); return kept.filter((e) => e.k === 'mic-rest') } }
}
const mic = (p: Page) => p.getByRole('button', { name: 'Record a voice message' })
const bar = (p: Page) => p.locator('.composer .recording-label')
const paused = (p: Page) => bar(p).getByText('Paused', { exact: true })
const red = (p: Page) => p.locator('.voice-recovery', { hasText: 'Voice note not sent' })
const send = (p: Page) => p.getByRole('button', { name: 'Send voice message' })
const spoke = (p: Page) => p.evaluate(() => window.phoneCall.spoke())
const until = (p: Page, seconds: number) => expect.poll(() => spoke(p), { timeout: 20_000 }).toBeGreaterThanOrEqual(seconds)
const shot = async (p: Page, name: string) => {
  const dir = process.env['HUB_SCREENSHOTS']
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await p.screenshot({ path: path.join(dir, `${engine}-${name}.png`) })
}
/** How long the voice note sounds that the hub has got since: it is decoded, not asked. */
function newNote() {
  const root = path.join(f.hub.options.paths.root, 'attachments')
  const files = () => fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /voice-message/.test(name)).map((name) => path.join(root, name)).filter((name) => fs.statSync(name).isFile()).sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
  const had = files().length
  return async () => {
    await expect.poll(() => files().length, { timeout: 15_000 }).toBe(had + 1)
    return execFileSync('ffmpeg', ['-loglevel', 'error', '-i', files().at(-1)!, '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'], { maxBuffer: 1e8 }).length / 96_000
  }
}

// Under a finger: the system takes the touch, then the microphone. From then on nobody holds it.
async function called(p: Page) {
  await p.evaluate(() => window.phoneCall.down())
  await bar(p).waitFor()
  await until(p, 2.5)
  await p.evaluate(() => window.phoneCall.cancel())
  await p.evaluate(() => window.phoneCall.take())
  await paused(p).waitFor()
}

for (const way of ['the app', 'the page'] as const) {
  const runs = behaviour && (way === 'the app' || engine === 'chromium')

  test.skipIf(!runs)(`${way} records, a call comes: the note rests, and goes on by itself in one piece`, async () => {
    const { p, sent, sounds, rested } = await open(way)
    try {
      await called(p)
      const look = () => bar(p).evaluate((el) => [el.querySelector('.num')!.textContent, [...el.querySelectorAll<HTMLElement>('.rec-wave i')].map((i) => i.style.height).join(), el.querySelector<HTMLElement>('.rec-wave-row')!.style.transform])
      await p.waitForTimeout(300)
      const still = await look()
      await shot(p, `${way}-paused`)
      await p.waitForTimeout(2200)
      expect(await look()).toEqual(still)
      expect([await red(p).count(), await p.locator('.rec-lock').count(), sent.length]).toEqual([0, 0, 0])
      await send(p).waitFor()
      const before = await spoke(p)
      await p.evaluate(() => window.phoneCall.give())
      await paused(p).waitFor({ state: 'detached' })
      await until(p, before + 1.5)
      // The clock is the note's: the time it rested is not on it.
      const [clock, now] = await p.evaluate(() => [Number(document.querySelector('.composer .recording-label .num')!.textContent!.split(':')[1]), window.phoneCall.spoke()] as const)
      expect(Math.abs(clock + 0.5 - now), `${clock} at ${now}`).toBeLessThan(1)
      await send(p).click()
      await expect.poll(() => sent.length).toBe(1)
      await bar(p).waitFor({ state: 'detached' })
      const all = await spoke(p), long = await sounds()
      expect(Math.abs(long - all), `${long} s of ${all}`).toBeLessThan(0.5)
      expect(await red(p).count()).toBe(0)
      expect(await rested()).toMatchObject([{ s: 'on' }])
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!runs)(`${way}: sent as it rests, it goes with what is there`, async () => {
    const { p, sent, sounds, rested } = await open(way)
    try {
      await called(p)
      const all = await spoke(p)
      await p.waitForTimeout(1500)
      await send(p).click()
      await expect.poll(() => sent.length).toBe(1)
      const long = await sounds()
      expect(Math.abs(long - all), `${long} s of ${all}`).toBeLessThan(0.5)
      expect(await red(p).count()).toBe(0)
      expect((await rested()).map((e) => [e.s, e.ms! >= 1500])).toEqual([['send', true]])
      // The next press records as always.
      if (way === 'the page') await p.evaluate(() => window.phoneCall.give())
      await mic(p).focus()
      await p.keyboard.press('Enter')
      await expect.poll(() => bar(p).locator('.num').innerText(), { timeout: 10_000 }).toBe('0:01')
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!runs)(`${way}: thrown away as it rests, nothing is sent, and Undo has it back`, async () => {
    const { p, sent } = await open(way)
    try {
      await called(p)
      await p.getByRole('button', { name: 'Discard voice message' }).click()
      await bar(p).waitFor({ state: 'detached' })
      await p.locator('.snackbar', { hasText: 'Recording discarded' }).getByRole('button', { name: 'Undo' }).click()
      await red(p).waitFor()
      expect(sent).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!runs)(`${way}: the page is loaded anew as it rests: what was said waits in the box`, async () => {
    const { p, sent, sounds } = await open(way)
    try {
      await called(p)
      const all = await spoke(p)
      await p.waitForTimeout(300)
      await p.reload()
      await red(p).waitFor()
      expect(sent).toEqual([])
      await red(p).getByRole('button', { name: 'Retry' }).click()
      await expect.poll(() => sent.length).toBe(1)
      const long = await sounds()
      expect(Math.abs(long - all), `${long} s of ${all}`).toBeLessThan(0.5)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!runs)(`${way}: a finger still on it is let go of as the microphone goes, and its lift sends nothing`, async () => {
    const { p, sent } = await open(way)
    try {
      await p.evaluate(() => window.phoneCall.down())
      await bar(p).waitFor()
      await until(p, 1)
      await p.evaluate(() => window.phoneCall.take())
      await paused(p).waitFor()
      await p.evaluate(() => window.phoneCall.up())
      await p.evaluate(() => window.phoneCall.give())
      await paused(p).waitFor({ state: 'detached' })
      await until(p, 2)
      expect([await bar(p).count(), sent.length]).toEqual([1, 0])
    } finally { await p.context().close() }
  }, 90_000)
}

// A press while a call is on already: iOS gives the microphone to nobody, neither the app nor the page.
test.skipIf(!behaviour)('begun while a call is on: one plain sentence, and no red row', async () => {
  const { p } = await open('the app')
  try {
    await p.evaluate(() => {
      const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: { news: { id: number } }) => Promise<unknown>; transformCallback: (cb: (m: unknown) => void) => number } }).__TAURI_INTERNALS__
      const base = tauri.invoke, transform = tauri.transformCallback, heard = new Map<number, (m: unknown) => void>()
      tauri.transformCallback = (cb) => { const id = transform(cb); heard.set(id, cb); return id }
      tauri.invoke = async (cmd, args) => cmd === 'mic_start' ? void setTimeout(() => heard.get(args.news.id)!({ index: 0, message: { t: 'ended', why: 'busy' } }), 30) : base(cmd, args)
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotReadableError'))
    })
    await mic(p).focus()
    await p.keyboard.press('Enter')
    await p.getByText('Microphone unavailable: it did not start. Another app may be using it.').waitFor()
    await bar(p).waitFor({ state: 'detached' })
    expect(await red(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
