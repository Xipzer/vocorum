// The voice message player's waveform, as Discord's, at desktop and phone sizes: 2px bars at a
// 6px pitch for the width there is, each the mean of the bytes under it and 2px to 24px tall,
// filling as the note plays, and a click, drag or tap on the bars to seek.
//
// WAVE_DIST  another build's web/dist, drawn with the same steps for pairs (checks skipped)
// WAVE_SHOTS a folder for stills: <stage>-<view>-<state>.png
// WAVE_STAGE the stage name in the stills (default: after); "before" sends the waveform the
//            old recorder made of the same audio (a share of its loudest stretch)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit, type TestDevice, vocorumLook } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { barCount, barHeight, phoneBarHeight, phoneBars, waveBars, waveformBytes, waveformOf } from '../web/src/waveform.ts'

const other = process.env['WAVE_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['WAVE_SHOTS']
const stage = process.env['WAVE_STAGE'] ?? 'after'
const checks = !other
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

// The loudness of a 35.2s note recorded in Discord, 256 bytes (tests/waveform.test.ts), turned
// back into a tone whose every stretch is that loud, so the note plays and analyses as it drew.
const DISCORD_WAVEFORM =
  'AAAAbyeMoqyvlK+WbcO8r7iwu0h3bKl/bpmQJVqpum2mc6p9XACdfZuWkWR2nH9VValmmqikCWAApomqrqeFpLO+n6a0q5Cyt12piF9eBnOtBLGcgpCrqpSkqIuxmZMJnZxXnJiFoouAslNEaiC4eJ6rk6SIVCxysZ6ytZO6kwAAQJa0qpZlnomMeqOhtLd7i6WeoZeGkmpFjWB/n8BMtLCvogptfUi3sYmena+VjpaymYR4t4KzlZyep3GRommTio95g6WNmI24f6kss36chYuhacCdmHawbJioqGWdhJ+qeWgAm5iGnHqLppstPwC7o76GkG+bpJqFq5KaiSpUPg=='
const SECS = 35.2
const RATE = 8000
function samples() {
  const levels = waveformBytes(DISCORD_WAVEFORM)
  return Float32Array.from({ length: Math.round(SECS * RATE) }, (_, i) => {
    const level = levels[Math.min(levels.length - 1, Math.floor((i / RATE / SECS) * levels.length))]!
    const rms = level ? 10 ** ((level - 216) / 60) : 0
    return rms * Math.SQRT2 * Math.sin((i / RATE) * 2 * Math.PI * 220)
  })
}
function wav(data: Float32Array) {
  const b = Buffer.alloc(44 + data.length * 2)
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data.length * 2, 40)
  data.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2))
  return b
}
// What the recorder made before: the RMS of each stretch as a share of the loudest one.
function oldWaveform(data: Float32Array) {
  const points = Math.min(256, Math.floor(SECS * 10)), size = Math.floor(data.length / points)
  const rms = Array.from({ length: points }, (_, p) => Math.sqrt(data.subarray(p * size, (p + 1) * size).reduce((s, v) => s + v * v, 0) / size))
  const peak = Math.max(...rms)
  return Uint8Array.from(rms, (v) => Math.round((v / peak) * 255))
}

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let owner: TestDevice
let note = ''
let bytes: number[] = []

beforeAll(async () => {
  if (!ready) return
  if (shots) fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required'] })
  const audio = samples()
  const waveform = stage === 'before' ? oldWaveform(audio) : waveformOf(audio, RATE)
  bytes = [...waveform]
  const form = new FormData()
  form.append('file', new Blob([wav(audio)], { type: 'audio/wav' }), 'voice-message.wav')
  form.append('voice', '1')
  form.append('durationSecs', String(SECS))
  form.append('waveform', Buffer.from(waveform).toString('base64'))
  const upload = await owner.json('/client/uploads', { method: 'POST', body: form })
  note = (await owner.json(`/client/channels/${demo.thread.id}/messages`, { method: 'POST', json: { attachmentIds: [upload.id], voice: true } })).id
}, 90_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

async function open(view: 'desktop' | 'phone') {
  const phone = view === 'phone'
  const ctx = await browser.newContext({ viewport: phone ? { width: 402, height: 874 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 3 : 1, ...(phone && { hasTouch: true, isMobile: true }), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await vocorumLook(ctx)
  const k = owner.cookie!.indexOf('=')
  await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  const row = page.locator(`#m-${note}`)
  await row.locator('.voice-message').waitFor()
  await row.scrollIntoViewIfNeeded()
  return { ctx, page, row }
}

const shoot = async (page: Page, view: string, state: string) => {
  if (!shots) return
  await page.waitForTimeout(200)
  await page.locator(`#m-${note}`).screenshot({ path: path.join(shots, `${stage}-${view}-${state}.png`), animations: 'disabled' })
}
const bars = (page: Page) => page.locator(`#m-${note} .voice-wave span`).evaluateAll((spans) => spans.map((s) => { const r = s.getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height, played: s.classList.contains('played') } }))
const state = (page: Page) => page.locator(`#m-${note}`).evaluate((m) => ({ at: m.querySelector('audio')!.currentTime, paused: m.querySelector('audio')!.paused, time: m.querySelector('.voice-time')!.textContent, played: m.querySelectorAll('.voice-wave span.played').length }))

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready) (`phone ${theme}: a refused first play and late end do not lose replay`, async () => {
  const {ctx,page,row} = await open('phone')
  try {
    await page.evaluate(value => { document.documentElement.dataset['theme'] = value },theme)
    const player = row.locator('audio'), button = row.locator('.voice-play')
    await player.evaluate((el: HTMLAudioElement) => {
      const play = el.play.bind(el)
      el.play = () => { el.play = play; return Promise.reject(new DOMException('Gesture required','NotAllowedError')) }
    })
    const box = page.locator('.composer textarea').first()
    await box.fill('Keep this while listening')
    await button.tap()
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await shoot(page, `phone-${theme}`, 'first-play')
    expect(await button.count()).toBe(1)
    await row.locator('.voice-volume').tap()
    await button.tap()
    await expect.poll(async () => (await state(page)).paused).toBe(false)
    await player.evaluate((el: HTMLAudioElement) => { el.currentTime = 12 })
    await expect.poll(async () => (await state(page)).at).toBeGreaterThanOrEqual(12)
    await player.evaluate((el: HTMLAudioElement) => el.dispatchEvent(new Event('ended')))
    expect((await state(page)).at).toBeGreaterThanOrEqual(12)
    expect(await row.locator('.voice-volume').getAttribute('aria-pressed')).toBe('true')
    expect(await box.inputValue()).toBe('Keep this while listening')
  } finally { await ctx.close() }
})

for (const view of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${view}: the bars are Discord's, fill as the note plays, and a click, drag or tap seeks`, async () => {
    const { ctx, page, row } = await open(view)
    try {
      await shoot(page, view, 'idle')
      const wave = row.locator('.voice-wave')
      const box = (await wave.boundingBox())!
      const drawn = await bars(page)
      if (checks) {
        const n = barCount(box.width)
        expect(n).toBeGreaterThan(20)
        expect(drawn).toHaveLength(n)
        // On a phone in Discord iPhone's heights; this 35s note has more bars a second than fit.
        const want = view === 'phone' ? phoneBars(bytes, n).map(phoneBarHeight) : waveBars(bytes, n).map(barHeight)
        drawn.forEach((b, i) => {
          expect(b.w).toBe(2)
          if (i) expect(b.x - drawn[i - 1]!.x).toBe(6)
          expect(Math.abs(b.h - want[i]!)).toBeLessThan(0.5)
        })
        // Discord's levels, not stretched to the loudest: on a computer speech sits mid-height.
        if (view === 'desktop') expect(Math.max(...drawn.map((b) => b.h))).toBeLessThan(20)
        expect(await row.locator('.voice-time').textContent()).toBe('0:36')
        // Discord's pill: 421 x 48 (or the width there is), round ends, the play disc 32px and 8px
        // in, in the accent; then the bars, the time, a 32 x 16 speed key and the speaker.
        const pill = await row.locator('.voice-message').evaluate((el) => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el)
          const at = (q: string) => { const b = el.querySelector(q)!.getBoundingClientRect(); return { x: Math.round(b.left - r.left), y: Math.round(b.top - r.top), w: Math.round(b.width), h: Math.round(b.height) } }
          const play = getComputedStyle(el.querySelector('.voice-play')!)
          return { w: Math.round(r.width), h: Math.round(r.height), radius: s.borderTopLeftRadius, room: el.parentElement!.getBoundingClientRect().width, play: at('.voice-play'), wave: at('.voice-wave'), speed: at('.voice-speed'), volume: at('.voice-volume'), disc: play.backgroundColor, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), speedText: el.querySelector('.voice-speed')!.textContent }
        })
        expect([pill.w, pill.h, pill.radius]).toEqual([Math.round(Math.min(421, pill.room)), 48, '24px'])
        expect(pill.play).toEqual({ x: 8, y: 8, w: 32, h: 32 })
        expect(pill.wave.x).toBe(52)
        expect([pill.speed.w, pill.speed.h, pill.speedText]).toEqual([32, 16, '1X'])
        expect(pill.w - (pill.volume.x + pill.volume.w)).toBe(12)
        expect(pill.disc).not.toBe('rgba(0, 0, 0, 0)')
        // The colours are the theme's: Vocorum's own tokens, and Discord's measured ones under Dark.
        const paint = () => row.locator('.voice-message').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).boxShadow, getComputedStyle(el.querySelector('.voice-play')!).backgroundColor, getComputedStyle(el.querySelector('.voice-speed')!).backgroundColor])
        const vocorum = await paint()
        expect(vocorum[2]).toBe('rgb(0, 210, 255)')
        await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
        expect(await paint()).toEqual(['rgb(41, 41, 45)', 'rgb(54, 54, 59) 0px 0px 0px 1px inset', 'rgb(88, 101, 242)', 'rgb(54, 54, 59)'])
        await shoot(page, view, 'idle-dark')
        await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
        expect(await paint()).toEqual(vocorum)
        // The speaker mutes the note and says so.
        await row.getByRole('button', { name: 'Mute voice note' }).click()
        expect(await row.locator('audio').evaluate((a) => (a as HTMLAudioElement).muted)).toBe(true)
        await row.getByRole('button', { name: 'Unmute voice note' }).click()
        expect(await row.locator('audio').evaluate((a) => (a as HTMLAudioElement).muted)).toBe(false)
      }

      // Playing: the bars fill and the clock counts down.
      await row.getByRole('button', { name: 'Play voice note' }).click()
      await page.waitForFunction((id) => (document.querySelector(`#m-${id} audio`) as HTMLAudioElement).currentTime > 1.2, note)
      const first = await state(page)
      await page.waitForFunction(([id, at]) => (document.querySelector(`#m-${id} audio`) as HTMLAudioElement).currentTime > (at as number) + 1.2, [note, first.at] as const)
      const later = await state(page)
      await shoot(page, view, 'playing')
      if (checks) {
        expect(first.played).toBeGreaterThan(0)
        expect(later.played).toBeGreaterThanOrEqual(first.played)
        expect(later.time).not.toBe('0:36')
        const secs = (clock: string | null) => Number(clock!.split(':')[0]) * 60 + Number(clock!.split(':')[1])
        expect(secs(later.time)).toBeLessThan(secs(first.time))
        expect(secs(first.time)).toBeLessThan(36)
      }
      await row.getByRole('button', { name: 'Pause voice note' }).click()

      // Seeking: a click on a desktop, a tap on a phone, then a drag.
      const at = (fraction: number) => ({ x: box.x + box.width * fraction, y: box.y + box.height / 2 })
      if (view === 'phone') await page.touchscreen.tap(at(0.75).x, at(0.75).y)
      else await page.mouse.click(at(0.75).x, at(0.75).y)
      await page.waitForTimeout(300)
      const clicked = await state(page)
      await shoot(page, view, 'seek')
      if (checks) {
        expect(Math.abs(clicked.at - SECS * 0.75)).toBeLessThan(0.6)
        expect(Math.abs(clicked.played - drawn.length * 0.75)).toBeLessThanOrEqual(1)
        expect(clicked.time).toBe('0:09')
        expect(clicked.paused).toBe(true)
      }
      if (view === 'desktop') {
        await page.mouse.move(at(0.2).x, at(0.2).y)
        await page.mouse.down()
        await page.mouse.move(at(0.35).x, at(0.35).y, { steps: 4 })
        await page.mouse.move(at(0.5).x, at(0.5).y, { steps: 4 })
        await page.mouse.up()
        await page.waitForTimeout(300)
        const dragged = await state(page)
        if (checks) {
          expect(Math.abs(dragged.at - SECS * 0.5)).toBeLessThan(0.6)
          expect(Math.abs(dragged.played - drawn.length * 0.5)).toBeLessThanOrEqual(1)
        }
        // And from the keyboard: five seconds a press.
        if (checks) {
          await wave.focus()
          await page.keyboard.press('ArrowRight')
          await expect.poll(async () => Math.round((await state(page)).at)).toBe(Math.round(dragged.at + 5))
        }
      }
      // Played from where it was put.
      if (checks) {
        const from = (await state(page)).at
        await row.getByRole('button', { name: 'Play voice note' }).click()
        await page.waitForFunction(([id, a]) => (document.querySelector(`#m-${id} audio`) as HTMLAudioElement).currentTime > (a as number) + 0.3, [note, from] as const)
        expect((await state(page)).at).toBeGreaterThan(from)
        // Both controls operate the same recording, including after a seek.
        const dock = page.getByRole('group', { name: 'Voice note playback' })
        await dock.getByRole('button', { name: 'Pause playback' }).click()
        await expect.poll(async () => (await state(page)).paused).toBe(true)
        const pausedAt = (await state(page)).at
        await dock.getByRole('button', { name: 'Resume playback' }).click()
        await expect.poll(async () => (await state(page)).at).toBeGreaterThan(pausedAt)
        await dock.getByRole('button', { name: 'Close player' }).click()
        await dock.waitFor({ state: 'detached' })
        expect((await state(page)).paused).toBe(true)
      }
    } finally {
      await ctx.close()
    }
  }, 120_000)
}

test.skipIf(!ready)('a note still on its way after Play turns a ring in its button, until it sounds', async () => {
  const { ctx, page, row } = await open('phone')
  try {
    let come!: () => void
    const held = new Promise<void>((r) => { come = r })
    await page.route(/\/attachments\//, async (r) => { await held; await r.continue().catch(() => {}) })
    const button = row.locator('.voice-play'), before = await button.boundingBox()
    await button.tap()
    await expect.poll(() => button.getAttribute('aria-busy')).toBe('true')
    expect(await button.locator('.send-mark.pending').count()).toBe(1)
    expect(await button.boundingBox()).toEqual(before)
    come()
    await expect.poll(() => button.getAttribute('aria-busy')).toBeNull()
    expect(await button.locator('.send-mark').count()).toBe(0)
    await button.tap()
    await expect.poll(async () => (await state(page)).paused).toBe(true)
    await expect.poll(() => button.getAttribute('aria-label')).toBe('Play voice note')
  } finally { await ctx.close() }
}, 60_000)
