// A voice note recorded by the iPhone or iPad app (its feature `mic`; web/src/app-mic.ts): iOS opens the
// microphone on the page's own thread when the page asks, and the first half second under the finger was lost.
// Here a stand-in app sends a real recording in pieces, as his does (apps/desktop mic.rs), and keeps its copy
// until the page has the note. The note the hub gets must be that recording, byte for byte, whatever went
// missing on the way; nothing recorded is lost when the page is ended; and wherever the app's way is not to be
// had the page records as it always did.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TelemetryBatch } from '../src/telemetry.ts'
import { behaviour, engine, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'

let f: Fold
// The holds are CDP touches, which only Chromium has.
const runs = behaviour && engine === 'chromium'
// Eight seconds of a tone as pieces of one MP4, the head first. (Opus: Chromium's own build has no AAC.)
let sound: Buffer, pieces: number[]
beforeAll(async () => {
  if (!runs) return
  f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  await f.hub.telemetry.set(true)
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'app-mic-')), 'take.mp4')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=8', '-c:a', 'libopus', '-b:a', '64k', '-movflags', 'empty_moov+default_base_moof+frag_keyframe', '-frag_duration', '250000', file])
  sound = fs.readFileSync(file)
  // Where each piece ends: the head (up to the first moof), then every moof with its mdat.
  pieces = []
  for (let at = 0; at < sound.length; at += sound.readUInt32BE(at)) if (sound.toString('latin1', at + 4, at + 8) === 'moof') pieces.push(at)
  pieces.push(sound.length)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Take = { box: string; bytes: number }
type App = {
  calls: string[]; asked: number
  /** What the next take does: goes as it should; gives no answer; is refused; or loses pieces on the way. */
  way: { silent?: true; asking?: number; ended?: string; live?: number; lost?: number[]; deaf?: true; full?: number; slow?: number; broken?: string; took?: Record<string, number>; untold?: number }
  end: (why: string) => void
  takes: () => Record<string, Take>
}
declare global { interface Window { app: App } }

// The app. Its files outlive the page, so they lie in localStorage; the sound itself is `sound`.
const APP = (sound: string, pieces: number[]) => `(() => {
  const pieces = ${JSON.stringify(pieces)}, all = atob(${JSON.stringify(sound)})
  const files = () => JSON.parse(localStorage.getItem('app-takes') ?? '{}')
  const keep = (nonce, take) => { const f = files(); if (take) f[nonce] = take; else delete f[nonce]; localStorage.setItem('app-takes', JSON.stringify(f)) }
  const app = window.app = { calls: [], asked: 0, way: {}, takes: files, end: () => {} }
  const base = window.__TAURI_INTERNALS__.invoke
  const callbacks = new Map(), transform = window.__TAURI_INTERNALS__.transformCallback
  window.__TAURI_INTERNALS__.transformCallback = (cb, once) => { const id = transform(cb, once); callbacks.set(id, cb); return id }
  let take = null
  const piece = () => {
    const t = take
    if (!t || t.next >= pieces.length) return
    const at = t.next ? pieces[t.next - 1] : 0, to = pieces[t.next]
    keep(t.nonce, { box: t.box, bytes: Math.min(to, pieces[app.way.full] ?? to) })
    t.bytes = to
    if (!(app.way.lost ?? []).includes(t.next)) t.say({ t: 'data', seq: t.next, at, bytes: btoa(all.slice(at, to)) })
    t.next++
  }
  const close = () => { const t = take; if (t) { clearInterval(t.pieces); clearInterval(t.levels); clearTimeout(t.opening) } take = null; return t }
  app.end = (why) => { take?.due(); piece(); const t = close(); t?.say({ t: 'ended', why }) }
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (!cmd.startsWith('mic_')) return base(cmd, args)
    app.calls.push(cmd)
    if (cmd === 'mic_start') {
      let i = 0
      const say = (message) => callbacks.get(args.news.id)?.({ index: i++, message }), way = app.way
      if (way.silent) return
      if (way.ended) return void setTimeout(() => say({ t: 'ended', why: way.ended }), 30)
      take = { nonce: args.nonce, box: args.box, say, next: 0 }
      // A piece comes once it is spoken, by the clock: held up, the page gets what is due with its next turn.
      take.due = () => { while (take && take.next < pieces.length && performance.now() - take.from >= (take.next + 1) * 250) piece() }
      if (way.asking) say({ t: 'asking' })
      take.opening = setTimeout(() => {
        say({ t: 'live', ...(way.took && { took: way.took }) })
        take.from = performance.now()
        keep(take.nonce, { box: take.box, bytes: 0 })
        take.pieces = setInterval(take.due, 250)
        take.levels = setInterval(() => { take.told = (take.told ?? 0) + 1; say({ t: 'level', v: 0.2 }) }, 100)
      }, way.asking ?? way.live ?? 60)
      return
    }
    if (cmd === 'mic_stop') {
      if (app.way.deaf) return new Promise(() => {})
      if (take?.nonce !== args.nonce) throw 'No such recording.'
      take.due()
      piece()
      const t = close()
      // The length of its file: every tenth of a second told as a level but the untold, and a bit.
      return { bytes: t.bytes, ...(app.way.untold !== undefined && { seconds: ((t.told ?? 0) + app.way.untold) / 10 + .04 }) }
    }
    if (cmd === 'mic_cancel') { if (take?.nonce === args.nonce) close(); return keep(args.nonce) }
    if (cmd === 'mic_have') { if (take?.nonce !== args.nonce) keep(args.nonce); return }
    if (cmd === 'mic_forget') { close(); return localStorage.removeItem('app-takes') }
    if (cmd === 'mic_left') return { takes: Object.entries(files()).map(([nonce, t]) => ({ nonce, at: 1, ...t })) }
    if (cmd === 'mic_read') { if (app.way.deaf || app.way.broken === args.nonce) throw 'Not now.'; if (app.way.slow) await new Promise((done) => setTimeout(done, app.way.slow)); return { bytes: btoa(all.slice(args.from ?? 0, files()[args.nonce].bytes)) } }
  }
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = (c) => { app.asked++; return open(c) }
})()`

type Scene = { p: Page; cdp: CDPSession; ups: Buffer[]; posts: string[]; app: <T>(run: (app: App) => T) => Promise<T>; hold: () => Promise<void>; let: () => Promise<void>; to: (x: number, y: number) => Promise<void> }
async function scene(way: App['way'] = {}, seed?: Record<string, Take>, motion: true | 'reduced' = true): Promise<Scene> {
  const p = await f.page('phone', { theme: 'dark' }, { ios: [...IOS_APP_FEATURES, 'mic'], touch: true, motion })
  await p.context().grantPermissions(['microphone'])
  if (seed) await p.addInitScript((s) => { if (!sessionStorage['seeded']) { sessionStorage['seeded'] = '1'; localStorage.setItem('app-takes', s) } }, JSON.stringify(seed))
  await p.addInitScript(APP(sound.toString('base64'), pieces))
  await p.addInitScript((w) => { window.app.way = w }, way)
  const ups: Buffer[] = [], posts: string[] = []
  p.on('request', (r) => {
    // A note goes up in parts: one more from the start is one more try.
    const at = r.method() === 'PUT' && r.url().includes('/client/uploads/parts/') ? Number(new URL(r.url()).searchParams.get('at')) : null
    if (at !== null) ups.push(Buffer.concat([...(at ? [ups.pop()!] : []), r.postDataBuffer()!]))
    if (r.method() !== 'POST') return
    // The hub is told of its message as it goes up, and sends it if it is the first to have both.
    if (/\/channels\/\d+\/messages(\/when-uploaded)?$/.test(r.url()) && !posts.includes(r.postDataJSON().nonce)) posts.push(r.postDataJSON().nonce)
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const mic = p.getByRole('button', { name: 'Record a voice message' })
  await mic.waitFor()
  const cdp = await p.context().newCDPSession(p)
  const touch = (type: string, at?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: at ? [at] : [] })
  return {
    p, cdp, ups, posts,
    app: (run) => p.evaluate(`(${run.toString()})(window.app)`) as never,
    hold: async () => { const b = (await mic.boundingBox())!; await touch('touchStart', { x: b.x + b.width / 2, y: b.y + b.height / 2 }) },
    to: (x, y) => touch('touchMove', { x, y }).then(() => {}),
    let: () => touch('touchEnd').then(() => {}),
  }
}
/** What waits in the box, not sent: its Retry sends it. */
const unsent = (p: Page) => p.locator('.voice-recovery-note').getByRole('button', { name: 'Retry', exact: true })
const live = (p: Page) => p.locator('.recording-label[aria-busy=false]').waitFor({ timeout: 8000 })
// The first `n` pieces, whole and in order, as they went up.
const holds = (up: Buffer, n: number) => up.includes(sound.subarray(0, pieces[n - 1]!))
const whole = (up: Buffer) => pieces.findLastIndex((_, i) => holds(up, i + 1)) + 1

test.skipIf(!runs)('a hold: the app records, the strip follows its loudness, and the note goes up whole', async () => {
  const s = await scene({}, undefined, 'reduced')
  try {
    await s.hold()
    await live(s.p)
    // With reduced motion the strip is five bars that follow the level.
    await expect.poll(() => s.p.locator('.rec-wave-row i').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().height > 4).length)).toBe(5)
    await s.p.waitForTimeout(800)
    await s.let()
    await expect.poll(() => s.posts.length, { timeout: 10_000 }).toBe(1)
    await expect.poll(() => s.ups.length).toBe(1)
    expect(whole(s.ups[0]!)).toBeGreaterThanOrEqual(3)
    expect(await s.app((a) => a.asked)).toBe(0)
    // The app lets go of its copy once the note is kept here.
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual([])
    expect(await s.app((a) => a.calls.filter((c) => c !== 'mic_left'))).toEqual(['mic_start', 'mic_stop', 'mic_have'])
  } finally { await s.p.context().close() }
}, 60_000)

// The recorder counts the whole seconds gone, a note's player rounds up, both as Discord's: 0:02, then 0:03. The row is
// the player's from the moment he lets go, and its length does not change once the note is sent.
test.skipIf(!runs)('a note let go of at 2.2 s says 0:03 from then on', async () => {
  const s = await scene()
  try {
    // The notes of the tests before it are there: only the new one is looked at.
    await s.p.locator('.chat-history .message').first().waitFor()
    await s.p.evaluate(() => {
      const said: string[] = Object.assign(window, { said: [] as string[] }).said, had = document.querySelectorAll('.chat-history .voice-message').length
      const look = () => {
        const text = [...document.querySelectorAll('.chat-history .voice-message')].slice(had).at(-1)?.querySelector('.voice-time')?.textContent
        if (text && said.at(-1) !== text) said.push(text)
        // He lets go as it says 0:02, in the same turn: a lift sent from outside the page came a second later on a busy computer.
        if (finger !== undefined && document.querySelector('.recording-label .num')?.textContent === '0:02') {
          document.querySelector('.composer .mic')!.dispatchEvent(new PointerEvent('pointerup', { pointerId: finger, pointerType: 'touch', bubbles: true }))
          finger = undefined
        }
      }
      let finger: number | undefined
      addEventListener('pointerdown', (e) => { finger = e.pointerId }, true)
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await s.hold()
    await s.p.locator('.recording-label').waitFor()
    await s.p.locator('.recording-label').waitFor({ state: 'detached', timeout: 8_000 })
    await s.let()
    await expect.poll(() => s.posts.length, { timeout: 10_000 }).toBe(1)
    await expect.poll(() => s.p.locator('.chat-history .message.sending').count(), { timeout: 10_000 }).toBe(0)
    expect(await s.p.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(['0:03'])
  } finally { await s.p.context().close() }
}, 60_000)

// Its file need not be read back for its length and waveform: on an iPhone that took half a second of a note of 98 s.
for (const [name, untold, decoded] of [['every tenth of a second was heard: the note goes up without being read back', 0, 0], ['a tenth of a second was not heard: its waveform is read from the sound', 1, 1]] as const)
  test.skipIf(!runs)(name, async () => {
    const s = await scene({ untold })
    try {
      const said: URLSearchParams[] = []
      s.p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/client/uploads/parts?')) said.push(new URL(r.url()).searchParams) })
      await s.p.evaluate(() => {
        const read = BaseAudioContext.prototype.decodeAudioData
        Object.assign(window, { read: 0 })
        BaseAudioContext.prototype.decodeAudioData = function (...a) { (window as unknown as { read: number }).read++; return read.apply(this, a) }
      })
      await s.hold()
      await live(s.p)
      await s.p.waitForTimeout(1200)
      await s.let()
      await expect.poll(() => s.posts.length, { timeout: 10_000 }).toBe(1)
      expect(await s.p.evaluate(() => (window as unknown as { read: number }).read)).toBe(decoded)
      const bytes = [...Buffer.from(said[0]!.get('waveform')!, 'base64')], secs = Number(said[0]!.get('durationSecs'))
      if (decoded) return expect(bytes.length).toBeGreaterThan(5)
      // 0.2 is 174 on the scale; the length is the file's.
      expect(new Set(bytes)).toEqual(new Set([174]))
      expect(secs).toBeCloseTo(bytes.length / 10 + .04, 5)
    } finally { await s.p.context().close() }
  }, 60_000)

test.skipIf(!runs)('pieces that did not come are read from the app: the note has no gap', async () => {
  const s = await scene({ lost: [1, 2, 5] })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1600)
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    await s.let()
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(s.ups[0]!.includes(sound.subarray(0, had))).toBe(true)
    expect(await s.app((a) => a.calls.includes('mic_read'))).toBe(true)
  } finally { await s.p.context().close() }
}, 60_000)

// On iOS the process that has the page's Blobs can end while he speaks, and be away for seconds: a Blob made meanwhile
// has no bytes and no size, and says nothing (seen in WebKit 26.4; the iOS Simulator lost 15 seconds of a note).
test.skipIf(!runs)('no Blob can be made for a while as he speaks: the note has no gap', async () => {
  const s = await scene()
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(500)
    await s.p.evaluate(() => {
      const real = window.Blob
      window.Blob = new Proxy(real, { construct: () => new real([]) })
      setTimeout(() => { window.Blob = real }, 900)
    })
    await s.p.waitForTimeout(1500)
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    await s.let()
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(s.ups[0]!.includes(sound.subarray(0, had))).toBe(true)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('the bin, and a finger lifted before any sound: nothing is sent or kept, here or in the app', async () => {
  const s = await scene()
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(500)
    await s.to(20, 700)
    await s.let()
    await s.p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual([])
    await s.app((a) => { a.way = { live: 1500 }; a.calls = [] })
    await s.hold()
    await s.p.waitForTimeout(600)
    await s.let()
    await expect.poll(() => s.app((a) => a.calls.includes('mic_cancel'))).toBe(true)
    await s.p.waitForTimeout(1500)
    expect(await s.p.locator('.recording-label').count()).toBe(0)
    expect([s.ups.length, s.posts.length, await s.app((a) => a.asked)]).toEqual([0, 0, 0])
    await s.p.reload()
    await s.p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await s.p.waitForTimeout(500)
    expect(await unsent(s.p).count()).toBe(0)
  } finally { await s.p.context().close() }
}, 60_000)

// On an iPhone the padlock stood over a recording nobody held (lost-finger.browser.test.ts has the rest).
test.skipIf(!runs)('the button loses a real finger in the middle of a slide: let go on the lock, it goes on hands-free', async () => {
  const s = await scene()
  try {
    await s.p.evaluate(() => window.addEventListener('pointerdown', (e) => { document.documentElement.dataset['finger'] = String(e.pointerId) }, true))
    await s.hold()
    await live(s.p)
    await s.to(380, 700)
    await s.p.evaluate(() => document.querySelector('.composer .mic')!.releasePointerCapture(Number(document.documentElement.dataset['finger'])))
    await s.to(380, 640)
    expect(await s.p.locator('.rec-tip').textContent()).toBe('Release to Lock')
    await s.let()
    await s.p.locator('.rec-lock').waitFor({ state: 'detached', timeout: 2000 })
    expect(await s.p.locator('.recording-label').count()).toBe(1)
    // The device's log says that the lift did not come to the button.
    expect(await s.p.evaluate(() => (window as unknown as { perfLog: () => { totals: Record<string, { n: number }> } }).perfLog().totals['mic-lift-astray']?.n)).toBe(1)
    await s.p.waitForTimeout(800)
    // A mouse's press: right after a slide this fast Chromium now and then takes a tap for the end of a fling.
    await s.p.getByRole('button', { name: 'Send voice message' }).click()
    await expect.poll(() => s.posts.length, { timeout: 10_000 }).toBe(1)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('how long each step of the opening took in the app is in the device log', async () => {
  const s = await scene({ took: { session: 210, voice: 140, engine: 60, haptics: 1 } })
  try {
    await s.hold()
    await live(s.p)
    await s.let()
    const totals = await s.p.evaluate(() => (window as unknown as { perfLog: () => { totals: Record<string, { n: number; ms: number }> } }).perfLog().totals)
    expect(['session', 'voice', 'engine'].map((step) => totals[`mic-app-${step}`]?.ms)).toEqual([210, 140, 60])
    expect(totals['mic-live-cold']?.n).toBe(1)
    // And in the owner's record: the page's own log goes with the next start of the app.
    await s.p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    const dir = path.join(f.hub.options.paths.root, 'telemetry')
    const kept = () => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.jsonl') && !file.endsWith('.hub.jsonl')).flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean))
      .flatMap((line) => (JSON.parse(line) as TelemetryBatch).events).filter((e) => e.k === 'mic-live')
    await expect.poll(() => kept().filter((e) => e.took).map(({ s: state, took }) => ({ state, took }))).toEqual([{ state: 'cold', took: { session: 210, engine: 60, haptics: 1 } }])
    expect(kept().every((e) => e.ms! > 0)).toBe(true)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('no way through the app: the page records under the same press, and only a silent app is let be', async () => {
  const s = await scene({ ended: 'busy' })
  try {
    for (const [way, starts] of [[{ ended: 'busy' }, 1], [{ ended: 'failed' }, 1], [{ silent: true }, 1], [{}, 0]] as const) {
      await s.p.evaluate((w) => { window.app.way = w as App['way']; window.app.calls = []; window.app.asked = 0 }, way)
      const sent = s.posts.length, said = JSON.stringify(way)
      await s.hold()
      await live(s.p)
      await s.p.waitForTimeout(700)
      await s.let()
      await expect.poll(() => s.posts.length, { message: said, timeout: 10_000 }).toBe(sent + 1)
      expect(await s.app((a) => [a.calls.filter((c) => c === 'mic_start').length, a.asked]), said).toEqual([starts, 1])
      await s.p.waitForTimeout(2700)
    }
  } finally { await s.p.context().close() }
}, 90_000)

test.skipIf(!runs)('iOS asks him about the microphone: however long he takes, the app records; refused, it says so', async () => {
  const s = await scene({ asking: 4000 })
  try {
    await s.p.getByRole('button', { name: 'Record a voice message' }).focus()
    await s.p.keyboard.press('Enter')
    await live(s.p)
    expect(await s.app((a) => [a.asked, a.calls.includes('mic_cancel')])).toEqual([0, false])
    await s.p.getByRole('button', { name: 'Discard voice message' }).click()
    await s.app((a) => { a.way = { ended: 'denied' } })
    await s.p.getByRole('button', { name: 'Record a voice message' }).focus()
    await s.p.keyboard.press('Enter')
    await s.p.getByText('Microphone unavailable: access is off.', { exact: false }).waitFor()
    expect(await s.app((a) => a.asked)).toBe(0)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('a call takes the microphone: what was recorded waits in the box, whole', async () => {
  const s = await scene(), kept: Array<{ k: string; s?: string; ms?: number }> = []
  s.p.on('request', (r) => { if (r.url().endsWith('/client/telemetry') && r.method() === 'POST') kept.push(...(r.postDataJSON() as { events: typeof kept }).events) })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(900)
    await s.app((a) => a.end('call'))
    await unsent(s.p).waitFor()
    // It says why, and the device's log has it: a call is told from a fault there.
    await s.p.locator('.voice-recovery', { hasText: 'Voice note not sent: The recording was interrupted' }).waitFor()
    await s.p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await expect.poll(() => kept.filter((e) => e.k === 'mic-end').map((e) => [e.s, (e.ms ?? 0) >= 800])).toEqual([['call', true]])
    await s.let()
    expect(s.posts).toEqual([])
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual([])
    await unsent(s.p).click()
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(whole(s.ups[0]!)).toBeGreaterThanOrEqual(4)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('the page is ended while the app records: all the app has comes back as one unsent note', async () => {
  const s = await scene({ lost: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12], deaf: true })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1700)
    // The page never had what came after the third piece. The next one may read again.
    await s.p.addInitScript(() => { window.app.way = {} })
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    expect(had).toBeGreaterThan(pieces[4]!)
    await s.p.reload()
    await unsent(s.p).waitFor()
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual([])
    await unsent(s.p).click()
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(s.ups[0]!.includes(sound.subarray(0, had))).toBe(true)
    await expect.poll(() => unsent(s.p).count()).toBe(0)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('the app stops answering at the send: the note is not sent short, and its end comes back at the next start', async () => {
  const s = await scene({ lost: [4, 5, 6, 7, 8, 9], deaf: true })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1700)
    await s.let()
    await unsent(s.p).waitFor()
    expect([s.posts.length, await s.p.locator('.message.sending').count()]).toEqual([0, 0])
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    await s.p.addInitScript(() => { window.app.way = {} })
    await s.p.reload()
    await unsent(s.p).waitFor()
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual([])
    await s.p.reload()
    await unsent(s.p).click()
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(s.ups[0]!.includes(sound.subarray(0, had))).toBe(true)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('a take of another account stays with the app', async () => {
  const other = { '123456789012345678': { box: `hub:234567890123456789:${f.demo.thread.id}`, bytes: 4000 } }
  const s = await scene({}, other)
  try {
    await expect.poll(() => s.app((a) => a.calls.includes('mic_left'))).toBe(true)
    await s.p.waitForTimeout(400)
    expect(await s.app((a) => [a.takes(), a.calls])).toEqual([other, ['mic_left']])
    expect(await unsent(s.p).count()).toBe(0)
  } finally { await s.p.context().close() }
}, 60_000)

/** A note's end is offered once its message is out: the page has the hub's answer and keeps the note no more. */
const isOut = (p: Page) => expect.poll(() => p.evaluate(() => new Promise((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => { const all = r.result.transaction('drafts').objectStore('drafts').count(); all.onsuccess = () => { r.result.close(); done(all.result) } } }))).toBe(0)
test.skipIf(!runs)('sent by hand without its end: the whole of it comes back, and can be sent as well', async () => {
  const s = await scene({ lost: [4, 5, 6, 7, 8, 9], deaf: true })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1700)
    await s.let()
    await unsent(s.p).click({ timeout: 10_000 })
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    await expect.poll(() => unsent(s.p).count()).toBe(0)
    await isOut(s.p)
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    await s.p.addInitScript(() => { window.app.way = {} })
    await s.p.reload()
    await unsent(s.p).click({ timeout: 10_000 })
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(2)
    expect(s.ups[1]!.includes(sound.subarray(0, had))).toBe(true)
    // Under a name of its own: the hub takes a second message with the first one's nonce for that one again.
    await expect.poll(() => s.posts.length).toBe(2)
    expect(s.posts[1]).not.toBe(s.posts[0])
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('a disk that was full and a piece that did not come: the note is not sent short', async () => {
  const s = await scene({ lost: [4], full: 2 })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1700)
    await s.let()
    await unsent(s.p).waitFor({ timeout: 10_000 })
    expect(s.posts).toEqual([])
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('the app answers late at the next start: what is offered meanwhile is not lost for its end, nor the end for it', async () => {
  const s = await scene({ lost: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12], deaf: true })
  try {
    await s.hold()
    await live(s.p)
    await s.p.waitForTimeout(1700)
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes)
    await s.p.addInitScript(() => { window.app.way = sessionStorage['later'] ? {} : { slow: 6500 }; sessionStorage['later'] = '1' })
    await s.p.reload()
    await unsent(s.p).waitFor({ timeout: 10_000 })
    await s.p.waitForTimeout(3000)
    await s.p.reload()
    await unsent(s.p).click({ timeout: 10_000 })
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(1)
    expect(s.ups[0]!.includes(sound.subarray(0, had))).toBe(true)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!runs)('one take the app cannot read does not keep the others from him', async () => {
  const box = await (async () => {
    const s = await scene()
    try {
      await s.hold()
      await live(s.p)
      const box = await s.app((a) => Object.values(a.takes())[0]!.box)
      await s.let()
      return box
    } finally { await s.p.context().close() }
  })()
  const s = await scene({ broken: '123456789012345678' }, { '123456789012345678': { box, bytes: pieces[3]! }, '234567890123456789': { box, bytes: pieces[5]! } })
  try {
    await unsent(s.p).waitFor({ timeout: 10_000 })
    await expect.poll(() => s.app((a) => Object.keys(a.takes()))).toEqual(['123456789012345678'])
  } finally { await s.p.context().close() }
}, 60_000)

// "Give to my agent…" by voice: the thread is named in the words beside the note (give-voice.browser.test.ts has the rest).
// The whole of it comes back from the app under a name of its own, and those words were kept under the first one.
for (const sentShort of [false, true]) test.skipIf(!runs)(`a note for an agent that only the app has whole names its thread: ${sentShort ? 'sent by hand without its end' : 'nothing of it came to the page'}`, async () => {
  const machines = f.hub.sessions.machines, about = `Look at <#${f.demo.thread.id}>.`
  const other = await f.demo.website.threads.create({ name: 'Website redesign' })
  await other.send('The new page is ready.\n*website ⋅ main ⋅ 2m 10s ⋅ 12% ⋅ claude-opus-5*')
  f.hub.sessions.machines = async (...a: Parameters<typeof machines>) => (await machines.apply(f.hub.sessions, a)).map((m) => ({ ...m, features: ['reads-threads'] }))
  const s = await scene({ lost: Array.from({ length: 32 }, (_, i) => i).slice(sentShort ? 4 : 0), deaf: true })
  try {
    const said = new Map<string, string>(), words = () => [...said.values()]
    s.p.on('request', (r) => { if (r.method() === 'POST' && /\/messages(\/when-uploaded)?$/.test(r.url())) said.set(r.postDataJSON().nonce, r.postDataJSON().content) })
    const kept = () => s.p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('vocorum.voice-words')))
    await f.go(s.p, `#/c/${other.id}`)
    await f.go(s.p, '#/channels')
    await s.p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first().dispatchEvent('contextmenu')
    await s.p.getByRole('menuitem', { name: 'Give to my agent…' }).click()
    const card = s.p.getByRole('dialog', { name: 'Give to my agent' })
    await card.getByRole('button', { name: 'Record voice message' }).click()
    await card.locator('.give-voice[aria-busy=false]').waitFor({ timeout: 8000 })
    await s.p.waitForTimeout(1700)
    if (sentShort) {
      await card.getByRole('button', { name: 'Send' }).click()
      // Without its end it is not sent by itself: the card keeps what came of it and says why, and he sends that.
      await card.getByText('The microphone stopped.').waitFor()
      await card.getByRole('button', { name: 'Send' }).click()
      await card.waitFor({ state: 'detached' })
      await f.go(s.p, `#/c/${other.id}`)
      await expect.poll(words, { timeout: 20_000 }).toEqual([about])
      await expect.poll(() => unsent(s.p).count()).toBe(0)
      await isOut(s.p)
    }
    const had = await s.app((a) => Object.values(a.takes())[0]!.bytes), before = s.ups.length
    await s.p.addInitScript(() => { window.app.way = {} })
    await s.p.evaluate((to) => history.replaceState(null, '', to), `#/c/${other.id}`)
    await s.p.reload()
    await unsent(s.p).click({ timeout: 10_000 })
    await expect.poll(words, { timeout: 10_000 }).toEqual(sentShort ? [about, about] : [about])
    await expect.poll(() => s.ups.length, { timeout: 10_000 }).toBe(before + 1)
    expect(s.ups.at(-1)!.includes(sound.subarray(0, had))).toBe(true)
    await expect.poll(kept).toEqual([])
  } finally {
    f.hub.sessions.machines = machines
    await s.p.context().close()
  }
}, 60_000)
