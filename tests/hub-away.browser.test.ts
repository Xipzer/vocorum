// The hub restarts for an update and is away for a few seconds: its requests fail and the event
// socket closes until it is back. What failed to load in that gap loads again once it is back (a
// picture, a video, a voice note's player), and what he did in it (archive, unpin, Stop the run)
// waits for the hub and happens, or says plainly that it did not (hub-away.ts).
//
// The gap, as the page meets it: every request to the hub fails at once and the event socket is
// cut and held closed; then both come back and the socket says hello again.

import { execFileSync } from 'node:child_process'
import zlib from 'node:zlib'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { pairedDevice, waitFor } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (ready) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// A plain PNG in one colour.
function png(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set([40, 110, 170], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
// Two seconds of a quiet tone, as a voice note.
function wav() {
  const rate = 8000, n = rate * 2, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((i / rate) * 2 * Math.PI * 220)), 44 + i * 2)
  return b
}
function webm(): Buffer | null {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '1', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch {
    return null
  }
}

// A window on `hash` whose hub can go away and come back (hub-gap.ts).
async function open(hash: string, size: Parameters<Fold['page']>[0] = 'desktop', options: Parameters<Fold['page']>[2] = {}) {
  const p = await f.page(size, {}, options)
  const { away, back, hellos } = await hubGap(f, p, options.ios)
  await f.go(p, hash)
  await waitFor(() => hellos() > 0)
  return { p, away, back }
}

const shows = (p: Page, id: string) => p.locator(`#m-${id} .media-cell img`).evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0).catch(() => false)

test.skipIf(!behaviour)('a picture that failed to load while the hub was away shows once it is back (desktop)', async () => {
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  // The message arrives, and the hub goes before its picture is fetched.
  await p.route('**/attachments/**', (r) => r.abort())
  const sent = await f.demo.website.send({ files: [new AttachmentBuilder(png(240, 160), { name: 'gap.png' })] })
  await p.locator(`#m-${sent.id} .media-cell.failed`).waitFor()
  await away()
  await p.unroute('**/attachments/**')
  await p.waitForTimeout(500)
  await back()
  await expect.poll(() => shows(p, sent.id)).toBe(true)
  expect(await p.locator(`#m-${sent.id} .media-cell.failed`).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a picture that failed to load while the hub was away shows once it is back (iPhone app)', async () => {
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`, 'phone', { touch: true, ios: true })
  await p.route('**/attachments/**', (r) => r.abort())
  const sent = await f.demo.website.send({ files: [new AttachmentBuilder(png(200, 120), { name: 'gap-phone.png' })] })
  await p.locator(`#m-${sent.id} .media-cell.failed`).waitFor()
  await away()
  await p.unroute('**/attachments/**')
  await back()
  await expect.poll(() => shows(p, sent.id)).toBe(true)
  await p.context().close()
}, 60_000)

const clip = webm()
test.skipIf(!behaviour || !clip)('a video that failed to load while the hub was away loads once it is back (desktop)', async () => {
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  await p.route('**/attachments/**', (r) => r.abort())
  const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'gap.webm' })] })
  const video = p.locator(`#m-${sent.id} video`)
  // Waiting recordings show only a poster. Ask for playback while the hub is away.
  await expect.poll(() => video.getAttribute('src')).toBeTruthy()
  await video.evaluate(el => (el as HTMLVideoElement).play().catch(() => {}))
  await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).error !== null).catch(() => false)).toBe(true)
  await away()
  await p.unroute('**/attachments/**')
  await back()
  await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).error === null && (v as HTMLVideoElement).readyState >= 1)).toBe(true)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a voice note that would not play while the hub was away offers to play again once it is back, and plays (desktop)', async () => {
  const owner = await pairedDevice(f.hub, 'voice-poster')
  const form = new FormData()
  form.append('file', new Blob([wav()], { type: 'audio/wav' }), 'voice-message.wav')
  form.append('voice', '1')
  form.append('durationSecs', '2')
  form.append('waveform', Buffer.alloc(64, 128).toString('base64'))
  const upload = await owner.json('/client/uploads', { method: 'POST', body: form })
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  const note = (await owner.json(`/client/channels/${f.demo.website.id}/messages`, { method: 'POST', json: { attachmentIds: [upload.id], voice: true } })).id as string
  const row = p.locator(`#m-${note}`)
  await row.locator('.voice-message').waitFor()
  // He taps play while the hub is away.
  await away()
  await row.getByRole('button', { name: 'Play voice note' }).click()
  await row.getByText('This voice note is not on this device yet.').waitFor()
  await back()
  await row.getByRole('button', { name: 'Play voice note' }).waitFor()
  await row.getByRole('button', { name: 'Play voice note' }).click()
  await expect.poll(() => row.locator('audio').evaluate((a) => (a as HTMLAudioElement).currentTime > 0 || !(a as HTMLAudioElement).paused)).toBe(true)
  expect(await row.getByText('This voice note is not on this device yet.').count()).toBe(0)
  await p.context().close()
}, 60_000)

// A thread the sidebar lists, with a message in it.
async function thread(name: string) {
  const th = (await f.demo.kimaki.threads.create({ name })) as ThreadChannel
  await th.send(`Working on ${name}`)
  return th
}
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`)

test.skipIf(!behaviour)('Archive chosen while the hub is away waits for it and archives the thread (desktop)', async () => {
  const th = await thread('Archive in the gap')
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  await row(p, th.id).waitFor()
  await away()
  await row(p, th.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Close Thread', exact: true }).click()
  await p.waitForTimeout(1000)
  await back()
  await expect.poll(async () => (await f.demo.bot.channels.fetch(th.id, { force: true }) as ThreadChannel).archived, { timeout: 10_000 }).toBe(true)
  await p.context().close()
}, 60_000)

// The minute is counted by the clock on the wall: a phone that slept through it does not press on waking. A time
// sync that sets that clock past it looks the same: he is told, and nothing happens late.
test.skipIf(!behaviour)('Archive that met a hub away is said not to have happened once the wall clock is past its minute (desktop)', async () => {
  const th = await thread('Archive through a clock step')
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  await row(p, th.id).waitFor()
  // The first try is answered for the hub, as by a proxy while it restarts, and the page's wall
  // clock is set two minutes forward as it fails.
  let tried = 0
  await p.route(`**/client/channels/${th.id}`, async (r) => {
    if (r.request().method() !== 'PATCH' || tried++ > 0) return r.fallback()
    await p.evaluate(() => {
      const real = Date.now
      Date.now = () => real.call(Date) + 120_000
    })
    return r.fulfill({ status: 503, body: '' })
  })
  await row(p, th.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Close Thread', exact: true }).click()
  await waitFor(() => tried > 0)
  await away()
  await p.waitForTimeout(500)
  await back()
  await p.getByText('The thread was not closed.', { exact: false }).waitFor()
  await p.waitForTimeout(500)
  expect((await f.demo.bot.channels.fetch(th.id, { force: true }) as ThreadChannel).archived).toBe(false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Archive chosen for picked threads while the hub is away waits for it and archives them all (desktop)', async () => {
  const picked = [await thread('Bulk archive in the gap, first'), await thread('Bulk archive in the gap, second')]
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  for (const th of picked) await row(p, th.id).click({ modifiers: ['Control'] })
  await p.locator('.bulk-bar').waitFor()
  await away()
  await p.locator('.bulk-bar').getByRole('button', { name: 'More' }).click()
  await p.getByRole('menuitem', { name: 'Archive', exact: true }).click()
  await p.waitForTimeout(1000)
  await back()
  for (const th of picked) await expect.poll(async () => (await f.demo.bot.channels.fetch(th.id, { force: true }) as ThreadChannel).archived, { timeout: 10_000 }).toBe(true)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Unpin chosen while the hub is away waits for it and unpins the message (desktop)', async () => {
  const th = await thread('Unpin in the gap')
  const kept = await th.send('Keep this one in view')
  await kept.pin()
  const { p, away, back } = await open(`#/c/${th.id}`)
  const message = p.locator(`#m-${kept.id}`)
  await message.waitFor()
  await away()
  await message.click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Unpin Message', exact: true }).click()
  await p.waitForTimeout(1000)
  await back()
  await expect.poll(async () => (await th.messages.fetch({ message: kept.id, force: true })).pinned, { timeout: 10_000 }).toBe(false)
  await p.context().close()
}, 60_000)

// A thread whose agent is at work, and how many times it was told to stop.
async function working(name: string) {
  const th = await thread(name)
  await th.send('-# ┣ read src/startup.ts')
  await waitFor(() => f.hub.sessions.summaryOf(th.id)?.state === 'busy')
  let stops = 0
  f.demo.bot.on('interactionCreate', (i) => void (i.isChatInputCommand() && i.commandName === 'abort' && i.channelId === th.id && stops++))
  return { th, stops: () => stops }
}
// The page has to know of the run before the hub goes: its row stands there first.
const atWork = (p: Page, id: string) => p.locator(`[data-nav="${id}"][data-thread-activity="busy"]`).waitFor()
const stop = async (p: Page, id: string) => {
  await row(p, id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Stop the Run', exact: true }).click()
}

test.skipIf(!behaviour)('Stop the run chosen while the hub is away stops the run once it is back (desktop)', async () => {
  const { th, stops } = await working('Stop in the gap')
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  await atWork(p, th.id)
  await away()
  await stop(p, th.id)
  await p.waitForTimeout(2000)
  expect(stops()).toBe(0)
  await back()
  await expect.poll(stops, { timeout: 5_000 }).toBe(1)
  expect(await p.getByText('The run did not stop.').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Stop the run chosen while the hub stays away longer says plainly the run did not stop (desktop)', async () => {
  const { th, stops } = await working('Stop in a long gap')
  const { p, away, back } = await open(`#/c/${f.demo.website.id}`)
  await atWork(p, th.id)
  await away()
  await stop(p, th.id)
  await p.getByText("The run did not stop. Can't reach the hub.").waitFor({ timeout: 15_000 })
  await back()
  await p.waitForTimeout(1000)
  expect(stops()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the browser has its network back: the hub is asked then, not at the next of ever longer tries (desktop)', async () => {
  const p = await f.page('desktop')
  const gap = await hubGap(f, p, false, { refuse: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => gap.hellos() > 0)
  await gap.away()
  // Tried after 0.5, 1.5, 3.5 and 7.5 seconds; the next would be at 15.5.
  await p.waitForTimeout(8500)
  const there = gap.back(), from = Date.now()
  await p.waitForTimeout(100)
  await p.evaluate(() => void window.dispatchEvent(new Event('online')))
  await there
  expect(Date.now() - from).toBeLessThan(3500)
  await p.context().close()
})
