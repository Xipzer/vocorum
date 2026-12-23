// No hub, input device or external media. Every request, including playback, stays in the fixture.
import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Browser, type Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chrome } from './fixture-kit.ts'
import { summary } from '../web/src/text.ts'
import { waveformOf } from '../web/src/waveform.ts'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['VOICE_ORIGIN_SHOTS']
const ready = chrome && fs.existsSync(path.join(dist, 'index.html'))
let browser: Browser
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath: chrome, args: ['--mute-audio'] }) })
afterAll(async () => browser?.close())

const text = 'A short line.\n' + 'A quiet stretch, then a louder stretch. '.repeat(68) + '\nLast word.'
const voice = 1 << 13
const viewer = { id: '2', username: 'Reader' }
const state = { device: { id: '1', name: 'Fixture' }, features: ['delivery-state'], me: viewer, bot: { id: '3' }, guild: { id: '4', name: 'Workshop' },
  channels: [{ id: '5', guild_id: '4', name: 'notes', type: 0, position: 0 }], threads: [], commands: [], users: [viewer], read: {}, favourites: [], machines: [] }
const accepted = { state: 'accepted', machine: 'Workshop', revision: 1, at: Date.now() }
const note = (id: string, data: object) => ({ id, channel_id: '5', author: viewer, timestamp: new Date().toISOString(), type: 0, content: '', flags: voice, attachments: [], embeds: [], mentions: [], ...data })

// Signed-shaped local paths, identical names, distinct bytes. The quiet half swaps ends.
function clip(id: string, seconds: number, firstLoud: boolean) {
  const rate = 8000, size = rate * seconds
  const body = Buffer.alloc(44 + 2 * size)
  body.write('RIFF'); body.writeUInt32LE(body.length - 8, 4); body.write('WAVEfmt ', 8); body.writeUInt32LE(16, 16)
  body.writeUInt16LE(1, 20); body.writeUInt16LE(1, 22); body.writeUInt32LE(rate, 24); body.writeUInt32LE(rate * 2, 28)
  body.writeUInt16LE(2, 32); body.writeUInt16LE(16, 34); body.write('data', 36); body.writeUInt32LE(body.length - 44, 40)
  const samples = new Float32Array(size)
  for (let i = 0; i < size; i++) {
    const high = (i < size / 2) === firstLoud
    const level = (high ? 9500 : 55) * (Math.floor(i / rate / 7) % 2 ? 1 : 0.45)
    const sample = Math.round(level * Math.sin(i * 2 * Math.PI * 225 / rate))
    body.writeInt16LE(sample, 44 + 2 * i)
    samples[i] = sample / 32768
  }
  const file = { id, filename: 'note.wav', url: `/attachments/${id}/note.wav?ex=12&hm=ab`, size: body.length, content_type: 'audio/wav', duration_secs: seconds }
  return { file, body, waveform: Buffer.from(waveformOf(samples, rate)).toString('base64') }
}
const a = clip('71', 182, false), b = clip('72', 214, true)
const proxy = { origin: 'discord', voice_note: { attachment_id: a.file.id, duration_secs: 182 }, content: text }
const levels = (row: Locator) => row.locator('.voice-wave span').evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().height))
const spread = (heights: number[]) => Math.max(...heights) - Math.min(...heights)

test('a quote never borrows the clock of a different recording', () => {
  const quoted = { content: '', flags: voice, attachments: [b.file], voice_note: { duration_secs: 182 } }
  expect(summary(quoted)).toBe('Voice message, 3:02')
  expect(summary({ ...quoted, flags: 0 })).toBe('Audio')
})

for (const theme of ['vocorum', 'dark']) for (const width of [320, 1280]) {
  const label = `${theme}-${width}`
  async function open(rows: ReturnType<typeof note>[]) {
    const p = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 320, isMobile: width === 320, serviceWorkers: 'block', reducedMotion: 'reduce' })
    p.setDefaultTimeout(4000)
    await p.addInitScript(t => localStorage.setItem('theme', t), theme)
    const media: string[] = [], errors: string[] = []
    p.on('pageerror', error => errors.push(error.message))
    let edit: (id: string, data: object) => void
    await p.routeWebSocket('**/*', ws => {
      edit = (id, data) => ws.send(JSON.stringify({ t: 'MESSAGE_UPDATE', d: { ...rows.find(r => r.id === id), ...data } }))
      ws.send(JSON.stringify({ t: 'HELLO', d: {} }))
    })
    await p.route('**/*', r => {
      const url = new URL(r.request().url()), key = url.pathname
      if (url.origin !== 'https://fixture.invalid' || key.endsWith('/messages') && r.request().method() !== 'GET') {
        errors.push(key); return r.abort()
      }
      if (key.startsWith('/attachments/')) {
        media.push(key + url.search)
        const track = [a, b].find(c => c.file.url === key + url.search)
        if (!track) return r.fulfill({ status: 404 })
        const start = /^bytes=(\d+)-/.exec(r.request().headers()['range'] ?? '')
        const length = track.body.length
        if (start) return r.fulfill({ status: 206, contentType: 'audio/wav', body: track.body.subarray(Number(start[1])),
          headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start[1]}-${length - 1}/${length}` } })
        return r.fulfill({ contentType: 'audio/wav', body: track.body })
      }
      if (!key.startsWith('/client/')) {
        const file = path.join(dist, key === '/' ? 'index.html' : key)
        return fs.existsSync(file) ? r.fulfill({ path: file }) : r.abort()
      }
      return r.fulfill({ json: key === '/client/state' ? state : key.endsWith('/messages') ? { messages: rows, hasMore: false }
        : { signedIn: true, sessions: [], machines: [], schedules: [], bookmarks: [], requests: [], services: [] } })
    })
    const row = (id: string) => p.locator(`#m-${id}`)
    const save = async (stage: string, data: object) => {
      if (!shots) return
      const target = path.join(shots, `${stage}-${label}`)
      await p.screenshot({ path: `${target}.png` })
      fs.writeFileSync(`${target}.json`, JSON.stringify({ ...data, media, errors }))
    }
    await p.goto('https://fixture.invalid/#/c/5')
    await row(rows.at(-1)!.id).waitFor()
    await p.evaluate(() => document.fonts.ready.then(() => {}))
    return { p, row, media, errors, save, edit: edit! }
  }

  test.skipIf(!ready)(`both origins retain the same voice, transcript and actual receipt ${label}`, async () => {
    const track = { ...a.file, waveform: a.waveform }
    const { p, row, save, errors, media, edit } = await open([
      note('101', { ...proxy, attachments: [track] }), note('102', { attachments: [track], inbox: accepted }),
    ])
    try {
      const mirrored = row('101'), native = row('102')
      const offset = async (r: Locator) => r.evaluate(el => el.querySelector('.voice-message')!.getBoundingClientRect().top - el.querySelector('.voice-note-label')!.getBoundingClientRect().bottom)
      const heights = await levels(mirrored), gap = await offset(mirrored)
      await save('pair', { gap, heights, native: await levels(native) })
      expect(heights).toEqual(await levels(native))
      expect(spread(heights)).toBeGreaterThan(6)
      expect(await mirrored.locator('.voice-time').textContent()).toBe('3:02')
      expect(await mirrored.locator('.send-waiting').count()).toBe(0)
      expect(await native.locator('.send-waiting').textContent()).toBe('Received by Workshop')
      expect(media).toEqual([])
      expect.soft(gap).toBeLessThan(12)
      const disclosure = mirrored.getByText('Transcript', { exact: true })
      expect(await disclosure.count()).toBe(1)
      const audio = mirrored.locator('audio'), original = await audio.elementHandle()
      await mirrored.locator('.voice-volume').click(); await mirrored.locator('.voice-speed').click()
      await mirrored.locator('.voice-play').click()
      await mirrored.getByRole('button', { name: 'Pause voice note' }).waitFor()
      await disclosure.press('Enter')
      const words = mirrored.locator('.voice-transcript')
      await words.waitFor()
      expect(await words.textContent()).toBe(text)
      // It folds as the chat's other folds: their chevron, turned while it is open, and no triangle of the browser's.
      const turn = () => mirrored.locator('.voice-words > summary').evaluate(el => ({ marker: getComputedStyle(el).listStyleType, turned: el.querySelector('svg') && new DOMMatrix(getComputedStyle(el.querySelector('svg')!).transform).b }))
      await expect.poll(turn).toEqual({ marker: 'none', turned: 1 })
      await save('expanded', { characters: text.length })
      await disclosure.press('Space')
      await words.waitFor({ state: 'hidden' })
      await expect.poll(turn).toEqual({ marker: 'none', turned: 0 })
      edit('101', { content: 'Replacement\n' + text })
      await disclosure.click()
      await expect.poll(() => words.textContent()).toBe('Replacement\n' + text)
      expect(await audio.evaluate((el: HTMLAudioElement, prev) => el === prev && el.muted && el.playbackRate === 1.5 && !el.paused, original)).toBe(true)
      expect([...new Set(media)]).toEqual([a.file.url])
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`missing levels recover from the playing original alone ${label}`, async () => {
    const { p, row, save, errors, media } = await open([note('101', { ...proxy, content: '', attachments: [a.file] }),
      note('102', { attachments: [{ ...b.file, waveform: 'bad!' }], inbox: accepted })])
    try {
      expect(media).toEqual([])
      await save('empty', { proxy: await levels(row('101')), native: await levels(row('102')) })
      for (const [id, track, rising] of [['101', a, true], ['102', b, false]] as const) {
        const r = row(id), audio = r.locator('audio')
        expect(await r.locator('.voice-time').textContent()).toBe(rising ? '3:02' : '3:34')
        expect.soft(await levels(r)).toEqual([])
        await r.locator('.voice-play').click()
        await r.getByRole('button', { name: 'Pause voice note' }).waitFor()
        await expect.poll(async () => spread(await levels(r)), { timeout: 3000 }).toBeGreaterThan(6)
        const heights = await levels(r)
        expect(heights[0]! < heights.at(-1)!).toBe(rising)
        expect(await audio.getAttribute('src')).toBe(track.file.url)
        await r.locator('.voice-wave').press('ArrowRight')
        await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(4)
        await save(`played-${id}`, { heights })
      }
      expect([...new Set(media)]).toEqual([a.file.url, b.file.url])
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`a late decode cannot paint another original, or invent variation in silence ${label}`, async () => {
    const { p, row, media, errors, edit, save } = await open([note('101', { ...proxy, content: '', attachments: [a.file] })])
    try {
      const r = row('101')
      await p.evaluate(() => {
        const decode = OfflineAudioContext.prototype.decodeAudioData
        OfflineAudioContext.prototype.decodeAudioData = async function (bytes: ArrayBuffer) {
          const sound = await decode.call(this, bytes)
          document.body.dataset.decoded = 'held'
          await new Promise<void>(resolve => window.addEventListener('release-audio', () => resolve(), { once: true }))
          return sound
        }
      })
      await r.locator('.voice-play').click()
      await p.locator('body[data-decoded=held]').waitFor()
      const prior = await r.locator('audio').elementHandle()
      edit('101', { voice_note: { attachment_id: '72' }, attachments: [{ ...b.file, waveform: 'AAAA' }], content: 'A new recording.' })
      await r.getByText('A new recording.').waitFor()
      await p.evaluate(() => window.dispatchEvent(new Event('release-audio')))
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await prior!.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true)
      expect(await r.locator('audio').getAttribute('src')).toBe(b.file.url)
      expect(await r.locator('.voice-time').textContent()).toBe('3:34')
      // Silence is one even height: a 2px dot on a computer, Discord iPhone's 3pt least bar on a phone (waveform.ts phoneBarHeight).
      expect([...new Set(await levels(r))]).toEqual([width === 320 ? 3 : 2])
      expect([...new Set(media)]).toEqual([a.file.url])
      await save('replacement', { heights: await levels(r) })
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`only explicit voice evidence, no substitute recording ${label}`, async () => {
    const words = 'Typed or spoken', missing = { ...a.file, waveform: a.waveform, missing: true, url: '' }
    const { p, row, media, errors, save } = await open([
      note('101', { ...proxy, flags: 0, content: words, attachments: [missing] }),
      note('102', { ...proxy, content: words, attachments: [b.file] }),
      note('103', { ...proxy, content: words, attachments: [{ ...a.file, url: 'https://example.invalid/note.wav' }] }),
      note('104', { ...proxy, content: words, attachments: [missing] }),
      note('105', { ...proxy, content: words, voice_note: { duration_secs: 182 }, attachments: [] }),
      note('106', { ...proxy, content: words, attachments: [a.file, a.file] }),
      note('107', { ...proxy, voice_note: {}, attachments: [a.file] }),
    ])
    try {
      await save('unavailable', { statuses: await p.locator('.message-body [role=status]').allTextContents() })
      expect.soft(await row('101').locator('.missing-note').innerText()).toContain('Audio no longer available')
      expect(await row('101').locator('.voice-note-label').count()).toBe(0)
      for (const id of ['102', '103', '104', '105', '106']) {
        expect(await row(id).getByText('Voice note', { exact: true }).count()).toBe(1)
        expect(await row(id).getByText(words, { exact: true }).isVisible()).toBe(true)
        expect.soft(await row(id).getByText('Recording unavailable').count(), id).toBe(1)
      }
      expect.soft(await p.locator('.message-body audio').count()).toBe(0)
      expect(await row('107').locator('.voice-transcript').textContent()).toBe(text)
      expect(await row('107').locator('details').count()).toBe(0)
      expect(media).toEqual([])
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })
}
