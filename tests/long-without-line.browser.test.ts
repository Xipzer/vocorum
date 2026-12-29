// Hours without a connection, with the app closed and opened in them: what he wrote and pressed stands as he left it, with the
// time he wrote it at, and what this device had is still there to be read and heard. Both engines (FOLD_ENGINE=webkit).
import { execFileSync } from 'node:child_process'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { pdf } from './pdf-kit.ts'

let f: Fold, owner: TestDevice
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'other')
}, 120_000)
afterAll(async () => { await f?.stop() })

/** A phone whose clock is the test's, and `lose` its line, `back` it. `kept`: the device has the open chat for the next start. */
async function phone(channel: string) {
  const p = await f.page('phone', {}, { touch: true })
  await p.clock.install()
  let away = false
  const offline = { status: 502, headers: { 'x-vocorum-app': 'no-connection', 'x-vocorum-why': 'offline' }, json: { error: "Can't reach the hub." } }
  await p.route('**/attachments/**', (r) => (away ? r.fulfill(offline) : r.fallback()))
  const gap = await hubGap(f, p, false, { answer: (r) => (away ? r.fulfill(offline) : r.fallback()) })
  await f.go(p, `#/c/${channel}`)
  await p.locator('.app > .chat .message').last().waitFor()
  return {
    p,
    lose: async () => { away = true; await gap.away() },
    back: async () => { away = false; await gap.back() },
    kept: (words: string) => expect.poll(async () => { await p.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await p.clock.runFor(1000); return (await has(p, 'vocorum-start', 'start', '"last"')) && has(p, 'vocorum-messages', 'pages', words) }, { timeout: 20_000 }).toBe(true),
    reopen: async () => { await p.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await p.reload(); await p.locator('.app > .chat .message').last().waitFor() },
  }
}
/** Whether what the device keeps there has these words in it. */
const has = (p: Page, name: string, store: string, words: string) => p.evaluate(([name, store, words]) => new Promise<boolean>((done) => {
  const open = indexedDB.open(name)
  open.onerror = () => done(false)
  open.onsuccess = () => {
    if (!open.result.objectStoreNames.contains(store)) { open.result.close(); return done(false) }
    const of = open.result.transaction(store).objectStore(store), keys = of.getAllKeys(), all = of.getAll()
    all.onsuccess = () => { open.result.close(); done(JSON.stringify([keys.result, all.result]).includes(words)) }
  }
}), [name, store, words] as const)

test.skipIf(!behaviour)('a message that waits says when it was written, also after the app was opened again', async () => {
  const channel = f.demo.thread.id
  const { p, lose, kept, reopen } = await phone(channel)
  try {
    await kept('The reducer skipped turns with')
    await lose()
    const box = p.getByRole('textbox', { name: /Message/ }).first()
    await box.fill('Hold the third')
    await p.getByRole('button', { name: 'Send', exact: true }).first().click()
    const row = p.locator('.message', { hasText: 'Hold the third' }), says = () => row.innerText().then((t) => t.match(/\d\d:\d\d/)?.[0])
    await expect.poll(says).toMatch(/:/)
    const wrote = await says()
    await p.clock.fastForward('03:00:00')
    await reopen()
    await row.waitFor()
    expect(await says()).toBe(wrote)
  } finally { await p.context().close() }
}, 60_000)

/** Two seconds of a tone. */
function wav(hz: number) {
  const rate = 8000, n = rate * 2, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((i / rate) * 2 * Math.PI * hz)), 44 + i * 2)
  return b
}
/** A message with this file. `voice`: it is a voice note. */
async function file(channel: string, name: string, type: string, bytes: Buffer | string, voice = false) {
  const form = new FormData()
  form.append('file', new Blob([bytes as never], { type }), name)
  if (voice) for (const [k, v] of [['voice', '1'], ['durationSecs', '2'], ['waveform', Buffer.alloc(64, 128).toString('base64')]] as const) form.append(k, v)
  const { id } = await owner.json('/client/uploads', { method: 'POST', body: form })
  const said = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { attachmentIds: [id], ...(voice && { voice: true }) } })
  return { file: id as string, row: `#m-${said.id}` }
}
const plays = (p: Page, row: string) => p.locator(`${row} audio`).evaluate((el) => (el as HTMLAudioElement).currentTime > 0 && !(el as HTMLAudioElement).error)

test.skipIf(!behaviour)('a voice note he has heard here plays without the hub; one he has not says why it does not, stays, and plays once the hub is back', async () => {
  const channel = f.demo.website.id, heard = await file(channel, 'voice-message.wav', 'audio/wav', wav(220), true), other = await file(channel, 'voice-message.wav', 'audio/wav', wav(330), true)
  const { p, lose, back, kept, reopen } = await phone(channel)
  const play = (row: string) => p.locator(row).getByRole('button', { name: 'Play voice note' }).click()
  try {
    await play(heard.row)
    await expect.poll(() => plays(p, heard.row)).toBe(true)
    await kept(heard.file)
    await expect.poll(async () => { await p.clock.runFor(1000); return has(p, 'vocorum-previews', 'rows', heard.file) }, { timeout: 20_000 }).toBe(true)
    await lose()
    await p.clock.fastForward('03:00:00')
    await reopen()
    await play(heard.row)
    await expect.poll(() => plays(p, heard.row)).toBe(true)
    await play(other.row)
    await p.locator(other.row).getByText('This voice note is not on this device yet.').waitFor()
    // Nor does the small player over the chat stand there for it.
    await p.waitForTimeout(300)
    expect([await p.locator(other.row).locator('.voice-message').count(), await p.getByText('Recording unavailable').count(), await p.locator('.voice-mini').count()]).toEqual([1, 0, 0])
    await back()
    await expect.poll(async () => { await p.clock.runFor(500); return p.getByText('not on this device yet').count() }).toBe(0)
    await play(other.row)
    await expect.poll(() => plays(p, other.row)).toBe(true)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a sound too large to be kept is not fetched whole to find that out', async () => {
  const large = Buffer.concat([wav(110), Buffer.alloc(4_000_000)])
  large.writeUInt32LE(large.length - 8, 4); large.writeUInt32LE(large.length - 44, 40)
  const channel = f.demo.website.id, one = await file(channel, 'evening.wav', 'audio/wav', large), { p } = await phone(channel)
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().includes(one.file) && r.resourceType() === 'fetch') asked.push(r.headers()['range'] ?? 'whole') })
  try {
    await p.locator(one.row).getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(async () => { await p.clock.runFor(1000); return asked.length }, { timeout: 20_000 }).toBeGreaterThan(0)
    await p.clock.runFor(5000)
    expect(asked).toEqual(['bytes=0-0'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a text he has seen is there without the hub; what is not says so without a failure, and comes by itself', async () => {
  const channel = f.demo.website.id, seen = await file(channel, 'list.txt', 'text/plain', 'Rope, oil, two lamps')
  const { p, lose, back, kept, reopen } = await phone(channel)
  try {
    await p.locator(seen.row).getByText('Rope, oil, two lamps').waitFor()
    await kept(seen.file)
    await expect.poll(async () => { await p.clock.runFor(1000); return has(p, 'vocorum-previews', 'rows', seen.file) }, { timeout: 20_000 }).toBe(true)
    await lose()
    await reopen()
    await p.locator(seen.row).getByText('Rope, oil, two lamps').waitFor()
    // As if it was let go of for want of room.
    await p.evaluate(() => new Promise<void>((done) => { const open = indexedDB.open('vocorum-previews'); open.onsuccess = () => { const tx = open.result.transaction(['rows', 'bytes'], 'readwrite'); tx.objectStore('rows').clear(); tx.objectStore('bytes').clear(); tx.oncomplete = () => { open.result.close(); done() } } }))
    await reopen()
    const row = p.locator(seen.row)
    await row.getByText('This file is not on this device yet.').waitFor()
    expect(await row.getByRole('button', { name: 'Retry preview' }).count()).toBe(0)
    await back()
    await expect.poll(async () => { await p.clock.runFor(500); return row.getByText('Rope, oil, two lamps').count() }, { timeout: 15_000 }).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a film and a sound that are not here say that, not that they cannot be played, and come by themselves', async () => {
  let bytes: Buffer
  try { bytes = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '1', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 }) } catch { return }
  const channel = f.demo.website.id, one = await file(channel, 'boat.webm', 'video/webm', bytes), sound = await file(channel, 'horn.wav', 'audio/wav', wav(440))
  const { p, lose, back, kept, reopen } = await phone(channel)
  try {
    await kept(sound.file)
    await expect.poll(async () => { await p.clock.runFor(1000); return has(p, 'vocorum-previews', 'rows', one.file) }, { timeout: 20_000 }).toBe(true)
    await lose()
    await reopen()
    const film = p.locator(`${one.row} video`)
    await expect.poll(() => film.getAttribute('poster')).toMatch(/^blob:/)
    await film.evaluate((el) => (el as HTMLVideoElement).play().catch(() => {}))
    await p.locator(one.row).getByText('This video is not on this device yet.').waitFor()
    await p.locator(sound.row).getByText('This sound is not on this device yet.').waitFor()
    expect(await p.getByText(/Unable to play|Could not play/).count()).toBe(0)
    await back()
    await expect.poll(async () => { await p.clock.runFor(500); return p.getByText('not on this device yet').count() }, { timeout: 15_000 }).toBe(0)
    await film.evaluate((el) => (el as HTMLVideoElement).play().catch(() => {}))
    await expect.poll(() => film.evaluate((el) => (el as HTMLVideoElement).videoWidth), { timeout: 15_000 }).toBe(320)
    expect(await p.locator(one.row).getByText(/ready|Unable/).count()).toBe(0)
    await p.locator(sound.row).getByRole('button', { name: 'Play', exact: true }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a PDF he has opened opens again without the hub', async () => {
  const channel = f.demo.website.id, { file: id, row } = await file(channel, 'chart.pdf', 'application/pdf', pdf(1))
  const { p, lose, kept, reopen } = await phone(channel), open = () => p.locator(row).getByRole('button', { name: /chart\.pdf/ }).first().click()
  const page = p.locator('.pdf-page img').first()
  try {
    await open()
    await page.waitFor()
    await kept(id)
    await expect.poll(async () => { await p.clock.runFor(1000); return has(p, 'vocorum-previews', 'rows', id) }, { timeout: 20_000 }).toBe(true)
    await p.goBack()
    await lose()
    await reopen()
    await open()
    await page.waitFor()
  } finally { await p.context().close() }
}, 90_000)
