// Holding the mic on a phone, as the iPhone app, with motion on, filmed every animation frame
// (item 109, his film of 12 Dec). Discord shows the recording the moment the mic is grabbed: the
// bar, its red dot and "Release to Send" come with the press, whatever the microphone is doing;
// ours showed "Opening microphone…" and no dot at 0:00 for 1.1 to 2 s on his iPhone (film 61.4 s
// to 62.5 s), while the microphone opened. A flick between the bar and the lock showed the shut
// lock and Send's square half faded on clocks of their own (the "shadow" he saw), and a hold of
// about a second, let go as the microphone was still opening or just after, ended in a red
// "Nothing was recorded. Check the microphone" (item 109b, 17:32): an error on a correct hold,
// blaming a microphone that was only slow. A tap only shows how; a hold of any length ends in a
// note or quietly in nothing; a microphone that really fails still says so.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, ready, shots, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Mic = { hold: () => void; open: () => void; fail: () => void; live: () => number; asked: () => number; slowEnd: () => void; endNow: () => void; slowAnalysis: () => void; analyse: () => void }
type Sample = { t: number; fingerY: number | null; bar: boolean; dot: boolean; tip: string; sendY: number | null; sendFill: number | null; shut: number | null; timer: string }
type Film = { down: number; finger: number | null; samples: Sample[]; on: boolean }
declare global {
  interface Window { mic: Mic; film: Film }
}

// The microphone, held or failed on request: `hold` keeps the next one from opening until `open`
// (an iPhone's takes a second or two), `fail` refuses the next as a denied permission would.
function microphone() {
  let gate: Promise<void> | null = null, open = () => {}, fail: DOMException | null = null, asked = 0
  const streams: MediaStream[] = []
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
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
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    asked++
    if (fail) { const e = fail; fail = null; throw e }
    const wait = gate, stream = await get(constraints)
    streams.push(stream)
    await wait
    return stream
  }
  window.mic = {
    hold: () => { gate = new Promise((done) => { open = () => { gate = null; done() } }) },
    open: () => open(),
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
      addEventListener('pointerdown', (e) => { w.film.down ||= e.timeStamp; w.film.finger = e.clientY }, { capture: true })
      addEventListener('pointermove', (e) => { w.film.finger = e.clientY }, { capture: true, passive: true })
    }
    w.film = { down: 0, finger: null, samples: [], on: true }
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
        shut: shut ? Number(getComputedStyle(shut).opacity) : null,
        timer: bar?.querySelector('.num')?.textContent ?? '',
      })
      if (w.film.on) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return () => p.evaluate(() => { window.film.on = false; return window.film })
}

async function phone() {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  // On his phone the hold moves: its motion is what is measured.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.context().addInitScript(microphone)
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
const afterDown = (film: Film) => film.samples.filter((s) => s.t >= film.down)

test.skipIf(!behaviour)('phone, as the app: the recording shows with the press, red dot and all, whether the microphone is ready or slow; never "Opening microphone"', async () => {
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

test.skipIf(!behaviour)('phone, as the app: a flick up to the lock and back follows the finger every frame, and the shut lock and Send\'s square are never left half faded', async () => {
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
    // What the finger says, frame by frame: Send goes up with it to the lock (72pt), and over the
    // last 24pt the shut lock comes in as Send's square gives way.
    const up = (s: Sample) => Math.min(72, Math.max(0, at.y - s.fingerY!))
    const share = (s: Sample) => Math.min(1, Math.max(0, (up(s) - 48) / 24))
    const off = seen.map((s) => ({ send: Math.abs(-up(s) - s.sendY!), shut: Math.abs(share(s) - (s.shut ?? 0)), fill: Math.abs(1 - share(s) - s.sendFill!) }))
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
    // Back on the bar the lock is open and Send is its full square.
    const last = seen.at(-1)!
    expect([last.shut, last.sendFill]).toEqual([0, 1])
    await drop()
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone, as the app: however a hold ends, everything is back at rest, Send\'s square full and nothing left moving', async () => {
  const { p, at, touch, slide, notes } = await phone()
  try {
    // Every animation in the box once it should have settled, but for the red dot's blink.
    const moving = () => p.evaluate(() => [...document.querySelectorAll('.composer, .composer *')].flatMap((el) => el.getAnimations().filter((a) => a.playState === 'running' && !(a as CSSAnimation).animationName?.startsWith('rec-blink')).map((a) => `${el.className} ${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName}`)))
    const atRest = async () => {
      await pageWait(p, 500)
      expect(await moving()).toEqual([])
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

test.skipIf(!behaviour)('phone, as the app (item 109b): a tap only shows how, a hold of any length never ends in an error, a microphone that fails says so', async () => {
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
    await p.evaluate(() => { const w = window as unknown as { tapAt: number[] }; w.tapAt = []; for (const type of ['pointerdown', 'pointerup']) addEventListener(type, () => w.tapAt.push(Date.now()), { capture: true, once: true }) })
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
    await p.evaluate(() => window.mic.hold())
    await touch('touchStart')
    await pageWait(p, 1000)
    await p.evaluate(() => window.mic.open())
    await p.locator('.recording-label[aria-busy="false"]').waitFor()
    await touch('touchEnd')
    await quiet()
    expect(await notes()).toBe(before)

    // A second's hold on a ready microphone: a note, with its sound.
    await touch('touchStart')
    await pageWait(p, 1200)
    await touch('touchEnd')
    await expect.poll(notes, { timeout: 30_000 }).toBeGreaterThan(before)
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

test.skipIf(!behaviour)('phone, as the app: a hold straight after the last take records from the press, on the microphone still open from it', async () => {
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
    expect(seen.findIndex((s) => s.bar && s.dot)).toBeLessThanOrEqual(1)
    expect(await p.locator('.recording-label').getAttribute('aria-busy')).toBe('false')
    expect(await p.evaluate(() => window.mic.asked())).toBe(asked)
    await slide({ x: at.x, y: at.y - 100 })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    await p.getByRole('button', { name: 'Discard voice message' }).tap()
    // Then let go of for good, a moment after the last take.
    await expect.poll(() => p.evaluate(() => window.mic.live()), { timeout: 10_000 }).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone, as the app: a sent note is in the chat at once, sending, before its recording has ended or been read; then one playable row and one send, under one nonce', async () => {
  const { p, touch, notes } = await phone()
  try {
    const sends: Array<{ nonce?: string }> = []
    p.on('request', (r) => { if (r.method() === 'POST' && /\/client\/channels\/[^/]+\/messages$/.test(new URL(r.url()).pathname)) sends.push(r.postDataJSON() as { nonce?: string }) })
    const before = await notes()
    const rows = () => p.evaluate(() => [...document.querySelectorAll('.chat-history .message')].filter((m) => m.querySelector('.voice-message')).map((m) => ({ sending: m.classList.contains('sending'), playable: !(m.querySelector('.voice-play') as HTMLButtonElement | null)?.disabled, src: Boolean(m.querySelector('audio')?.getAttribute('src')) })))
    // The most rows of voice notes in any frame, and whether a row ever played from this device.
    await p.evaluate(() => {
      const w = window as unknown as { most: number; local: boolean }
      w.most = 0; w.local = false
      const look = () => {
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
    // Never two rows of it, and its own recording played in its row before the hub's copy came.
    expect(await p.evaluate(() => { const w = window as unknown as { most: number; local: boolean }; return { most: w.most, local: w.local } })).toEqual({ most: before + 1, local: true })
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone, as the app (X007): sliding to the bin, Send stays in its place, the timer stays, the bin turns red and the lock goes', async () => {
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
