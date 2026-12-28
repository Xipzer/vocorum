// He presses Send with no line and puts the phone away: the app has the one request that tells the hub of all of it
// (web/src/left-behind.ts, src/left-behind.ts). Page and hub together; the app that keeps and sends it is stood in for.
import crypto from 'node:crypto'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, reader: TestDevice
beforeAll(async () => { if (behaviour) { f = await startFold({ args: engine === 'chromium' ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : [] }); reader = await pairedDevice(f.hub, 'reader') } }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const row = (p: Page, words: string) => p.locator('.message').filter({ hasText: words })
const keptHere = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => /^outbox:(send|let-go):/.test(k)).length)
type Head = { messages: Array<{ content: string; nonce: string; after?: string; attachmentIds?: string[] }>; files: Array<{ key: string; size: number; filename: string }> }

/** `keeps`: an app that can take a stretch of the version it has ("left-keep"), as from the version after 0.2.112. */
async function scene(name: string, keeps = false) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  const p = await f.page('phone', {}, { ios: [...IOS_APP_FEATURES, 'away-files', 'away-left', ...(keeps ? ['left-keep'] : [])] }), context = p.context()
  // The app's half (Devices): a newer version takes the place of the one before as soon as it is whole, an empty one lets go.
  const app = { version: 0, coming: null as null | { version: number; bytes: Buffer }, body: null as Buffer | null, whole: 0, versions: 0, refuses: 0, files: [] as number[], handed: 0 }
  await context.exposeFunction('app_', async (version: number, at: number, size: number, bytes: string, keep: string | null) => {
    if (app.refuses) { app.refuses--; return 'not now' }
    if (version < app.version) return 'an older one'
    app.version = version
    if (!size) { app.body = null; app.coming = null; app.versions++; return '' }
    const [of, from, long] = (keep ?? '').split(' ').map(Number)
    if (keep && (!keeps || !app.body || of !== app.whole || from! + long! > app.body.length)) return 'not here'
    const piece = keep ? app.body!.subarray(from, from! + long!) : Buffer.from(bytes, 'base64'), before = at === 0 ? Buffer.alloc(0) : app.coming?.version === version ? app.coming.bytes : null
    if (!before || before.length !== at || piece.length > 1024 * 1024) return 'a piece is missing'
    app.coming = { version, bytes: Buffer.concat([before, piece]) }
    if (!keep) app.handed += piece.length
    if (app.coming.bytes.length === size) { app.body = app.coming.bytes; app.whole = version; app.versions++; app.files.push(head()!.files.length) }
    return ''
  })
  await context.addInitScript(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__, invoke = tauri.invoke
    tauri.invoke = async (cmd, args, options) => {
      if (cmd === 'away_keep' || cmd === 'away_let_go') return null
      if (cmd !== 'away_left') return invoke(cmd, args, options)
      const h = (options as { headers: Record<string, string> }).headers, piece = args as Uint8Array
      let bytes = ''
      for (let i = 0; i < piece.length; i += 30_000) bytes += btoa(String.fromCharCode(...piece.subarray(i, i + 30_000)))
      const why = await (window as unknown as { app_: (...a: unknown[]) => Promise<string> }).app_(Number(h['x-version']), Number(h['x-at']), Number(h['x-size']), bytes, h['x-keep'] ?? null)
      if (why) throw why
      return null
    }
  })
  // No line: nothing he sends gets out of the page.
  const line = { there: true }, asked: string[] = []
  await context.route((url) => /\/client\/(channels\/\d+\/messages|uploads)/.test(url.pathname), (route) => {
    const r = route.request()
    if (r.method() === 'GET') return route.fallback()
    asked.push(`${r.method()} ${new URL(r.url()).pathname.replace(/\d{10,}/g, 'n')}`)
    if (!line.there) return route.abort()
    return route.fallback()
  })
  const visit = async (page: Page, id = thread.id) => { await f.go(page, `#/c/${id}`); await box(page).waitFor() }
  await visit(p)
  const add = async (...names: Array<[string, number]>) => {
    await p.locator('.composer > input[type=file]').first().setInputFiles(names.map(([name, size]) => ({ name, mimeType: 'application/octet-stream', buffer: crypto.randomBytes(size) })))
  }
  const say = async (words: string) => { await box(p).fill(words); await p.locator('.composer .send').click(); await expect.poll(() => box(p).inputValue()).toBe('') }
  const head = () => app.body && JSON.parse(app.body.subarray(4, 4 + app.body.readUInt32BE()).toString()) as Head
  const words = () => head()?.messages.map((m) => m.content) ?? []
  // The words come first, and a moment later the same with the bytes of its files.
  const whole = () => { const h = head(); return Boolean(h?.files.length && app.body!.length === 4 + app.body!.readUInt32BE() + h.files.reduce((sum, x) => sum + x.size, 0)) }
  // The app sends it, on a line of its own, as the device it is.
  const brings = async () => {
    const r = await context.request.post(`${f.origin}/client/left-behind`, { data: app.body!, headers: { 'content-type': 'application/octet-stream', origin: f.origin } })
    expect(r.status()).toBe(200)
    return (await r.json()) as { messages: Array<{ nonce: string; error?: string }> }
  }
  const away = (is: boolean) => p.evaluate((is) => { Object.defineProperty(document, 'hidden', { value: is, configurable: true }); Object.defineProperty(document, 'visibilityState', { value: is ? 'hidden' : 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, is)
  const hub = async () => (await reader.json<{ messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }>(`/client/channels/${thread.id}/messages`)).messages
    .filter((m) => m.content !== 'Ready').map((m) => [m.content, ...m.attachments.map((a) => a.filename)])
  return { p, context, id: thread.id, app, line, asked, visit, add, say, head, words, whole, brings, away, hub }
}

test.skipIf(!behaviour)('two messages with no line, and the phone put away: the app brings both in his order, and the page opened again sends neither twice', async () => {
  const s = await scene('Left words')
  try {
    s.line.there = false
    await s.say('One from the lift')
    await s.say('Two from the lift')
    await expect.poll(s.words).toEqual(['One from the lift', 'Two from the lift'])
    await s.p.close()
    await s.brings()
    await expect.poll(s.hub).toEqual([['One from the lift'], ['Two from the lift']])
    s.line.there = true
    const p = await s.context.newPage()
    await s.visit(p)
    await expect.poll(() => keptHere(p)).toBe(0)
    await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(p, 'One from the lift').count()).toBe(1)
    expect(await s.hub()).toEqual([['One from the lift'], ['Two from the lift']])
    await expect.poll(() => s.app.body).toBe(null)
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('a file whose upload was never begun goes along with its bytes, a large one by its name alone, and what he said after them stays behind', async () => {
  const s = await scene('Left files')
  try {
    s.line.there = false
    await s.add(['plan.bin', 1_500_000])
    await s.say('The plan')
    await s.add(['film.bin', 11_000_000])
    await s.say('The film')
    await s.say('And a word after')
    await expect.poll(s.words).toEqual(['The plan', 'The film', 'And a word after'])
    await expect.poll(s.whole).toBe(true)
    await expect.poll(() => s.head()!.files.map((x) => x.filename)).toEqual(['plan.bin'])
    // WebKit here says nothing of its room, so a file of this size is not kept beyond the page.
    const ends = engine === 'chromium'
    if (ends) await s.p.close()
    await s.brings()
    await expect.poll(s.hub).toEqual([['The plan', 'plan.bin']])
    // The page goes on with the film, under the name the message has for it.
    s.line.there = true
    const p = ends ? await s.context.newPage() : s.p
    if (ends) await s.visit(p)
    await expect.poll(s.hub, { timeout: 20_000 }).toEqual([['The plan', 'plan.bin'], ['The film', 'film.bin'], ['And a word after']])
    await expect.poll(() => keptHere(p)).toBe(0)
    for (const words of ['The plan', 'The film', 'And a word after']) await expect.poll(() => row(p, words).count()).toBe(1)
  } finally { await s.context.close() }
}, 60_000)

for (const keeps of [false, true]) test.skipIf(!behaviour)(`he says more after a file the app has: at no moment is it without the bytes of that file${keeps ? ' (an app that keeps them)' : ''}`, async () => {
  const s = await scene(`Left and more ${keeps}`, keeps)
  try {
    s.line.there = false
    await s.add(['kept.bin', 1_500_000])
    await s.say('With a file')
    await expect.poll(s.whole).toBe(true)
    s.app.files.length = 0
    for (const words of ['And one', 'And two', 'And three']) await s.say(words)
    await expect.poll(s.words).toEqual(['With a file', 'And one', 'And two', 'And three'])
    await expect.poll(s.whole).toBe(true)
    expect(s.app.files).not.toContain(0)
    await s.p.close()
    await s.brings()
    await expect.poll(s.hub).toEqual([['With a file', 'kept.bin'], ['And one'], ['And two'], ['And three']])
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('what the app has of a file is not handed to it again: he says more behind it, picks another, and takes that one back', async () => {
  const s = await scene('Left kept', true)
  try {
    s.line.there = false
    await s.add(['one.bin', 1_500_000], ['two.bin', 2_200_000])
    await s.say('Two files')
    await expect.poll(() => s.whole() && s.head()!.files.length).toBe(2)
    expect(s.app.handed).toBeGreaterThan(3_700_000)
    const first = s.app.body!.subarray(-3_700_000)
    Object.assign(s.app, { handed: 0, files: [] })
    for (const words of ['And one', 'And two', 'And three']) await s.say(words)
    await expect.poll(s.words).toEqual(['Two files', 'And one', 'And two', 'And three'])
    await s.add(['three.bin', 400_000])
    await s.say('A third')
    await expect.poll(() => s.whole() && s.head()!.files.length).toBe(3)
    expect(s.app.handed).toBeLessThan(420_000)
    // At no moment was it without them.
    expect(Math.min(...s.app.files)).toBe(2)
    expect(s.app.body!.subarray(-4_100_000, -400_000).equals(first)).toBe(true)
    await row(s.p, 'Two files').getByRole('button', { name: /cancel|delete/i }).first().click()
    await expect.poll(() => s.whole() && s.head()!.files.map((x) => x.filename)).toEqual(['three.bin'])
    expect(s.app.handed).toBeLessThan(450_000)
    await s.p.close()
    await s.brings()
    await expect.poll(s.hub).toEqual([['And one'], ['And two'], ['And three'], ['A third', 'three.bin']])
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('a file that gets lost bytes back under its name is handed over anew: what lies behind it in the app is another one', async () => {
  const s = await scene('Left mended', true)
  try {
    s.line.there = false
    // WebKit says a made Blob is shorter than it is while the process that holds its bytes is away.
    await s.p.evaluate(() => {
      const size = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')!.get!
      Object.defineProperty(Blob.prototype, 'size', { configurable: true, get(this: Blob) { const is = size.call(this) as number; return is === 1_500_000 && !('mended' in window) ? 1_400_000 : is } })
    })
    await s.add(['one.bin', 1_500_000], ['two.bin', 300_000])
    await s.say('Two files')
    await expect.poll(() => s.whole() && s.head()!.files.map((x) => x.size)).toEqual([1_400_000, 300_000])
    const [one, two] = [s.app.body!.subarray(-1_700_000, -300_000), s.app.body!.subarray(-300_000)]
    await s.p.evaluate(() => { Object.assign(window, { mended: true }) })
    await s.say('And one')
    await expect.poll(() => s.words().length === 2 && s.whole() && s.head()!.files.map((x) => x.size)).toEqual([1_500_000, 300_000])
    const body = s.app.body!
    expect([body.subarray(-1_800_000, -400_000).equals(one), body.subarray(-300_000).equals(two), body.subarray(-400_000, -300_000).equals(two.subarray(0, 100_000))]).toEqual([true, true, false])
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('the app has none of it any more: it is handed over again at once', async () => {
  const s = await scene('Left anew', true)
  try {
    s.line.there = false
    await s.add(['kept.bin', 1_500_000])
    await s.say('With a file')
    await expect.poll(s.whole).toBe(true)
    // It was started anew, or has brought it and heard nothing back.
    Object.assign(s.app, { body: null, whole: 0, handed: 0 })
    await s.say('And one')
    await expect.poll(s.whole, { timeout: 3000 }).toBe(true)
    expect(s.words()).toEqual(['With a file', 'And one'])
    expect(s.app.handed).toBeGreaterThan(1_500_000)
    await s.p.close()
    await s.brings()
    await expect.poll(s.hub).toEqual([['With a file', 'kept.bin'], ['And one']])
  } finally { await s.context.close() }
}, 60_000)

for (const keeps of [false, true]) test.skipIf(!behaviour)(`he takes one back while no file of the page can be read: the app lets go of that one all the same${keeps ? ' (an app that keeps them)' : ''}`, async () => {
  const s = await scene(`Left unread ${keeps}`, keeps)
  try {
    s.line.there = false
    await s.add(['stays.bin', 300_000])
    await s.say('This one stays')
    await s.add(['goes.bin', 1_000])
    await s.say('This one not')
    await expect.poll(() => s.whole() && s.head()!.files.length).toBe(2)
    await s.p.evaluate(() => { Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError')) })
    await row(s.p, 'This one not').getByRole('button', { name: /cancel|delete/i }).first().click()
    await expect.poll(s.words).toEqual(['This one stays'])
  } finally { await s.context.close() }
}, 60_000)

for (const keeps of [false, true]) test.skipIf(!behaviour)(`one he takes back is gone from the app at once, however long the files of the others take to read${keeps ? ' (an app that keeps them)' : ''}`, async () => {
  const s = await scene(`Left slow ${keeps}`, keeps)
  try {
    s.line.there = false
    await s.add(['stays.bin', 300_000])
    await s.say('This one stays')
    await s.add(['goes.bin', 1_000])
    await s.say('This one not')
    await expect.poll(() => s.whole() && s.head()!.files.length).toBe(2)
    await s.p.evaluate(() => { const read = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { await new Promise((done) => setTimeout(done, 4000)); return read.call(this) } })
    await row(s.p, 'This one not').getByRole('button', { name: /cancel|delete/i }).first().click()
    await expect.poll(s.words, { timeout: 2000 }).toEqual(['This one stays'])
    await expect.poll(s.whole, { timeout: 15_000 }).toBe(true)
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('with a line the app lets go of it as the hub has it, and it is not asked for anything he takes back in front of him', async () => {
  const s = await scene('Not left')
  try {
    await s.say('In front of him')
    await expect.poll(s.hub).toEqual([['In front of him']])
    await expect.poll(() => s.app.body).toBe(null)
    const { versions } = s.app
    s.line.there = false
    await s.add(['back.bin', 300_000])
    await s.say('Taken back')
    await expect.poll(s.words).toEqual(['Taken back'])
    expect(s.app.versions).toBeGreaterThan(versions)
    s.asked.length = 0
    s.app.refuses = 3
    await row(s.p, 'Taken back').getByRole('button', { name: /cancel/i }).first().click()
    await expect.poll(() => box(s.p).inputValue()).toBe('Taken back')
    // The app is asked again to let go of it when it could not the first time.
    await expect.poll(() => s.app.body).toBe(null)
    expect(s.app.refuses).toBe(0)
    await expect.poll(() => keptHere(s.p)).toBe(0)
    expect(s.asked.filter((x) => x.startsWith('DELETE'))).toEqual([])
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('he takes one back that the app had brought meanwhile: it stands in the chat once, his box stays empty, and he is told', async () => {
  const s = await scene('Too late')
  try {
    s.line.there = false
    await s.add(['late.bin', 300_000])
    await s.say('Too late to take back')
    await expect.poll(s.words).toEqual(['Too late to take back'])
    await expect.poll(s.whole).toBe(true)
    await s.away(true)
    const body = s.app.body!
    await s.away(false)
    const back = row(s.p, 'Too late to take back').getByRole('button', { name: /cancel/i }).first()
    await back.waitFor()
    s.app.body = body
    await s.brings()
    s.line.there = true
    await back.click({ timeout: 2_000 }).catch(() => {})
    await expect.poll(s.hub).toEqual([['Too late to take back', 'late.bin']])
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(s.p, 'Too late to take back').count()).toBe(1)
    expect(await box(s.p).inputValue()).toBe('')
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour)('taken back after he was away, before the app got through: what it still brings then the hub does not send', async () => {
  const s = await scene('Taken back in time')
  try {
    s.line.there = false
    await s.add(['no.bin', 300_000])
    await s.say('Better not')
    await expect.poll(s.whole).toBe(true)
    const body = s.app.body!
    await s.away(true)
    await s.away(false)
    s.line.there = true
    await row(s.p, 'Better not').getByRole('button', { name: /cancel/i }).first().click()
    await expect.poll(() => box(s.p).inputValue()).toBe('Better not')
    // A request of iOS's that was on its way all the time.
    s.app.body = body
    const said = await s.brings()
    expect(said.messages[0]!.error).toMatch(/taken back/i)
    await s.p.waitForTimeout(500)
    expect(await s.hub()).toEqual([])
  } finally { await s.context.close() }
}, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')('a voice note with no line: the app brings the recording, and his row becomes the hub\'s without going up again', async () => {
  const s = await scene('Left note')
  try {
    s.line.there = false
    const mic = (await s.p.locator('.composer .mic').boundingBox())!, at = { x: mic.x + mic.width / 2, y: mic.y + mic.height / 2 }
    const cdp = await s.context.newCDPSession(s.p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await s.p.waitForTimeout(1_800)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => s.head()?.files.length, { timeout: 10_000 }).toBe(1)
    await expect.poll(s.whole).toBe(true)
    await s.away(true)
    await s.brings()
    await expect.poll(async () => (await s.hub()).length).toBe(1)
    await s.away(false)
    s.line.there = true
    s.asked.length = 0
    await expect.poll(() => s.p.locator('.message .voice-message').count(), { timeout: 15_000 }).toBe(1)
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count(), { timeout: 15_000 }).toBe(0)
    await s.p.waitForTimeout(1_500)
    expect(await s.p.locator('.message .voice-message').count()).toBe(1)
    expect((await s.hub()).length).toBe(1)
    expect(s.asked.filter((x) => x.startsWith('PUT'))).toEqual([])
  } finally { await s.context.close() }
}, 60_000)
