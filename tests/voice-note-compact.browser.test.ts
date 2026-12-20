// A short sent voice note on a phone, as Discord iPhone draws one (his 12 Dec film: its own 3.8s
// note as 8 bars in a compact pill, dots for silence and speech near the top; web/src/waveform.ts
// phoneBarCount, phoneBarHeight): about 2.1 bars a second, the pill only as long as its bars, a tap
// on them seeking along them. On a computer the pill stays full with as many bars as fit, as
// Discord's desktop.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { barCount, barHeight, phoneBarHeight, waveBars } from '../web/src/waveform.ts'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

const SECS = 3.8
const RATE = 8000
// A beat of silence, speech at Discord's levels, then quieter: one byte per 100ms.
const BYTES = [...Array(9).fill(0), ...Array(23).fill(178), ...Array(6).fill(128)] as number[]
function wav() {
  const data = Float32Array.from({ length: Math.round(SECS * RATE) }, (_, i) => {
    const level = BYTES[Math.min(BYTES.length - 1, Math.floor((i / RATE / SECS) * BYTES.length))]!
    return (level ? 10 ** ((level - 216) / 60) : 0) * Math.SQRT2 * Math.sin((i / RATE) * 2 * Math.PI * 220)
  })
  const b = Buffer.alloc(44 + data.length * 2)
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data.length * 2, 40)
  data.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2))
  return b
}

// The test machine's WebKit closes the page as soon as a voice note's player is drawn, even with
// its file not fetched (as voice-length.browser.test.ts finds): Chromium only.
const runs = behaviour && engine !== 'webkit'
let f: Fold
let note = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'sender')
  const form = new FormData()
  form.append('file', new Blob([wav()], { type: 'audio/wav' }), 'voice-message.wav')
  form.append('voice', '1')
  form.append('durationSecs', String(SECS))
  form.append('waveform', Buffer.from(BYTES).toString('base64'))
  const upload = await owner.json('/client/uploads', { method: 'POST', body: form })
  note = (await owner.json(`/client/channels/${f.demo.thread.id}/messages`, { method: 'POST', json: { attachmentIds: [upload.id], voice: true } })).id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(view: 'phone' | 'desktop') {
  const page = view === 'phone' ? await f.page('phone', {}, { touch: true }) : await f.page('desktop')
  await f.go(page, `#/c/${f.demo.thread.id}`)
  const row = page.locator(`#m-${note}`)
  await row.locator('.voice-message').waitFor()
  await row.scrollIntoViewIfNeeded()
  return { page, row }
}

test.skipIf(!runs)('phone: a short note is a compact pill of about two bars a second, its speech near the top', async () => {
  const { page, row } = await open('phone')
  try {
    const drawn = await row.locator('.voice-wave span').evaluateAll((spans) => spans.map((s) => { const r = s.getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height } }))
    expect(drawn).toHaveLength(8)
    const want = waveBars(BYTES, 8).map(phoneBarHeight)
    drawn.forEach((b, i) => {
      expect(b.w).toBe(2)
      if (i) expect(b.x - drawn[i - 1]!.x).toBe(6)
      expect(Math.abs(b.h - want[i]!)).toBeLessThan(0.5)
    })
    // A dot for the silence, speech near the top (Discord's 19 to 21pt).
    expect(drawn[0]!.h).toBe(2)
    expect(Math.max(...drawn.map((b) => b.h))).toBeGreaterThanOrEqual(19)
    // The pill is as long as its bars: the time 12px after them, the speaker 12px from its end.
    const pill = await row.locator('.voice-message').evaluate((el) => {
      const r = el.getBoundingClientRect(), w = el.querySelector('.voice-wave')!.getBoundingClientRect(), t = el.querySelector('.voice-time')!.getBoundingClientRect(), v = el.querySelector('.voice-volume')!.getBoundingClientRect()
      return { w: r.width, h: r.height, room: el.parentElement!.getBoundingClientRect().width, wave: w.width, gap: t.left - w.right, end: r.right - v.right }
    })
    expect(pill.wave).toBe(8 * 6 - 4)
    expect(pill.gap).toBe(12)
    expect(pill.end).toBe(12)
    expect(pill.h).toBe(48)
    expect(pill.w).toBeLessThan(Math.min(421, pill.room) - 60)
    expect(await row.locator('.voice-time').textContent()).toBe('0:04')
    // A tap three quarters along the bars puts it three quarters in.
    const box = (await row.locator('.voice-wave').boundingBox())!
    await page.touchscreen.tap(box.x + box.width * 0.75, box.y + box.height / 2)
    const at = () => row.locator('audio').evaluate((a) => (a as HTMLAudioElement).currentTime)
    await expect.poll(at).toBeGreaterThan(SECS * 0.75 - 0.3)
    expect(await at()).toBeLessThan(SECS * 0.75 + 0.3)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!runs)('desktop: a short note keeps the full pill and as many bars as fit', async () => {
  const { page, row } = await open('desktop')
  try {
    const width = (await row.locator('.voice-wave').boundingBox())!.width
    const heights = await row.locator('.voice-wave span').evaluateAll((spans) => spans.map((s) => s.getBoundingClientRect().height))
    expect(heights.length).toBe(barCount(width))
    expect(heights.length).toBeGreaterThan(20)
    waveBars(BYTES, heights.length).map(barHeight).forEach((h, i) => expect(Math.abs(heights[i]! - h)).toBeLessThan(0.5))
    expect(Math.round(await row.locator('.voice-message').evaluate((el) => el.getBoundingClientRect().width))).toBe(421)
  } finally { await page.context().close() }
}, 60_000)
