// A sound file has the app's own player (AudioPlayer.tsx), in its message and in the Workspace: a press and the
// arrow keys on its line, the voice note's speeds, one sound at a time, and a word with Download for what cannot play.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { startFold, type Fold } from './fold-kit.ts'

const webkit = process.env['FOLD_ENGINE'] === 'webkit'
let f: Fold, first = '', second = '', broken = '', m4a = ''

// A quiet tone of `seconds`, 8000 samples a second.
function tone(seconds: number) {
  const n = seconds * 8000, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 900), 44 + i * 2)
  return b
}
const send = async (content: string, name: string, data: Buffer) => (await f.demo.website.send({ content, files: [new AttachmentBuilder(data, { name })] })).id
beforeAll(async () => {
  f = await startFold({ motion: true })
  first = await send('The intro.', 'intro.wav', tone(60))
  second = await send('The outro.', 'outro.wav', tone(83))
  broken = await send('This one is cut off.', 'cut.wav', Buffer.from('not a sound'))
  // discord.js calls every M4A video/mp4, by its first bytes.
  m4a = await send('', 'episode.m4a', Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from('ftypM4A '), Buffer.alloc(16)]))
}, 90_000)
afterAll(async () => { await f?.stop() })

const player = (p: Page, id: string) => p.locator(`#m-${id} .audio-player`)
const sound = (p: Page, id: string) => player(p, id).locator('audio').evaluate((a: HTMLAudioElement) => ({ at: Math.round(a.currentTime), paused: a.paused, rate: a.playbackRate, muted: a.muted }))

// This machine's WebKit cannot open a sound: its page is asked for the look and the refusal only.
test.skipIf(webkit)('played, moved along by a press and by keys, faster, quiet, and only one at a time', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const one = player(p, first), two = player(p, second), line = one.getByRole('slider', { name: 'Position' })
  await expect.poll(() => one.locator('.voice-time').innerText()).toBe('1:00')
  await expect.poll(() => two.locator('.voice-time').innerText()).toBe('1:23')
  await one.getByRole('button', { name: 'Play', exact: true }).click()
  await one.getByRole('button', { name: 'Pause' }).waitFor()
  const r = (await line.boundingBox())!
  await line.click({ position: { x: r.width / 2, y: r.height / 2 } })
  await expect.poll(async () => (await sound(p, first)).at).toBeGreaterThanOrEqual(30)
  expect((await sound(p, first)).paused).toBe(false)
  // The line is filled as far as it has played.
  await expect.poll(() => line.locator('i').evaluate((i) => i.getBoundingClientRect().width / i.parentElement!.getBoundingClientRect().width)).toBeGreaterThan(0.49)
  await one.getByRole('button', { name: 'Playback speed' }).click()
  await one.getByRole('button', { name: 'Mute' }).click()
  expect(await sound(p, first)).toMatchObject({ rate: 1.5, muted: true })
  // The keys: Space stops it, Home, the arrows, End.
  await line.focus()
  await p.keyboard.press(' ')
  await expect.poll(async () => (await sound(p, first)).paused).toBe(true)
  await p.keyboard.press('Home')
  await p.keyboard.press('ArrowRight')
  await p.keyboard.press('ArrowRight')
  await p.keyboard.press('ArrowLeft')
  expect((await sound(p, first)).at).toBe(5)
  expect(await line.getAttribute('aria-valuetext')).toBe('0:05 of 1:00')
  await p.keyboard.press(' ')
  await expect.poll(async () => (await sound(p, first)).paused).toBe(false)
  // Another one started: the first stops where it is.
  await two.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => [(await sound(p, first)).paused, (await sound(p, second)).paused]).toEqual([true, false])
  await one.getByRole('button', { name: 'Play', exact: true }).waitFor()
  // At its end it stands at the start again.
  await two.getByRole('slider').focus()
  await p.keyboard.press('End')
  await two.getByRole('button', { name: 'Play', exact: true }).waitFor()
  await expect.poll(() => two.locator('.voice-time').innerText()).toBe('1:23')
  await p.context().close()
}, 90_000)

test.skipIf(webkit)('a finger finds each part of the player, and none lies over its neighbour', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const one = player(p, first)
  await one.waitFor()
  await one.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  const reach = await one.evaluate((el) => ['.voice-play', '.audio-rail', '.voice-speed', '.voice-volume'].map((name) => {
    const e = el.querySelector(name)!, r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
    const far = (dx: number, dy: number) => { let n = 0; while (n < 400) { const at = document.elementFromPoint(x + dx * n, y + dy * n); if (at !== e && !e.contains(at)) break; n++ } return n }
    return { name, wide: far(1, 0) + far(-1, 0) - 1, high: far(0, 1) + far(0, -1) - 1 }
  }))
  for (const part of reach) expect(Math.min(part.wide, part.high), JSON.stringify(part)).toBeGreaterThanOrEqual(40)
  await p.context().close()
}, 60_000)

test.skipIf(webkit)('one still on its way after Play turns a ring in its button, until it sounds', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  let come!: () => void
  const held = new Promise<void>((r) => { come = r })
  await p.route(/intro\.wav/, async (r) => { await held; await r.continue().catch(() => {}) })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const button = player(p, first).locator('.voice-play')
  await button.click()
  await expect.poll(() => button.getAttribute('aria-busy')).toBe('true')
  expect(await button.locator('.send-mark.pending').count()).toBe(1)
  come()
  await expect.poll(() => button.getAttribute('aria-busy')).toBeNull()
  await p.context().close()
}, 60_000)

test.skipIf(webkit)('one he has just sent plays from its own file, and goes on from the hub when that is gone', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'mine.wav', mimeType: 'audio/wav', buffer: tone(30) })
  await p.locator('.composer textarea').first().fill('My own sound')
  await p.keyboard.press('Enter')
  const row = p.locator('.chat .message:not(.local)').filter({ hasText: 'My own sound' }), audio = row.locator('audio'), button = row.locator('.voice-play')
  await expect.poll(() => audio.getAttribute('src'), { timeout: 15_000 }).toMatch(/^blob:/)
  // Its upload's line has closed: the row stands still under the press.
  await expect.poll(() => row.locator('.upload-state').count()).toBe(0)
  await button.click()
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(0)
  await audio.dispatchEvent('error')
  await expect.poll(() => audio.getAttribute('src')).toMatch(/^\/attachments\//)
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > 0)).toBe(true)
  await p.context().close()
}, 60_000)

test.skipIf(webkit)('the Workspace has the same player, and keeps the place', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'light' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator(`#m-${first} .file-link`).click()
  const there = p.locator('.look-audio .audio-player')
  await expect.poll(() => there.locator('.voice-time').innerText()).toBe('1:00')
  await there.getByRole('slider').focus()
  for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowRight')
  await expect.poll(() => there.locator('.voice-time').innerText()).toBe('0:40')
  if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/sound-1440.png` })
  await p.locator(`#m-${second} .file-link`).click()
  await expect.poll(() => there.locator('.voice-time').innerText()).toBe('1:23')
  await p.locator(`#m-${first} .file-link`).click()
  await expect.poll(() => there.locator('.voice-time').innerText()).toBe('0:40')
  await p.context().close()
}, 60_000)

test('a phone: its parts fit the message, and a file that cannot play says so, with Download', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  if (webkit) await p.addInitScript(() => {
    // No sound is opened: the broken one says it cannot be, the others wait.
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set(this: HTMLElement, v: string) { if (v.includes('cut')) setTimeout(() => this.dispatchEvent(new Event('error')), 100) } })
    const set = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (k, v) { if (k === 'src' && this instanceof HTMLMediaElement) this.src = v; else set.call(this, k, v) }
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const word = p.locator(`#m-${broken} .voice-unavailable`)
  await word.waitFor()
  expect(await word.innerText()).toBe('Could not play this file here. Download')
  expect(await word.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('cut.wav')
  const [box, line, ends] = await player(p, second).evaluate((el) => {
    const w = (e: Element) => e.getBoundingClientRect()
    return [w(el.closest('.file-box')!).right, w(el.querySelector('.audio-rail')!).width, w(el.querySelector('.voice-volume')!).right]
  })
  expect(line).toBeGreaterThan(80)
  expect(ends).toBeLessThanOrEqual(box!)
  if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/sound-390-${webkit ? 'webkit' : 'chromium'}.png` })
  await p.context().close()
}, 60_000)

test('an M4A sent by a bot is a sound: the sound card in the chat, the Workspace and the list, never a video', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  // Which card it is, not whether this engine can play it.
  await p.addInitScript(() => { Object.defineProperty(HTMLMediaElement.prototype, 'src', { set() {} }); const set = Element.prototype.setAttribute; Element.prototype.setAttribute = function (k, v) { if (!(k === 'src' && this instanceof HTMLMediaElement)) set.call(this, k, v) } })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await player(p, m4a).waitFor()
  expect(await p.locator(`#m-${m4a} video`).count()).toBe(0)
  await p.locator(`#m-${m4a} .file-link`).click()
  await p.locator('.look-audio .audio-player').waitFor()
  if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/m4a-1440-${webkit ? 'webkit' : 'chromium'}.png` })
  await p.context().close()
}, 60_000)
