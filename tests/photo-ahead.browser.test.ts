// A photo picked in the iPhone or iPad app goes up while it lies in the message box, as a file does on a computer, and the
// box says nothing of it (web/src/draft.ts `ahead`). Taken out again, the hub has nothing of it (src/upload-parts.ts). On a
// weak line it makes room for a chat that loads and for words he sends. The app's own half is stood in for: it brings the
// bytes in parts, as apps/desktop/src-tauri/src/parts.rs does.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
type Told = { asked: string[]; ended: Array<[string, boolean]>; size: number; pace: number }
const APP = `(() => {
  const invoke = window.__TAURI_INTERNALS__.invoke, stops = new Map()
  const told = window.photos_ = { asked: [], ended: [], size: 900_000, pace: 0 }
  const all = Array.from({ length: 12 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
  const bytes = (id) => { const b = new Uint8Array(told.size); for (let i = 0; i < b.length; i += 65_536) crypto.getRandomValues(b.subarray(i, i + 65_536)); b.set(new TextEncoder().encode(id)); return b }
  const kept = new Map()
  const upload = async ({ id, filename, token, parts, progress }) => {
    told.asked.push(id)
    const stop = new AbortController(); let how
    stops.set(token, (keep) => { how = keep; told.ended.push([id, keep]); stop.abort() })
    const say = (() => { let n = 0; return (sent, upload) => window.told_(progress.id, { index: n++, message: { sent, total: told.size, upload } }) })()
    const ask = async (path, init) => { const r = await fetch(path, { credentials: 'same-origin', ...init, signal: stop.signal }).catch(() => { throw { status: 0, message: 'no line' } }); if (!r.ok) throw { status: r.status, message: await r.text() }; return r.json() }
    if (!kept.has(id)) kept.set(id, bytes(id))
    let upload
    try {
      const file = kept.get(id), begun = await ask('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': encodeURIComponent(filename), 'x-size': String(file.length), 'x-upload-key': 'sha256-' + parts, 'x-upload-named': parts } })
      upload = begun.id
      for (let at = begun.have; at < file.length;) {
        say(at, upload)
        if (told.pace) await new Promise((done, no) => { setTimeout(done, told.pace); stop.signal.addEventListener('abort', no) })
        at = (await ask('/client/uploads/parts/' + upload + '?at=' + at, { method: 'PUT', body: file.subarray(at, at + 262_144) })).have
      }
      say(file.length, upload)
      return await ask('/client/uploads/parts/' + upload + '/done', { method: 'POST' })
    } catch (e) {
      if (how === undefined) throw e
      if (!how && upload) void fetch('/client/uploads/parts/' + upload, { method: 'DELETE', credentials: 'same-origin' })
      throw 'cancelled'
    } finally { stops.delete(token) }
  }
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'photos_status') return 'granted'
    if (cmd === 'photos_recent') return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit)
    if (cmd === 'photos_get') return all.filter((p) => args.ids.includes(p.id))
    if (cmd === 'photos_ready') return null
    if (cmd === 'photos_upload') return upload(args)
    if (cmd === 'photos_upload_cancel') return void stops.get(args.token)?.(args.keep)
    return invoke(cmd, args)
  }
  const make = window.__TAURI_INTERNALS__.transformCallback, heard = new Map()
  window.__TAURI_INTERNALS__.transformCallback = (cb, once) => { const id = make(cb, once); heard.set(id, cb); return id }
  window.told_ = (id, message) => heard.get(id)?.(message)
})()`

const box = (p: Page) => p.locator('.composer textarea').first()
const thumbs = (p: Page) => p.locator('.upload-row > .upload-thumb, .composer-box .upload-tile')
const told = (p: Page) => p.evaluate(() => { const { asked, ended } = (window as unknown as { photos_: Told }).photos_; return { asked, ended } })
const set = (p: Page, how: Partial<Told>) => p.evaluate((how) => { Object.assign((window as unknown as { photos_: Told }).photos_, how) }, how)
/** What the hub has of photos: whole files that nothing has yet or a message has, and unfinished uploads. */
const atHub = async () => {
  const parts = path.join(f.hub.options.paths.attachments, '.incoming', 'parts')
  const rows = (await f.hub.store.db.execute("SELECT id FROM attachments WHERE filename LIKE '%IMG_%'")).rows.map((r) => String(r['id']))
  return { files: rows.length, notes: fs.existsSync(parts) ? fs.readdirSync(parts).filter((n) => n.endsWith('.json')).length : 0 }
}

async function open(size: 'phone' | { width: number; height: number }, name: string) {
  const p = await f.page(size, {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick', 'photos-ready', ...(process.env['AHEAD_NO_KEEP'] ? [] : ['photos-keep'])] })
  await p.addInitScript(APP)
  await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }))
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  await f.go(p, `#/c/${thread.id}`)
  await box(p).waitFor()
  return { p, thread }
}
async function pick(p: Page, ...which: number[]) {
  if (!await p.locator('.attach-tile img').count()) await p.locator('.composer .icon-button.attach').first().tap()
  await p.locator('.attach-tile img').first().waitFor()
  for (const n of which) await p.locator('.attach-tile:not(.camera)').nth(n).evaluate((e: HTMLElement) => e.click())
}

for (const size of ['phone', { width: 1376, height: 1032 }] as const)
  test.skipIf(!behaviour)(`${size === 'phone' ? 'an iPhone' : 'an iPad'}: a picked photo is at the hub before Send, the box says nothing of it, and taken out again nothing is left of it there`, async () => {
    const { p, thread } = await open(size, `Ahead ${size === 'phone' ? 'phone' : 'iPad'}`)
    try {
      const before = await atHub()
      await set(p, { pace: 150 })
      await pick(p, 0, 1)
      await expect.poll(() => thumbs(p).count()).toBe(2)
      // What stands in the row, drawn as it is while one goes up, and once both are there.
      const drawn = () => thumbs(p).evaluateAll((all) => all.map((e) => e.className.replace(/ (?:arriving|new)\b/g, '') + e.querySelectorAll('.upload-progress, progress, [role=progressbar], .upload-thumb-mark').length))
      await expect.poll(async () => (await told(p)).asked.length).toBe(1)
      const going = await drawn()
      expect(going.every((c) => !/busy|waiting|failed/.test(c) && c.endsWith('0'))).toBe(true)
      await expect.poll(atHub, { timeout: 20_000 }).toEqual({ files: before.files + 2, notes: before.notes + 2 })
      expect(await drawn()).toEqual(going)
      await p.getByRole('button', { name: 'Remove IMG_0.jpg' }).evaluate((e: HTMLElement) => e.click())
      await expect.poll(atHub).toEqual({ files: before.files + 1, notes: before.notes + 1 })
      // The other one goes with its words, and nothing of it goes up again.
      const asked = (await told(p)).asked.length
      await box(p).fill('With a photo')
      await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
      await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].find((m) => m.content === 'With a photo')?.attachments.map((a) => a.name)).toEqual(['IMG_1.jpg'])
      expect((await told(p)).asked.length).toBe(asked)
      expect((await atHub()).files).toBe(before.files + 1)
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('sent while it is on its way it goes on from there, and one taken out in the middle leaves nothing at the hub', async () => {
  const { p, thread } = await open('phone', 'Halfway')
  try {
    const before = await atHub()
    await set(p, { pace: 700, size: 2_000_000 })
    await pick(p, 2)
    await expect.poll(async () => (await atHub()).notes).toBe(before.notes + 1)
    await p.getByRole('button', { name: 'Remove IMG_2.jpg' }).evaluate((e: HTMLElement) => e.click())
    await expect.poll(atHub).toEqual(before)
    await pick(p, 3)
    await expect.poll(async () => (await told(p)).asked).toEqual(['P2', 'P3'])
    await box(p).fill('In the middle')
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await p.locator('.message', { hasText: 'In the middle' }).waitFor()
    await set(p, { pace: 0 })
    await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].find((m) => m.content === 'In the middle')?.attachments.size, { timeout: 20_000 }).toBe(1)
    expect((await told(p)).asked).toEqual(['P2', 'P3'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('taken out without a line, it goes at the hub once there is one', async () => {
  const { p } = await open('phone', 'No line')
  try {
    const before = await atHub()
    await pick(p, 8)
    await expect.poll(atHub).toEqual({ files: before.files + 1, notes: before.notes + 1 })
    await expect.poll(() => p.evaluate(() => document.querySelectorAll('.upload-thumb').length)).toBe(1)
    await p.context().setOffline(true)
    await p.getByRole('button', { name: 'Remove IMG_8.jpg' }).evaluate((e: HTMLElement) => e.click())
    await p.waitForTimeout(1000)
    expect((await atHub()).files).toBe(before.files + 1)
    await p.context().setOffline(false)
    await expect.poll(atHub, { timeout: 30_000 }).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('taken out as the line faltered for a moment, it goes at the hub with its next answer', async () => {
  const { p } = await open('phone', 'Faltered')
  try {
    const before = await atHub()
    await pick(p, 9)
    await expect.poll(atHub).toEqual({ files: before.files + 1, notes: before.notes + 1 })
    let lost = 0
    await p.context().route('**/client/uploads/**', (r) => (r.request().method() === 'DELETE' && !lost++ ? r.abort() : r.fallback()))
    await p.getByRole('button', { name: 'Remove IMG_9.jpg' }).evaluate((e: HTMLElement) => e.click())
    await expect.poll(() => lost).toBe(1)
    const other = await f.demo.kimaki.threads.create({ name: 'Answers' })
    await other.send('Here')
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, other.id)
    await expect.poll(atHub).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('on a weak line it stops while a chat loads, and goes on from where it was', async () => {
  const { p } = await open('phone', 'Weak line')
  try {
    const other = await f.demo.kimaki.threads.create({ name: 'Another chat' })
    let let_ = () => {}, reads = 0
    const held = new Promise<void>((done) => { let_ = done })
    await p.route(`**/client/channels/${other.id}/messages?**`, async (r) => { reads++; await held; await r.continue() })
    await other.send('Here')
    await set(p, { pace: 600, size: 1_500_000 })
    await pick(p, 4)
    await expect.poll(async () => (await told(p)).asked).toEqual(['P4'])
    await p.waitForTimeout(1500)
    // The app reads an unread chat beside this one by itself (web/src/next-chats.ts): the photo goes on, until that is opened.
    expect([reads, (await told(p)).ended]).toEqual([1, []])
    const before = await atHub()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, other.id)
    await expect.poll(async () => (await told(p)).ended).toEqual([['P4', true]])
    await p.waitForTimeout(1000)
    expect((await told(p)).asked).toEqual(['P4'])
    let_()
    await expect.poll(async () => (await told(p)).asked).toEqual(['P4', 'P4'])
    await expect.poll(async () => (await atHub()).files, { timeout: 20_000 }).toBe(before.files + 1)
    expect((await atHub()).notes).toBe(before.notes)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('he leaves the app without sending: it stops, and goes on from there when he is back', async () => {
  const { p } = await open('phone', 'Left')
  const front = (state: string) => p.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  try {
    const before = await atHub()
    await set(p, { pace: 400, size: 1_500_000 })
    await pick(p, 9, 10)
    await expect.poll(async () => (await told(p)).asked).toHaveLength(1)
    await expect.poll(async () => (await atHub()).notes).toBe(before.notes + 1)
    await front('hidden')
    await expect.poll(async () => (await told(p)).ended.map(([, keep]) => keep)).toEqual([true])
    await p.waitForTimeout(1500)
    expect((await told(p)).asked).toHaveLength(1)
    await front('visible')
    await expect.poll(async () => (await atHub()).files, { timeout: 20_000 }).toBe(before.files + 2)
    expect((await told(p)).asked).toHaveLength(3)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('three at once on a weak line: at Send the app has all three at once, so they go on with the phone put away', async () => {
  const { p, thread } = await open('phone', 'Three at once')
  try {
    await set(p, { pace: 4000, size: 1_500_000 })
    await pick(p, 0, 1, 2)
    // One at a time while they lie there.
    await expect.poll(async () => (await told(p)).asked.length).toBe(1)
    await p.waitForTimeout(1500)
    expect((await told(p)).asked).toHaveLength(1)
    await box(p).fill('Three of them')
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await expect.poll(async () => (await told(p)).asked, { timeout: 2000 }).toHaveLength(3)
    expect(new Set((await told(p)).asked).size).toBe(3)
    expect((await told(p)).ended).toEqual([])
    await set(p, { pace: 0 })
    await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].find((m) => m.content === 'Three of them')?.attachments.map((a) => a.name), { timeout: 20_000 }).toEqual(['IMG_0.jpg', 'IMG_1.jpg', 'IMG_2.jpg'])
  } finally { await p.context().close() }
}, 60_000)

// AHEAD_TO=<file>: from the press on Send to "sent" on lines of several kinds, for a build with this and one without.
test.skipIf(!behaviour || engine !== 'chromium' || !process.env['AHEAD_TO'])('from the press to sent', async () => {
  for (const [line, kb, latency] of [['Wi-Fi', 3000, 15], ['usual', 250, 60], ['weak', 60, 200]] as const) for (const [size, wait] of [[600_000, 12_000], [1_200_000, 12_000]] as const) {
    const { p, thread } = await open('phone', `${line} ${size}`)
    const cdp = await p.context().newCDPSession(p)
    await set(p, { size })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency, uploadThroughput: kb * 1000, downloadThroughput: kb * 2000 })
    await pick(p, 5)
    await p.waitForTimeout(wait)
    const words = `Measured ${line} ${size}`
    await box(p).fill(words)
    const at = Date.now()
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].some((m) => m.content === words), { timeout: 90_000, interval: 25 }).toBe(true)
    const sent = Date.now() - at
    // Words he sends in another chat while a photo goes up in this one's box, and that chat's opening.
    await pick(p, 6)
    await p.waitForTimeout(700)
    const opened = Date.now()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.thread.id)
    await p.locator(`.message`).filter({ visible: true }).first().waitFor()
    const chat = Date.now() - opened, said = `Words ${line} ${size}`, from = Date.now()
    await box(p).fill(said)
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await expect.poll(async () => [...(await f.demo.thread.messages.fetch({ limit: 5 })).values()].some((m) => m.content === said), { timeout: 90_000, interval: 25 }).toBe(true)
    fs.appendFileSync(process.env['AHEAD_TO']!, `${line} ${size} sent ${sent} chat ${chat} words ${Date.now() - from}\n`)
    await p.context().close()
  }
  // Three of the camera's own at once, half a minute in the box, on the line of that minute.
  const { p, thread } = await open('phone', 'Three measured'), cdp = await p.context().newCDPSession(p)
  await set(p, { size: 2_000_000 })
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 200, uploadThroughput: 56_000, downloadThroughput: 112_000 })
  await pick(p, 0, 1, 2)
  await p.waitForTimeout(30_000)
  await box(p).fill('Three measured')
  const at = Date.now()
  await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
  await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].some((m) => m.content === 'Three measured'), { timeout: 300_000, interval: 100 }).toBe(true)
  fs.appendFileSync(process.env['AHEAD_TO']!, `three of 2 MB at 56 KB/s, 30 s in the box: sent ${Date.now() - at}\n`)
  await p.context().close()
}, 900_000)

// AHEAD_WORDS=<file>: ten chats opened and words sent in each on a weak line, while a large photo lies in another chat's box.
test.skipIf(!behaviour || engine !== 'chromium' || !process.env['AHEAD_WORDS'])('a chat and words beside it', async () => {
  const { p } = await open('phone', 'Beside'), cdp = await p.context().newCDPSession(p), others = []
  for (let i = 0; i < 10; i++) { const t = await f.demo.kimaki.threads.create({ name: `Other ${i}` }); await t.send(`Here ${i}`); others.push(t) }
  await p.waitForTimeout(1500)
  await set(p, { size: 12_000_000 })
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, uploadThroughput: 60_000, downloadThroughput: 200_000 })
  await pick(p, 7)
  const chats: number[] = [], words: number[] = []
  for (const [i, t] of others.entries()) {
    await p.waitForTimeout(3500)
    const at = Date.now()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, t.id)
    await p.locator('.message', { hasText: `Here ${i}` }).filter({ visible: true }).first().waitFor()
    chats.push(Date.now() - at)
    await p.waitForTimeout(3500)
    await box(p).fill(`Words ${i}`)
    const from = Date.now()
    await p.locator('.composer-box .send, .composer .send').first().evaluate((e: HTMLElement) => e.click())
    await expect.poll(async () => [...(await t.messages.fetch({ limit: 5 })).values()].some((m) => m.content === `Words ${i}`), { timeout: 60_000, interval: 25 }).toBe(true)
    words.push(Date.now() - from)
  }
  fs.appendFileSync(process.env['AHEAD_WORDS']!, JSON.stringify({ chats, words, asked: (await told(p)).asked.length }) + '\n')
  await p.context().close()
}, 400_000)
