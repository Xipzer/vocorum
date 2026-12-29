// Holding the mic on a phone, as the iPhone app, with motion on, filmed every animation frame
// (item 109). Discord shows the recording the moment the mic is grabbed: the
// bar, its red dot and "Release to Send" come with the press, whatever the microphone is doing;
// ours showed "Opening microphone…" and no dot at 0:00 for 1.1 to 2 s on an iPhone,
// while the microphone opened. A flick between the bar and the lock showed the shut
// lock and Send's square half faded on clocks of their own (seen as a "shadow"), and a hold of
// about a second, let go as the microphone was still opening or just after, ended in a red
// "Nothing was recorded. Check the microphone" (item 109b): an error on a correct hold,
// blaming a microphone that was only slow. A tap only shows how; a hold of any length ends in a
// note or quietly in nothing; a microphone that really fails still says so.

import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { appKeyboard, behaviour, ready, shots, startFold, type Fold, engine } from './fold-kit.ts'
import { sharedFile, tips } from './helpers.ts'

let f: Fold
// Every case holds the mic with a CDP touch, which only Chromium has: a WebKit run reports them as skipped.
const fingers = behaviour && engine === 'chromium'

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Mic = { /** The microphone is pulled out. */ pull: () => void; hold: () => void; open: () => void; fail: () => void; soundless: () => void; live: () => number; asked: () => number; slowEnd: () => void; endNow: () => void; slowAnalysis: () => void; analyse: () => void }
type Sample = { t: number; fingerY: number | null; bar: boolean; dot: boolean; tip: string; sendY: number | null; sendFill: number | null; glyph: number | null; shut: number | null; timer: string }
type Film = { before: number | undefined; finger: number | null; samples: Sample[]; on: boolean }
declare global {
  interface Window { mic: Mic; film: Film }
}

// The microphone, held or failed on request: `hold` keeps the next one from opening until `open`
// (an iPhone's takes a second or two), `fail` refuses the next as a denied permission would.
function microphone() {
  let gate: Promise<void> | null = null, open = () => {}, fail: DOMException | null = null, asked = 0, soundless = false
  const streams: MediaStream[] = []
  // Exercise the real encoder with an audio track local to this page. The hold tests
  // control when the mic opens; Chromium's shared fake capture device can itself
  // stall on repeated opens. voice.browser still covers device acquisition.
  let source: MediaStream | undefined
  async function tone() {
    if (!source) {
      const audio = new AudioContext()
      const oscillator = audio.createOscillator()
      const output = audio.createMediaStreamDestination()
      oscillator.connect(output)
      oscillator.start()
      await audio.resume()
      source = output.stream
    }
    return source.clone()
  }
  // The recorder's last audio and its stop event, and the decoding a note's waveform is read
  // from, held back on request, as a slow phone takes its time over each.
  let ending: Array<() => void> | null = null, decoding: Array<() => void> | null = null
  const Recorder = window.MediaRecorder
  window.MediaRecorder = class extends Recorder {
    override stop() {
      if (!ending) return super.stop()
      ending.push(() => super.stop())
    }
  } as typeof MediaRecorder
  const decode = AudioContext.prototype.decodeAudioData
  AudioContext.prototype.decodeAudioData = function (this: AudioContext, ...args: Parameters<typeof decode>) {
    if (!decoding) return decode.apply(this, args)
    const wait = new Promise<void>((done) => decoding!.push(done))
    return wait.then(() => decode.apply(this, args)) as ReturnType<typeof decode>
  }
  navigator.mediaDevices.getUserMedia = async () => {
    asked++
    if (fail) { const e = fail; fail = null; throw e }
    const wait = gate
    const stream = soundless ? new AudioContext().createMediaStreamDestination().stream : await tone()
    soundless = false
    streams.push(stream)
    await wait
    return stream
  }
  window.mic = {
    pull: () => { for (const t of streams.flatMap((s) => s.getTracks())) t.dispatchEvent(new Event('ended')) },
    hold: () => { gate = new Promise((done) => { open = () => { gate = null; done() } }) },
    open: () => open(),
    // The next one opens, and no sound of it is in yet.
    soundless: () => { soundless = true },
    fail: () => { fail = new DOMException('Permission denied', 'NotAllowedError') },
    live: () => streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length,
    asked: () => asked,
    slowEnd: () => { ending = [] },
    endNow: () => { const all = ending ?? []; ending = null; for (const go of all) go() },
    slowAnalysis: () => { decoding = [] },
    analyse: () => { const all = decoding ?? []; decoding = null; for (const go of all) go() },
  }
}

const frames = (p: Page, n: number) => p.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
const pageWait = (p: Page, ms: number) => p.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms)

// Every animation frame from now until `cut`: where the finger is, and what the hold shows.
async function film(p: Page) {
  await p.evaluate(() => {
    const w = window
    if (!w.film) {
      addEventListener('pointerdown', (e) => { w.film.before ??= w.film.samples.length; w.film.finger = e.clientY }, { capture: true })
      addEventListener('pointermove', (e) => { w.film.finger = e.clientY }, { capture: true, passive: true })
    }
    w.film = { before: undefined, finger: null, samples: [], on: true }
    // A colour's alpha as drawn: rgb(), rgba() or color(srgb r g b / a), as color-mix() is given back.
    const alpha = (c: string) => Number(c.match(/\/\s*([\d.]+)\s*\)$/)?.[1] ?? c.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/)?.[1] ?? 1)
    const look = (t: number) => {
      const q = (s: string) => document.querySelector<HTMLElement>(s)
      const bar = q('.recording-label'), dot = q('.rec-dot'), send = q('.composer .mic.send'), shut = q('.rec-shut')
      w.film.samples.push({
        t, fingerY: w.film.finger,
        bar: Boolean(bar?.getBoundingClientRect().height),
        dot: Boolean(dot && dot.getBoundingClientRect().width && getComputedStyle(dot).visibility === 'visible'),
        tip: q('.rec-tip')?.textContent ?? '',
        sendY: send ? Number((getComputedStyle(send).translate.split(' ')[1] ?? '0').replace('px', '')) || 0 : null,
        sendFill: send ? alpha(getComputedStyle(send).backgroundColor) : null,
        glyph: send ? alpha(getComputedStyle(send.querySelector('svg')!).color) : null,
        shut: shut ? Number(getComputedStyle(shut).opacity) : null,
        timer: bar?.querySelector('.num')?.textContent ?? '',
      })
      if (w.film.on) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return () => p.evaluate(() => { window.film.on = false; return window.film })
}

// On a phone the hold moves: its motion is what is measured, unless a test asks for it `reduced`.
async function phone(ios = true, theme?: string, previous?: number, lengths = [182], motion: true | 'reduced' = true) {
  const p = await f.page(previous ? { width: previous, height: previous === 440 ? 956 : 740 } : 'phone', theme ? { theme } : ios ? {} : { theme: 'dark' }, { touch: true, ios, motion })
  await p.context().addInitScript(microphone)
  if (previous) await p.route(`**/client/channels/${f.demo.thread.id}/messages?*`, async r => {
    const response = await r.fetch(), data = await response.json()
    data.messages = lengths.map((duration_secs, i) => ({ ...data.messages.at(-1), id: String(BigInt(data.messages.at(-1).id) + BigInt(i)), flags: 8192, voice_note: { attachment_id: String(71 + i) }, content: lengths.length > 1 ? '' : 'Transcript. '.repeat(32), embeds: [], components: [], attachments: [
      { id: String(71 + i), filename: 'prior.ogg', size: 256, duration_secs, waveform: 'AAhgfA==', content_type: 'audio/ogg', url: `/attachments/${71 + i}/prior.ogg?ex=12&hm=ab` },
    ] }))
    await r.fulfill({ response, json: data })
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  // Until the mic has stopped moving (the box settles after the load).
  await p.waitForFunction(() => {
    const w = window as unknown as { micAt?: string[] }, r = document.querySelector('[aria-label="Record a voice message"]')?.getBoundingClientRect()
    const at = r ? `${r.x},${r.y},${r.width}` : ''
    w.micAt = [...(w.micAt ?? []), at].slice(-10)
    return at !== '' && w.micAt.length === 10 && w.micAt.every((x) => x === at)
  }, null, { polling: 'raf', timeout: 30_000 })
  const box = (await p.getByRole('button', { name: 'Record a voice message' }).boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cdp: CDPSession = await p.context().newCDPSession(p)
  let finger = at
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', to = at) => {
    finger = to
    return cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [to] })
  }
  // A finger moving to `to` in `steps` frames, one move a frame, then resting there `rest` frames.
  const slide = async (to: { x: number; y: number }, steps = 8, rest = 6) => {
    const from = finger
    for (let i = 1; i <= steps; i++) { await touch('touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }); await frames(p, 1) }
    for (let i = 0; i < rest; i++) { await touch('touchMove', to); await frames(p, 1) }
  }
  const binCentre = async () => { const b = (await p.getByRole('button', { name: 'Discard voice message' }).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  // The hold ends on the bin: nothing sent; `cold`: and the microphone let go, so the next starts from rest.
  const drop = async (cold = true) => {
    const bin = await binCentre()
    await slide(bin)
    await touch('touchEnd', bin)
    await p.locator('.recording-label').waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    if (cold) await expect.poll(() => p.evaluate(() => window.mic.live()), { timeout: 10_000 }).toBe(0)
  }
  const notes = () => p.locator('.voice-message').count()
  const errors = () => p.locator('.snackbar').allInnerTexts()
  return { p, at, touch, slide, drop, notes, errors }
}

// What was measured, and stills of the gesture, beside the screenshots, for the before and after.
const note = (name: string, what: unknown) => { fs.mkdirSync(shots, { recursive: true }); fs.appendFileSync(path.join(shots, 'voice-hold.jsonl'), JSON.stringify({ name, ...(what as object) }) + '\n') }
const snap = (p: Page, name: string) => p.screenshot({ path: path.join(shots, `voice-hold-${name}.png`), clip: { x: 0, y: 560, width: 390, height: 284 } })

// The first frame drawn after the finger came down, and the frames that follow it.
// From the page's hearing of the press on. The press has the time of the touch: a busy browser hands it over some frames later.
const afterDown = (film: Film) => film.samples.slice(film.before!)

for (const ios of [true, false]) test.skipIf(!fingers)(`phone ${ios ? 'app' : 'browser'} (X012): the lock stays clear of the last player`, async () => {
  const { p, touch, slide, at, notes, drop } = await phone(ios, undefined, undefined, undefined, ios ? true : 'reduced')
  try {
    const count = await notes()
    const responses = p.getByText('Got it: your voice message')
    const replies = await responses.count()
    await touch('touchStart')
    await p.waitForFunction(() => window.mic.live())
    await p.waitForTimeout(1100)
    await touch('touchEnd')
    await expect.poll(notes).toBe(count + 1)
    await p.locator('.voice-play:enabled').last().waitFor()
    await responses.nth(replies).waitFor()
    await frames(p, 8)
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    const player = p.locator('.voice-message').last()
    const bottom = async () => p.locator('.chat-history .message').last().evaluate(el => el.getBoundingClientRect().bottom)
    expect(await player.isVisible()).toBe(true)
    // The list has come to rest under the answer.
    await expect.poll(async () => {
      const was = await bottom()
      await frames(p, 8)
      return await bottom() - was
    }).toBe(0)
    const before = await bottom()
    await touch('touchStart')
    await p.locator('.rec-lock').waitFor()
    for (const dy of [0, 36, 60, 100]) {
      await slide({ x: at.x, y: at.y - dy }, 4, 2)
      const clear = await player.evaluate(el => {
        const box = el.getBoundingClientRect()
        return [...document.querySelectorAll('.rec-pill,.rec-shut')].every(part => {
          const lock = part.getBoundingClientRect()
          return !Number(getComputedStyle(part).opacity) || lock.top >= box.bottom || lock.bottom <= box.top || lock.left >= box.right
        })
      })
      if (process.env['LOCK_SHOTS']) await p.screenshot({ path: `${process.env['LOCK_SHOTS']}/${ios}-${dy}.png` })
      expect.soft(clear, `player clearance at ${dy}`).toBe(true)
      expect.soft(Math.abs(before - await bottom()), `history shift at ${dy}`).toBeLessThanOrEqual(1)
    }
    await drop()
    await expect.poll(async () => Math.abs(await bottom() - before)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const width of [390, 440]) test.skipIf(!fingers)(`phone app ${width}: only a player the lock can reach gives it room`, async () => {
  const { p, touch, slide, at, drop } = await phone(true, undefined, width, [182, 95, 182, 6, 182])
  try {
    await expect.poll(() => p.locator('.voice-message').count()).toBe(5)
    await p.evaluate(() => document.fonts.ready)
    await frames(p, 6)
    const players = () => p.locator('.voice-message').evaluateAll(all => all.map(el => {
      const box = el.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, right: box.right, width: box.width, bars: el.querySelectorAll('.voice-wave span').length }
    }))
    const before = await players()
    await touch('touchStart')
    await p.locator('.rec-lock').waitFor()
    await frames(p, 6)
    const held = await players()
    // Everywhere the lock goes, and where it stands shut.
    let top = Infinity, bottom = 0, left = Infinity
    for (const dy of [0, 36, 60, 100]) {
      await slide({ x: at.x, y: at.y - dy }, 4, 2)
      for (const r of await p.locator('.rec-pill, .rec-shut').evaluateAll(parts => parts.filter(x => Number(getComputedStyle(x).opacity)).map(x => x.getBoundingClientRect().toJSON()))) {
        top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); left = Math.min(left, r.left)
      }
    }
    const reached = before.map(b => b.bottom > top && b.top < bottom && b.right > left)
    note(`players-${width}`, { before, held, top, bottom, left, reached })
    expect(reached).toContain(true)
    expect(reached.filter(yes => !yes).length).toBeGreaterThanOrEqual(3)
    for (const [i, was] of before.entries()) {
      if (reached[i]) expect(held[i]!.right, `player ${i} gives way`).toBeLessThanOrEqual(left)
      else expect(held[i], `player ${i} stays`).toEqual(was)
    }
    await drop()
    await expect.poll(players).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)

// Measure the encoder independently of the UI. A red dot or running clock
// says nothing about which samples the microphone delivered.
type Capture = { started: number; first: number; chunks: Blob[] }
declare global { interface Window { captures: Capture[] } }
const observeAudio = (p: Page) => p.evaluate(() => {
  window.captures = []
  window.MediaRecorder = class extends MediaRecorder {
    override start(timeslice?: number) {
      const take: Capture = { started: performance.now(), first: 0, chunks: [] }
      window.captures.push(take)
      this.addEventListener('dataavailable', e => {
        if (!e.data.size) return
        take.first ||= performance.now()
        take.chunks.push(e.data)
      })
      super.start(timeslice)
    }
  }
})

for (const theme of ['vocorum', 'dark']) for (const ios of [true, false]) {
  const label = `${ios ? 'app' : 'browser'}-${theme}`
  const shots = process.env['HOLD_PROOF']
  for (const width of [320, 440]) test.skipIf(!fingers)(`stationary voice history and exposed controls ${label}-${width}`, async () => {
    const { p, touch, slide, at } = await phone(ios, theme, width)
    try {
      const player = p.locator('.voice-message').last()
      await player.waitFor({ timeout: 4000 })
      const result = await player.evaluateHandle(el => {
        const row = el.closest('.message')!, words = row.querySelector('summary')!
        const start = el.getBoundingClientRect().top
        const run = { frames: [] as { y: number; clear: boolean; hit: boolean; width: number; right: number; left: number; margin: number }[], active: true }
        const tick = () => {
          const b = el.getBoundingClientRect(), controls = [...el.querySelectorAll('button, [role=slider]'), words]
          const parts = [...document.querySelectorAll('.rec-pill,.rec-shut,.mic.send')].filter(x => +getComputedStyle(x).opacity > 0)
          const left = Math.min(innerWidth, ...parts.map(x => x.getBoundingClientRect().left))
          const clear = parts.every(x => {
            const r = x.getBoundingClientRect()
            return [b, words.getBoundingClientRect()].every(box => r.top >= box.bottom || r.bottom <= box.top || r.left >= box.right)
          })
          const hit = controls.every(btn => {
            const r = btn.getBoundingClientRect()
            return r.width > 0 && btn.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          })
          run.frames.push({ y: b.top - start, clear, hit, width: el.querySelector('.voice-wave')!.clientWidth, right: b.right, left,
            margin: parseFloat(getComputedStyle(document.querySelector('.chat-foot')!).marginTop) })
          if (run.active) requestAnimationFrame(tick)
        }
        tick(); return run
      })
      const snap = async (stage: string) => {
        if (shots) await p.screenshot({ path: path.join(shots, `${stage}-${label}-${width}.png`) })
      }
      await snap('before')
      await p.evaluate(() => window.mic.hold())
      await touch('touchStart'); await p.locator('.rec-lock').waitFor(); await frames(p, 4)
      await snap('pending')
      await p.evaluate(() => window.mic.open()); await p.locator('.recording-label[aria-busy=false]').waitFor()
      for (const dy of [36, 60, 100]) await slide({ x: at.x, y: at.y - dy }, 4, 2)
      await snap('over')
      await touch('touchEnd', { x: at.x, y: at.y - 100 }); await frames(p, 24)
      await snap('locked')
      const seen = await result.evaluate(run => { run.active = false; return run.frames })
      if (shots) fs.writeFileSync(path.join(shots, `history-${label}-${width}.json`), JSON.stringify(seen))
      expect.soft(Math.max(...seen.map(x => Math.abs(x.y)))).toBeLessThanOrEqual(1)
      expect.soft(seen.filter(x => !x.hit || !x.clear)).toHaveLength(0)
      expect.soft(Math.min(...seen.map(x => x.width))).toBeGreaterThan(16)
      await player.locator('.voice-speed').tap(); expect(await player.locator('.voice-speed').textContent()).toBe('1.5X')
      await player.locator('.voice-volume').tap(); expect(await player.locator('.voice-volume').getAttribute('aria-pressed')).toBe('true')
      await p.locator('.voice-words summary').last().tap()
      await p.locator('.voice-words[open] .voice-transcript').last().waitFor()
      await p.getByRole('button', { name: 'Discard voice message' }).tap()
      await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    } finally { await p.context().close() }
  }, 25_000)

  test.skipIf(!fingers)(`a lift while muted cannot send on late unmute ${label}`, async () => {
    const { p, touch, notes } = await phone(ios, theme)
    try {
      await observeAudio(p)
      const before = await notes()
      const grant = await p.evaluateHandle(() => {
        const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        const state = { track: null as MediaStreamTrack | null, muted: true }
        navigator.mediaDevices.getUserMedia = async constraints => {
          const stream = await get(constraints)
          state.track = stream.getAudioTracks()[0]!
          Object.defineProperty(state.track, 'muted', { get: () => state.muted })
          return stream
        }
        return state
      })
      await touch('touchStart'); await p.waitForFunction(() => window.mic.live() === 1)
      await pageWait(p, 380); await touch('touchEnd')
      await grant.evaluate(s => { s.muted = false; s.track!.dispatchEvent(new Event('unmute')) })
      await frames(p, 4)
      expect(await p.evaluate(() => window.captures.length)).toBe(0)
      expect(await notes()).toBe(before)
      await p.locator('.composer textarea').first().fill('Next draft')
    } finally { await p.context().close() }
  })

  test.skipIf(!fingers)(`first samples and muted grant ${label}`, async () => {
    const { p, touch, slide, at, notes } = await phone(ios, theme)
    try {
      await observeAudio(p)
      const before = await notes()
      const probe = await p.evaluateHandle(() => {
        const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        const stats = { down: 0, requested: 0, grant: 0, unmute: 0, firstMeter: 0, stop: false, track: null as MediaStreamTrack | null }
        window.addEventListener('pointerdown', () => { stats.down = performance.now() }, { once: true, capture: true })
        navigator.mediaDevices.getUserMedia = async constraints => {
          stats.requested = performance.now()
          const stream = await get(constraints)
          stats.grant = performance.now()
          const track = stats.track = stream.getAudioTracks()[0]!
          Object.defineProperty(track, 'muted', { get: () => !stats.unmute })
          track.enabled = false
          return stream
        }
        const read = () => {
          if ([...document.querySelectorAll('.rec-wave i')].some(i => i.getBoundingClientRect().height > 2)) stats.firstMeter ||= performance.now()
          if (!stats.stop) requestAnimationFrame(read)
        }
        requestAnimationFrame(read)
        return stats
      })
      await touch('touchStart'); await p.waitForFunction(() => window.mic.live() === 1)
      await p.locator('.rec-lock').waitFor(); await pageWait(p, 400)
      const busy = await p.locator('.recording-label').getAttribute('aria-busy')
      const early = await p.evaluate(() => window.captures.length)
      await slide({ x: at.x, y: at.y - 90 }); await touch('touchEnd', { x: at.x, y: at.y - 90 })
      await probe.evaluate(s => { s.track!.enabled = true; s.unmute = performance.now(); s.track!.dispatchEvent(new Event('unmute')) })
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      await pageWait(p, 620)
      await p.getByRole('button', { name: 'Discard voice message' }).tap()
      await frames(p, 6)
      const trace = await probe.evaluate(async s => {
        s.stop = true
        const capture = window.captures[0]!
        const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await new Blob(capture.chunks).arrayBuffer())
        const sample = audio.getChannelData(0).findIndex(v => Math.abs(v) > .05)
        return { request: s.requested - s.down, grant: s.grant - s.down, start: capture.started - s.unmute, firstPacket: capture.first - capture.started,
          firstMeter: s.firstMeter - s.unmute, firstSample: sample / 48, frames: audio.length }
      })
      if (shots) fs.writeFileSync(path.join(shots, `first-${label}.json`), JSON.stringify({ ...trace, busy, early }))
      expect.soft(busy).toBe('true')
      expect.soft(early).toBe(0)
      expect.soft(trace.start).toBeGreaterThanOrEqual(0)
      expect.soft(trace.firstSample).toBeGreaterThanOrEqual(0)
      expect.soft(trace.firstSample).toBeLessThan(100)
      expect(await notes()).toBe(before)
    } finally { await p.context().close() }
  }, 25_000)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!fingers)(`cold press retired on resume cannot start recording on a late grant ${theme}`, async () => {
    const { p, touch, notes } = await phone(true, theme)
    try {
      const before = await notes()
      await observeAudio(p)
      await p.evaluate(() => window.mic.hold())
      await touch('touchStart')
      await p.locator('.recording-label[aria-busy=true]').waitFor()
      await p.waitForFunction(() => window.mic.live() === 1)
      expect(await p.locator('.recording-label .num').innerText()).toBe('0:00')
      expect.soft(await p.locator('.rec-live').first().textContent()).not.toContain('Recording a voice message')
      expect(await p.evaluate(() => window.captures.length)).toBe(0)
      await snap(p, `cold-start-${theme}`)
      // No pointercancel from the OS, just the app foreground notification.
      await p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 1200 } })))
      await p.evaluate(() => window.mic.open())
      await frames(p, 4)
      await snap(p, `cold-resumed-${theme}`)
      expect.soft(await p.evaluate(() => [window.captures.length, window.mic.live()])).toEqual([0, 0])
      expect.soft(await p.locator('.recording-label').count()).toBe(0)
      await touch('touchEnd')
      expect(await notes()).toBe(before)
      const box = p.locator('.composer textarea').first()
      await box.fill('Next draft')
      expect(await box.inputValue()).toBe('Next draft')
    } finally { await p.context().close() }
  })

  test.skipIf(!fingers)(`an interrupted live hold keeps the original encoded tone without a late send ${theme}`, async () => {
    const { p, touch } = await phone(true, theme)
    try {
      const writes: string[] = []
      await p.route('**/client/uploads/**', r => { writes.push('upload'); return r.fulfill({ status: 410 }) })
      await observeAudio(p)
      await touch('touchStart')
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      const readyAt = await p.evaluate(() => performance.now())
      await p.waitForFunction(() => window.captures[0]!.chunks.length >= 2)
      await p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 1500 } })))
      await frames(p, 3)
      await touch('touchEnd')
      // Nobody holds it any more, and it goes on: the late lift ends nothing.
      await frames(p, 4)
      expect([await p.locator('.recording-label').count(), await p.locator('.rec-lock').count(), writes.length]).toEqual([1, 0, 0])
      await p.evaluate(() => window.mic.pull())
      await p.locator('.recording-label').waitFor({ state: 'detached' })
      const audio = await p.evaluate(async () => {
        const take = window.captures[0]!
        const bytes = await new Blob(take.chunks).arrayBuffer()
        const decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.slice(0))
        return { started: take.started, first: take.first, bytes: Array.from(new Uint8Array(bytes)), frames: decoded.length,
          signal: decoded.getChannelData(0).some(n => Math.abs(n) > 0.1) }
      })
      note(`interrupted-tone-${theme}`, { readyMs: readyAt - audio.started, firstEncodedMs: audio.first - audio.started, size: audio.bytes.length, frames: audio.frames, signal: audio.signal })
      expect(audio.signal).toBe(true)
      const save = p.getByRole('link', {name:'Save audio'})
      await expect.poll(async () => writes.length + await save.count()).toBeGreaterThan(0)
      await snap(p, `voice-returned-${theme}`)
      expect(writes).toEqual([])
      const controls = p.getByRole('group', {name: 'Voice recording'})
      const within = () => controls.evaluate(el => [...el.querySelectorAll('button,a')].every(button => {
        const r = button.getBoundingClientRect()
        return r.left >= 0 && r.right <= innerWidth && button.contains(document.elementFromPoint(r.right - 4, r.y + r.height / 2))
      }))
      // Where it stands: it rises from behind the box, and a slow computer looked while it still did.
      await expect.poll(within).toBe(true)
      await p.setViewportSize({width: 320, height: 740})
      await frames(p, 4)
      await snap(p, `voice-narrow-${theme}`)
      await expect.poll(within).toBe(true)
      expect(await sharedFile(p, () => save.click())).toEqual(Buffer.from(audio.bytes))
      expect(await p.evaluate(() => window.mic.live())).toBe(0)
    } finally { await p.context().close() }
  })
}

test.skipIf(!fingers)('a small decodable interrupted recording survives even if the first data arrives at stop', async ctx => {
  let clip: Buffer
  try {
    clip = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=740:sample_rate=48000', '-t', '0.32', '-c:a', 'libopus', '-b:a', '6k', '-threads', '1', '-f', 'webm', 'pipe:1'])
  } catch { return ctx.skip() }
  const { p, touch } = await phone()
  try {
    const frames = await p.evaluate(async bytes => {
      const data = new Blob([new Uint8Array(bytes)], { type: 'audio/webm' })
      const decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await data.arrayBuffer())
      // A slow encoder hands over its only packet at stop. The payload is
      // actual low-rate Opus, decoded above independently of the app.
      window.MediaRecorder = class extends MediaRecorder {
        override start() {
          Object.defineProperty(this, 'state', { configurable: true, value: 'recording' })
        }
        override stop() {
          Object.defineProperty(this, 'state', { value: 'inactive' })
          queueMicrotask(() => {
            this.dispatchEvent(new BlobEvent('dataavailable', { data }))
            this.dispatchEvent(new Event('stop'))
          })
        }
      }
      return decoded.length
    }, [...clip])
    expect(frames).toBeGreaterThan(12_000)
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy=false]').waitFor()
    await pageWait(p, 400)
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await touch('touchEnd')
    await p.evaluate(() => window.mic.pull())
    const save = p.getByRole('link', { name: 'Save audio' })
    await expect.poll(() => save.count(), {timeout: 2500}).toBe(1)
    expect(await sharedFile(p, () => save.click())).toEqual(clip)
  } finally { await p.context().close() }
})

test.skipIf(!fingers)('phone, as the app: the recording shows with the press, red dot and all, whether the microphone is ready or slow; never "Opening microphone"', async () => {
  const { p, touch, drop } = await phone()
  try {
    for (const slow of [false, true]) {
      if (slow) await p.evaluate(() => window.mic.hold())
      const cut = await film(p)
      await touch('touchStart')
      await frames(p, 30)
      const seen = afterDown(await cut())
      const shown = seen.findIndex((s) => s.bar && s.dot && s.tip === 'Release to Send')
      note(slow ? 'slow microphone' : 'ready microphone', { framesToRecordingShown: shown, tips: [...new Set(seen.map((s) => s.tip))], firstFrames: seen.slice(0, 4) })
      await snap(p, `press-${slow ? 'slow' : 'ready'}`)
      // Within one or two frames of the press: the bar, its red dot and the hint, as Discord's.
      expect(shown, `${slow ? 'slow' : 'ready'} microphone: frames until the recording shows`).toBeGreaterThanOrEqual(0)
      expect(shown).toBeLessThanOrEqual(1)
      // From then on it stays shown: the microphone's opening is never the controls' business.
      expect(seen.slice(shown).every((s) => s.bar && s.dot)).toBe(true)
      expect(seen.some((s) => /Opening/.test(s.tip))).toBe(false)
      // The timer counts only what is recorded: with the microphone still shut it stays at 0:00.
      if (slow) expect(seen.every((s) => !s.bar || s.timer === '0:00')).toBe(true)
      if (slow) await p.evaluate(() => window.mic.open())
      await p.locator('.recording-label[aria-busy="false"]').waitFor()
      await drop()
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!fingers)('phone, as the app: a flick up to the lock and back follows the finger every frame, and the shut lock and Send\'s square are never left half faded', async () => {
  const { p, at, touch, slide, drop } = await phone()
  try {
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 350)
    const cut = await film(p)
    // Up past the lock and back to the bar, twice, fast: four frames each way, as a flick.
    for (let i = 0; i < 2; i++) {
      await slide({ x: at.x, y: at.y - 100 }, 4, 2)
      await slide({ x: at.x, y: at.y }, 4, 2)
    }
    const seen = (await cut()).samples.filter((s) => s.fingerY !== null && s.sendY !== null)
    // Crossing 72pt switches the lock. Send's arrow stays in the lower slot; its square, as Discord's
    // (film 1604Z/003, 1.92 to 2.42 s), is there only while the finger is on it: raised off it
    // towards the lock, the arrow alone, in one step (no frame between).
    const up = (s: Sample) => Math.min(72, Math.max(0, at.y - s.fingerY!))
    const off = seen.map((s) => ({ send: Math.abs(s.sendY!), shut: Math.abs(Number(up(s) >= 72) - (s.shut ?? 0)), fill: Math.abs(Number(up(s) < RISE) - s.sendFill!) }))
    note('flick', { frames: seen.length, worstSend: Math.max(...off.map((o) => o.send)), worstShut: Math.max(...off.map((o) => o.shut)), worstFill: Math.max(...off.map((o) => o.fill)), offFrames: off.filter((o) => o.send > 1 || o.shut > 0.05 || o.fill > 0.05).length, perFrame: seen.map((s) => [Math.round(at.y - s.fingerY!), s.sendY, s.shut, s.sendFill]) })
    // Stills of the same flick, slowly: on the bar, nearing the lock, on it, and back.
    for (const [name, dy] of [['flick-1-bar', 0], ['flick-2-up36', 36], ['flick-3-up60', 60], ['flick-4-lock', 100], ['flick-5-down60', 60], ['flick-6-bar', 0]] as const) {
      await slide({ x: at.x, y: at.y - dy }, 2, 1)
      await snap(p, name)
    }
    expect(seen.length).toBeGreaterThan(20)
    // Send is where the finger is in every frame (no frame behind, no jump).
    expect(off.filter((o) => o.send > 1).length).toBe(0)
    // The shut lock and Send's square are where the finger says, in the same frame: none half
    // faded once the finger is back on the bar, none lagging on its way up.
    expect(off.filter((o) => o.shut > 0.05).length).toBe(0)
    expect(off.filter((o) => o.fill > 0.05).length).toBe(0)
    // The arrow is drawn whole in every frame, with its square or without.
    expect(seen.filter((s) => s.glyph! < 0.95)).toHaveLength(0)
    // Both ways were seen, and never a square half there.
    expect(new Set(seen.map((s) => s.sendFill))).toEqual(new Set([0, 1]))
    // Back on the bar the lock is open and Send is its full square.
    const last = seen.at(-1)!
    expect([last.shut, last.sendFill]).toEqual([0, 1])
    await drop()
  } finally { await p.context().close() }
}, 120_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!fingers)(`returning from voice fades only once, ${theme}`, async () => {
  const { p, touch, slide, at, notes } = await phone()
  try {
    await p.evaluate(value => { document.documentElement.dataset['theme'] = value }, theme)
    const box = p.locator('.composer textarea')
    const previous = await notes()
    for (const discard of [true, false]) {
      await touch('touchStart')
      await p.locator('.recording-label[aria-busy="false"]').waitFor()
      await pageWait(p, 600)
      // Hold the return at its first frame so typing can overlap it even
      // when this browser is busy. The new Send button must be visible.
      await p.evaluate(() => {
        const freeze = (e: AnimationEvent) => {
          if (e.animationName !== 'rec-back') return
          document.removeEventListener('animationstart', freeze)
          for (const a of document.getAnimations()) if ((a as CSSAnimation).animationName === 'rec-back') {
            a.pause()
            a.currentTime = 0
          }
        }
        document.addEventListener('animationstart', freeze)
      })
      if (discard) {
        await slide({ x: at.x, y: at.y - 100 })
        await touch('touchEnd', { x: at.x, y: at.y - 100 })
        await p.getByRole('button', { name: 'Discard voice message' }).tap()
      } else await touch('touchEnd')
      await p.locator('.recording-label').waitFor({ state: 'detached' })
      await box.waitFor()
      await expect.poll(() => box.evaluate(el => el.getAnimations().some(a => a.playState === 'paused'))).toBe(true)
      await box.fill('Next draft')
      const send = p.locator('.composer .send')
      await send.waitFor()
      expect.soft(await send.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
      await p.evaluate(() => {
        for (const a of document.getAnimations()) if (a.playState === 'paused' && (a as CSSAnimation).animationName === 'rec-back') a.finish()
      })
      if (discard) expect(await notes()).toBe(previous)
      else await expect.poll(notes).toBe(previous + 1)
      expect(await box.inputValue()).toBe('Next draft')
      await box.fill('')
    }
    expect(await notes()).toBe(previous + 1)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!fingers)('phone, as the app: however a hold ends, everything is back at rest, Send\'s square full and nothing left moving', async () => {
  const { p, at, touch, slide, drop, notes } = await phone()
  try {
    // Every animation in the box once it should have settled, but for the red dot's blink and the
    // live strip's newest bars rising (one every 100ms, as long as it records).
    const moving = () => p.evaluate(() => [...document.querySelectorAll('.composer, .composer *')].flatMap((el) => el.getAnimations().filter((a) => a.playState === 'running' && !/^rec-(blink|rise)/.test((a as CSSAnimation).animationName ?? '')).map((a) => `${el.className} ${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName}`)))
    const atRest = async () => {
      await pageWait(p, 500)
      expect(await moving()).toEqual([])
      // What stands at the box's start, the bin or the +, is its own size.
      expect(await p.locator('.composer :is(.rec-trash, .attach)').evaluateAll((all) => all.map((el) => getComputedStyle(el).scale))).toEqual(['none'])
      const send = p.locator('.composer .mic').first()
      expect(await send.evaluate((el) => [getComputedStyle(el).translate, el.style.getPropertyValue('--rec-shut')])).toEqual(['none', ''])
    }
    // Onto the lock, let go there: locked, Send back on the bar as its full square.
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await slide({ x: at.x, y: at.y - 100 })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    await p.locator('.rec-lock').waitFor({ state: 'detached' })
    await atRest()
    // As drawn: the colour painted on a pixel, however the style writes it.
    const painted = (css: string) => p.evaluate((css) => { const c = document.createElement('canvas').getContext('2d')!; c.fillStyle = css; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data] }, css)
    const accent = await p.evaluate(() => { const i = document.createElement('i'); i.style.background = 'var(--accent)'; document.body.append(i); const c = getComputedStyle(i).backgroundColor; i.remove(); return c })
    expect(await painted(await p.locator('.composer .mic.send').evaluate((el) => getComputedStyle(el).backgroundColor))).toEqual(await painted(accent))
    await p.getByRole('button', { name: 'Discard voice message' }).tap()
    await p.locator('.recording-label').waitFor({ state: 'detached' })
    await atRest()
    // Onto the bin, let go there: nothing recorded, and the + that comes in its place was never drawn larger.
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await drop(false)
    await atRest()
    // Up near the lock and back, let go on the bar: sent, and the mic at rest.
    const before = await notes()
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 600)
    await slide({ x: at.x, y: at.y - 60 }, 4, 1)
    await slide({ x: at.x, y: at.y }, 4, 2)
    await touch('touchEnd')
    await p.locator('.recording-label').waitFor({ state: 'detached' })
    await atRest()
    await expect.poll(notes, { timeout: 30_000 }).toBeGreaterThan(before)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!fingers)('phone, as the app (item 109b): a tap only shows how, a hold of any length never ends in an error, a microphone that fails says so', async () => {
  const { p, touch, notes, errors } = await phone()
  try {
    const before = await notes()
    const quiet = async () => {
      await p.locator('.recording-label').waitFor({ state: 'detached' })
      await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
      await pageWait(p, 800)
      expect(await errors()).toEqual([])
      // Nothing on the screen blames the microphone, or says anything of it at all.
      expect(await p.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.childElementCount === 0 && /Nothing was recorded|still opening|Check the microphone/.test(el.textContent ?? '') && el.checkVisibility() && !el.closest('.rec-live')).length)).toBe(0)
      await expect.poll(() => p.evaluate(() => window.mic.live()), { timeout: 10_000 }).toBe(0)
    }
    // A tap: Discord's hint, in the box's own quiet type, and nothing recorded.
    await tips(p)
    await p.evaluate(() => { const w = window as unknown as { tapAt: number[] }; w.tapAt = []; for (const type of ['pointerdown', 'pointerup']) addEventListener(type, () => w.tapAt.push(performance.now()), { capture: true, once: true }) })
    await Promise.all([touch('touchStart'), touch('touchEnd')])
    await p.getByText('Hold to record, release to send', { exact: true }).waitFor()
    const [down, up] = await p.evaluate(() => (window as unknown as { tapAt: number[] }).tapAt)
    expect(up! - down!).toBeLessThan(300)
    await quiet()

    // A second's hold, let go while the microphone is still opening: nothing, and no word of it.
    await p.evaluate(() => window.mic.hold())
    await touch('touchStart')
    await pageWait(p, 1000)
    await touch('touchEnd')
    await p.evaluate(() => window.mic.open())
    await quiet()

    // A second's hold on a microphone that opened just before the lift, its first sound not yet
    // in: an empty take, dropped without a word.
    await p.evaluate(() => { window.mic.soundless(); window.mic.hold() })
    await touch('touchStart')
    await pageWait(p, 1000)
    await p.evaluate(() => window.mic.open())
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await touch('touchEnd')
    await quiet()
    expect(await notes()).toBe(before)

    // quiet() waited for the previous stream to close. Count the hold from capture
    // starting, or a cold open can turn this into another empty take.
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor({ timeout: 10_000 })
    await pageWait(p, 1200)
    await touch('touchEnd')
    // A provisional Sending row alone is not a recording.
    await expect.poll(() => p.locator('.voice-message .voice-play:enabled').count(), { timeout: 30_000 }).toBe(before + 1)
    expect(await errors()).toEqual([])

    // The microphone refused (asked again once the last one has been let go): said plainly.
    await expect.poll(() => p.evaluate(() => window.mic.live()), { timeout: 10_000 }).toBe(0)
    await p.evaluate(() => window.mic.fail())
    await touch('touchStart')
    await pageWait(p, 500)
    await touch('touchEnd')
    await expect.poll(errors).toEqual([expect.stringMatching(/^Microphone unavailable/)])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!fingers)('phone, as the app: a hold straight after the last take records from the press, on the microphone still open from it', async () => {
  const { p, at, touch, slide, drop } = await phone()
  try {
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 400)
    await drop(false)
    const asked = await p.evaluate(() => window.mic.asked())
    // Half a second after the bin, as he did (film 7.2 to 7.7 s): live in the press's own frame.
    const cut = await film(p)
    await touch('touchStart')
    await frames(p, 4)
    const seen = afterDown(await cut())
    const shown = seen.findIndex((s) => s.bar && s.dot)
    expect(shown).toBeGreaterThanOrEqual(0)
    expect(shown).toBeLessThanOrEqual(1)
    expect(await p.locator('.recording-label').getAttribute('aria-busy')).toBe('false')
    expect(await p.evaluate(() => window.mic.asked())).toBe(asked)
    await slide({ x: at.x, y: at.y - 100 })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    await p.getByRole('button', { name: 'Discard voice message' }).tap()
    // Then let go of for good, a moment after the last take.
    await expect.poll(() => p.evaluate(() => window.mic.live()), { timeout: 10_000 }).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!fingers)('phone, as the app: a sent note is in the chat at once, sending, before its recording has ended or been read; then one playable row and one send, under one nonce', async () => {
  const { p, touch, notes } = await phone()
  try {
    const sends: Array<{ nonce?: string }> = []
    // Sent by the page, or told to the hub as the note goes up; the same one may go both ways.
    p.on('request', (r) => {
      if (r.method() !== 'POST' || !/\/client\/channels\/[^/]+\/messages(\/when-uploaded)?$/.test(new URL(r.url()).pathname)) return
      const said = r.postDataJSON() as { nonce?: string }
      if (!sends.some((s) => s.nonce === said.nonce)) sends.push(said)
    })
    const before = await notes()
    const rows = () => p.evaluate(() => [...document.querySelectorAll('.chat-history .message')].filter((m) => m.querySelector('.voice-message')).map((m) => ({ sending: m.classList.contains('sending'), playable: !(m.querySelector('.voice-play') as HTMLButtonElement | null)?.disabled, src: Boolean(m.querySelector('audio')?.getAttribute('src')) })))
    // The most rows of voice notes in any frame, and whether a row ever played from this device.
    await p.evaluate(() => {
      const w = window as unknown as { most: number; local: boolean }
      w.most = 0; w.local = false
      const tick: number[] = []
      Object.assign(window, { voiceTick: tick })
      const look = () => {
        const path = document.querySelector('.voice-note-label .send-mark.confirmed path')
        if (path) tick.push(parseFloat(getComputedStyle(path).strokeDashoffset))
        const rows = [...document.querySelectorAll('.chat-history .message')].filter((m) => m.querySelector('.voice-message'))
        w.most = Math.max(w.most, rows.length)
        w.local ||= rows.some((m) => m.classList.contains('sending') && Boolean(m.querySelector('audio')?.getAttribute('src')?.startsWith('blob:')))
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.evaluate(() => { window.mic.slowEnd(); window.mic.slowAnalysis() })
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 1500)
    await touch('touchEnd')
    // Released: the row is there in the frames that follow, sending, with nothing to play yet.
    await frames(p, 2)
    expect((await rows()).slice(before)).toEqual([{ sending: true, playable: false, src: false }])
    const labels = p.locator('.chat-history .voice-note-label')
    const label = labels.last()
    expect(await label.locator('.send-mark.pending').count()).toBe(1)
    // Layout width: the pending ring's rotating bounding rectangle changes every frame.
    const width = await label.evaluate(el => el.querySelector('svg')!.clientWidth)
    expect(sends).toEqual([])
    // The recorder hands over its last audio; the note is kept and read; then it plays and goes.
    await p.evaluate(() => window.mic.endNow())
    await pageWait(p, 300)
    expect((await rows()).slice(before)).toEqual([{ sending: true, playable: false, src: false }])
    await p.evaluate(() => window.mic.analyse())
    await expect.poll(async () => (await rows()).length, { timeout: 30_000 }).toBe(before + 1)
    await expect.poll(() => sends.length, { timeout: 30_000 }).toBe(1)
    // The hub's copy takes the row's place: still one row, and one send.
    await expect.poll(() => p.locator('.chat-history .message.sending .voice-message').count(), { timeout: 30_000 }).toBe(0)
    expect(await notes()).toBe(before + 1)
    expect(sends.length).toBe(1)
    expect(sends[0]!.nonce).toMatch(/^\d+$/)
    await label.locator('.send-mark.confirmed').waitFor()
    expect(await label.evaluate(el => el.querySelector('svg')!.clientWidth)).toBe(width)
    await label.locator('.send-mark').waitFor({ state: 'detached' })
    const tick = await p.evaluate(() => (window as unknown as { voiceTick: number[] }).voiceTick)
    expect(tick.some(offset => offset > 0 && offset < 1)).toBe(true)
    expect(tick.at(-1)).toBe(0)
    expect(await label.evaluate(el => el.querySelector('svg')!.clientWidth)).toBe(width)
    // Never two rows of it, and its own recording played in its row before the hub's copy came.
    expect(await p.evaluate(() => { const w = window as unknown as { most: number; local: boolean }; return { most: w.most, local: w.local } })).toEqual({ most: before + 1, local: true })
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!fingers)('phone, as the app (X007): sliding to the bin, Send stays in its place, the timer stays, the bin turns red and the lock goes', async () => {
  const { p, at, touch, slide } = await phone()
  try {
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 350)
    const sendAt = (await p.locator('.composer .mic.send').boundingBox())!
    const b = (await p.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const bin = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    await slide(bin)
    await p.getByText('Release to Cancel', { exact: true }).waitFor()
    const seen = await p.evaluate(() => {
      const q = (s: string) => document.querySelector<HTMLElement>(s)!
      const probe = document.createElement('i')
      probe.style.background = 'var(--danger)'
      document.body.append(probe)
      const danger = getComputedStyle(probe).backgroundColor
      probe.remove()
      return { label: getComputedStyle(q('.recording-label')).opacity, lock: Number(getComputedStyle(q('.rec-lock')).opacity), binRed: getComputedStyle(q('.rec-trash')).backgroundColor === danger }
    })
    const sendNow = (await p.locator('.composer .mic.send').boundingBox())!
    note('bin', { sendMovedX: sendNow.x - sendAt.x, ...seen })
    await snap(p, 'bin')
    expect(Math.abs(sendNow.x - sendAt.x)).toBeLessThan(1)
    expect(seen).toEqual({ label: '1', lock: 0, binRed: true })
    await touch('touchEnd', bin)
    await p.locator('.recording-label').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 120_000)

// Off Send's square (half its 36pt) the finger is rising to the lock: Discord drops the square, the arrow stays.
const RISE = 18

test.skipIf(!fingers)('phone, as the app (X008): lifted towards the lock, Send is drawn whole, never under the line above the box; off its square, the arrow alone, as Discord', async () => {
  const { p, at, touch, slide, drop } = await phone()
  try {
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 350)
    // Send's own colour, as the screen shows it at its middle, at each height on its way up.
    const accent = await p.evaluate(() => { const i = document.createElement('i'); i.style.background = 'var(--accent)'; document.body.append(i); const c = getComputedStyle(i).backgroundColor; i.remove(); const k = document.createElement('canvas').getContext('2d')!; k.fillStyle = c; k.fillRect(0, 0, 1, 1); return [...k.getImageData(0, 0, 1, 1).data].slice(0, 3) })
    const off: number[] = []
    const bare: number[] = []
    for (const up of [8, 16, 24, 32, 40]) {
      await slide({ x: at.x, y: at.y - up }, 2, 2)
      const b = (await p.locator('.composer .mic.send').boundingBox())!
      // A band 4px high across Send's middle, left of its arrow.
      const shot = await p.screenshot({ clip: { x: b.x + 3, y: b.y + b.height / 2 - 2, width: 4, height: 4 } })
      const px = [...(await sharp(shot).removeAlpha().raw().toBuffer()).subarray(0, 3)]
      const d = Math.max(...px.map((v, i) => Math.abs(v - accent[i]!)))
      if (up < RISE) off.push(d)
      else {
        bare.push(d)
        // The arrow itself is still drawn whole, in the muted ink, in its slot.
        expect(await p.locator('.composer .mic.send').evaluate((b) => getComputedStyle(b).backgroundColor)).toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
        expect(await p.locator('.composer .mic.send svg').isVisible()).toBe(true)
      }
    }
    note('lifted send', { accent, off, bare })
    // On its square: drawn in its own colour (a little shading allowed), not the chat's.
    expect(off.every((d) => d <= 24)).toBe(true)
    // Off it: no accent square left behind.
    expect(bare.every((d) => d > 60)).toBe(true)
    await slide({ x: at.x, y: at.y }, 2, 2)
    await drop()
  } finally { await p.context().close() }
}, 120_000)

// The mic held with the keyboard up (in the Simulator, the keyboard went down at the press
// and the mic moved from y 570 to 893 within 0.35 s while the finger stayed at 570; a run on a device
// slid left along the old height, never reached the bin, and SENT). The hold must not move what is held:
// the keyboard stays up for the length of it and the mic stays under the finger; a slide left past the
// line then cancels, and nothing is sent. Here the app's keyboard goes down when the field loses the focus,
// as an iPhone's does.
test.skipIf(!fingers)('phone, as the app, keyboard up: the hold keeps the keyboard and the mic under the finger, and a slide left cancels', async () => {
  const { p, touch, slide, notes } = await phone()
  try {
    const field = p.locator('.composer textarea')
    await field.focus()
    await p.evaluate(() => document.addEventListener('focusout', () => setTimeout(() => {
      if (document.activeElement?.matches('textarea, input, [contenteditable]')) return
      const r = document.documentElement
      r.style.setProperty('--kb-height', '0px'); r.style.setProperty('--kb-cover', '0px'); r.dataset.kb = 'closed'
      dispatchEvent(new Event('vocorum:viewport'))
    }), true))
    await appKeyboard(p, 336)
    const mic = p.getByRole('button', { name: 'Record a voice message' })
    await expect.poll(async () => Math.round((await mic.boundingBox())!.y), { timeout: 5000 }).toBeLessThan(844 - 336)
    await frames(p, 10)
    const box = (await mic.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const count = await notes()
    await touch('touchStart', at)
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 450)
    const held = await p.evaluate(([x, y]) => ({
      focused: document.activeElement?.matches('.composer textarea') ?? false,
      kb: document.documentElement.dataset.kb,
      under: Boolean(document.elementFromPoint(x!, y!)?.closest('.composer .mic')),
    }), [at.x, at.y])
    expect(held).toEqual({ focused: true, kb: 'open', under: true })
    // Left past the line, at the height the finger began.
    await slide({ x: 30, y: at.y })
    await p.getByText('Release to Cancel', { exact: true }).waitFor()
    await touch('touchEnd', { x: 30, y: at.y })
    await p.locator('.recording-label').waitFor({ state: 'detached' })
    await pageWait(p, 600)
    expect(await notes()).toBe(count)
    expect(await field.evaluate((el) => el === document.activeElement)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// Cancel goes by a line measured from where the finger began, whatever the height: a slide left lifted
// beside the bin (over it, under it) cancels, and past the line and up (where the lock also is) it cancels
// too. Slid back right of the line and lifted, it sends.
for (const [name, dy, sends] of [['level with the bin', 0, false], ['50 px over it', -50, false], ['past the line and up the lock\'s way', -100, false]] as const)
  test.skipIf(!fingers)(`phone, as the app: a slide left lifted ${name} cancels, nothing sent`, async () => {
    const { p, at, touch, slide, notes } = await phone()
    try {
      const count = await notes()
      await touch('touchStart')
      await p.locator('.recording-label[aria-busy="false"]').waitFor()
      await pageWait(p, 450)
      const b = (await p.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
      const to = { x: b.x + b.width / 2, y: at.y + dy }
      await slide(to)
      expect(await p.locator('.rec-tip').textContent()).toBe('Release to Cancel')
      await touch('touchEnd', to)
      await p.locator('.recording-label').waitFor({ state: 'detached' })
      await pageWait(p, 600)
      expect(await notes()).toBe(count + (sends ? 1 : 0))
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!fingers)('phone, as the app: slid left past the line, then back, and lifted: it sends', async () => {
  const { p, at, touch, slide, notes } = await phone()
  try {
    const count = await notes()
    await touch('touchStart')
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await pageWait(p, 450)
    await slide({ x: 30, y: at.y })
    await p.getByText('Release to Cancel', { exact: true }).waitFor()
    await slide(at)
    expect(await p.locator('.rec-tip').textContent()).toBe('Release to Send')
    await touch('touchEnd', at)
    await expect.poll(notes, { timeout: 10_000 }).toBe(count + 1)
  } finally { await p.context().close() }
}, 60_000)
