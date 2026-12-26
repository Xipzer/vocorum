// He presses Send and puts the phone away: the page tells the hub of the message before its files are up, and the hub
// sends it when it has them (web/src/when-uploaded.ts, src/waiting-sends.ts). The page and the hub together: the phone's
// own sending of the bytes, with the page away, is stood in for by `bring`.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type http from 'node:http'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, wholeState, type TestDevice } from './helpers.ts'

let f: Fold, reader: TestDevice
beforeAll(async () => { if (behaviour) { f = await startFold({ args: engine === 'chromium' ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : [] }); reader = await pairedDevice(f.hub, 'reader') } }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const row = (p: Page, words: string) => p.locator('.message').filter({ hasText: words })
// The files in the box: tiles on a computer, small pictures on a phone.
const tiles = (p: Page) => p.locator('.composer-box .upload-tile, .upload-row > .upload-thumb').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')))
const busy = (p: Page) => p.locator('.composer-box .upload-tile.busy, .upload-row > .upload-thumb.busy').count()
const keptHere = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => /^outbox:(send|let-go):/.test(k)).length)
// The windows that send files up hold a lock for each message.
const holding = (p: Page) => p.evaluate(async () => (await navigator.locks.query()).held!.filter((l) => l.name!.startsWith('vocorum-files:')).length)
const visit = async (p: Page, id: string) => { await f.go(p, `#/c/${id}`); await box(p).waitFor() }

// A thread of its own, and a gate where the bytes of an upload come in: closed until `open`, but for the names it lets by.
async function scene(name: string, inApp = false) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  const parts = f.hub.attachments.parts, take = parts.part, begin = parts.begin
  const gate = { open: false, by: [] as string[], parts: 0 }, up = new Map<string, { id: string; device: string; bytes: number[] }>(), begun: string[] = []
  parts.begin = async (input) => {
    const said = await begin.call(parts, input), named = decodeURIComponent(input.filename)
    // Voice notes all have one name.
    const file = !up.has(named) || up.get(named)!.id === said.id ? named : `${named} ${said.id}`
    begun.push(file)
    up.set(file, { id: said.id, device: input.device, bytes: up.get(file)?.bytes ?? [] })
    return said
  }
  let over = false
  parts.part = async (id, device, at, req, again) => {
    const [file, one] = [...up].find(([, u]) => u.id === id)!
    while (!gate.open && !gate.by.includes(file) && !(gate.parts > 0 && gate.parts--)) {
      if (over || req.destroyed) return { ok: false, have: at }
      await new Promise((done) => setTimeout(done, 30))
    }
    one.bytes.push(at)
    return take.call(parts, id, device, at, req, again)
  }
  const p = await f.page(inApp ? 'phone' : 'desktop', {}, inApp ? { ios: [...IOS_APP_FEATURES, 'away-files'] } : {}), context = p.context()
  // The app's half (apps/desktop/src-tauri/src/away.rs), standing in: what it was handed, in the same order and with the
  // same refusals. `slow`: how long a piece takes to reach it. `stuck`: iOS does not say that it has let go.
  const app = { kept: new Map<string, { from: number; size: number; bytes: Buffer }>(), said: [] as string[], slow: 0, stuck: false }
  if (inApp) {
    await context.exposeFunction('app_', async (cmd: string, upload: string, from: number, at: number, size: number, bytes: string) => {
      if (cmd === 'away_let_go') {
        app.said.push('let go')
        app.kept.delete(upload)
        return app.stuck ? 'iOS still has the file.' : ''
      }
      if (app.slow) await new Promise((done) => setTimeout(done, app.slow))
      const piece = Buffer.from(bytes, 'base64'), before = at === from ? Buffer.alloc(0) : app.kept.get(upload)?.bytes
      app.said.push('piece')
      if (piece.length > 1024 * 1024 || !before || before.length !== at - from) return 'a piece is missing'
      app.kept.set(upload, { from, size, bytes: Buffer.concat([before, piece]) })
      return ''
    })
    await context.addInitScript(() => {
      const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__, invoke = tauri.invoke
      const app = (window as unknown as { app_: (...a: unknown[]) => Promise<string> }).app_
      tauri.invoke = async (cmd, args, options) => {
        if (cmd !== 'away_keep' && cmd !== 'away_let_go') return invoke(cmd, args, options)
        const h = (options as { headers?: Record<string, string> } | undefined)?.headers ?? {}
        let bytes = ''
        if (args instanceof Uint8Array) for (let i = 0; i < args.length; i += 30_000) bytes += btoa(String.fromCharCode(...args.subarray(i, i + 30_000)))
        const why = await app(cmd, h['x-upload'] ?? (args as { upload?: string }).upload, Number(h['x-from']), Number(h['x-at']), Number(h['x-size']), bytes)
        if (why) throw why
        return null
      }
    })
  }
  const asked: string[] = []
  context.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (!path.includes(`/channels/${thread.id}/messages`) || r.method() === 'GET') return
    asked.push(`${r.method()} ${path.split('/messages')[1]!.replace(/\/\d+$/, '/n') || '/'}`)
  })
  await visit(p, thread.id)
  const files = new Map<string, Buffer>()
  const add = async (page: Page, ...names: Array<[string, number | Buffer]>) => {
    const made = names.map(([name, of]) => ({ name, mimeType: typeof of === 'number' ? 'application/octet-stream' : 'image/png', buffer: typeof of === 'number' ? crypto.randomBytes(of) : of }))
    for (const one of made) files.set(one.name, one.buffer)
    await page.locator('.composer > input[type=file]').first().setInputFiles(made)
  }
  const say = async (page: Page, words: string) => { await box(page).fill(words); await box(page).press('Enter'); await expect.poll(() => box(page).inputValue()).toBe('') }
  // The phone itself sends what is missing: the whole file in one request, again when another request of the page ended it.
  const bring = async (file: string) => {
    const { id, device } = up.get(file)!, bytes = files.get(file)!
    const send = () => take.call(parts, id, device, 0, Object.assign(Readable.from([bytes]), { headers: { 'content-length': String(bytes.length) } }) as unknown as http.IncomingMessage, true)
    while ((await send()).have < bytes.length);
  }
  // iOS sends what the app had put aside of it, from there to the end.
  const iosBrings = async (file: string) => {
    const { id, device } = up.get(file)!, { from, bytes } = app.kept.get(id)!
    return take.call(parts, id, device, from, Object.assign(Readable.from([bytes]), { headers: { 'content-length': String(bytes.length) } }) as unknown as http.IncomingMessage, true)
  }
  const waiting = async () => (await f.hub.store.db.execute({ sql: "SELECT body FROM waiting_sends WHERE channel_id = ? AND error IS NOT 'taken back' ORDER BY created_at", args: [thread.id] })).rows.map((r) => (JSON.parse(String(r['body'])) as { content: string }).content)
  const hub = async () => (await reader.json<{ messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }>(`/client/channels/${thread.id}/messages`)).messages
    .filter((m) => m.content !== 'Ready').map((m) => [m.content, ...m.attachments.map((a) => a.filename)])
  return { p, context, id: thread.id, gate, up, begun, asked, app, files, add, say, bring, iosBrings, waiting, hub, end: async () => { over = true; Object.assign(parts, { part: take, begin }); await context.close() } }
}

test.skipIf(!behaviour)('the phone is put away before the file is up: the hub sends the message with it, and the page opened again sends nothing more', async () => {
  const s = await scene('Put away')
  try {
    await s.add(s.p, ['film.bin', 900_000])
    await s.say(s.p, 'From the train')
    await expect.poll(s.waiting).toEqual(['From the train'])
    await s.p.close()
    await s.bring('film.bin')
    await expect.poll(s.hub).toEqual([['From the train', 'film.bin']])
    await expect.poll(s.waiting).toEqual([])
    const before = s.begun.length
    // Another chat is on the screen: nothing there says that it is sent.
    const p = await s.context.newPage()
    await visit(p, f.demo.thread.id)
    await expect.poll(() => keptHere(p)).toBe(0)
    expect(s.begun.length).toBe(before)
    await visit(p, s.id)
    await row(p, 'From the train').waitFor()
    await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(p, 'From the train').count()).toBe(1)
    expect(await tiles(p)).toEqual([])
    // Nothing of it goes up anew.
    expect(s.begun.length).toBe(before)
    expect(await s.hub()).toEqual([['From the train', 'film.bin']])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the page stays open: the message is there once, whoever was first, and what waited behind it goes', async () => {
  const s = await scene('Stays open')
  try {
    await s.add(s.p, ['one.bin', 700_000], ['two.bin', 300_000])
    await s.say(s.p, 'Two files')
    await expect.poll(s.waiting).toEqual(['Two files'])
    await s.say(s.p, 'And a word after')
    // The phone was put away in between: the page hears of it from the hub alone.
    await s.bring('one.bin')
    await s.bring('two.bin')
    await expect.poll(s.hub).toEqual([['Two files', 'one.bin', 'two.bin'], ['And a word after']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(s.p, 'Two files').count()).toBe(1)
    expect(await holding(s.p)).toBe(0)

    s.gate.open = true
    await s.add(s.p, ['three.bin', 2_000_000])
    await s.say(s.p, 'By the page')
    await expect.poll(s.hub).toEqual([['Two files', 'one.bin', 'two.bin'], ['And a word after'], ['By the page', 'three.bin']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
    await s.p.waitForTimeout(300)
    expect((await s.hub()).length).toBe(3)
    expect(await row(s.p, 'By the page').count()).toBe(1)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a picture the hub sent by itself goes on being drawn from the file he picked', async () => {
  const s = await scene('A picture')
  try {
    const side = 420
    await s.add(s.p, ['noise.png', await sharp(crypto.randomBytes(side * side * 3), { raw: { width: side, height: side, channels: 3 } }).png().toBuffer()])
    await s.say(s.p, 'Look')
    await expect.poll(s.waiting).toEqual(['Look'])
    const picture = row(s.p, 'Look').locator('img[src^="blob:"]').first()
    const from = await picture.getAttribute('src')
    await s.bring('noise.png')
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await s.hub()).toEqual([['Look', 'noise.png']])
    expect(await picture.getAttribute('src')).toBe(from)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('three in a row, the big one first, and the phone is put away: the hub sends all three in his order', async () => {
  const s = await scene('In order')
  try {
    await s.add(s.p, ['big.bin', 1_500_000])
    await s.say(s.p, 'First')
    await expect.poll(s.waiting).toEqual(['First'])
    await s.say(s.p, 'Second, a word')
    await s.add(s.p, ['small.bin', 270_000])
    await s.say(s.p, 'Third')
    await expect.poll(s.waiting).toEqual(['First', 'Second, a word', 'Third'])
    await s.p.close()
    await s.bring('small.bin')
    await new Promise((done) => setTimeout(done, 400))
    expect(await s.hub()).toEqual([])
    await s.bring('big.bin')
    const all = [['First', 'big.bin'], ['Second, a word'], ['Third', 'small.bin']]
    await expect.poll(s.hub).toEqual(all)
    const begun = s.begun.length, p = await s.context.newPage()
    await visit(p, f.demo.thread.id)
    await expect.poll(() => keptHere(p)).toBe(0)
    await p.waitForTimeout(300)
    expect(s.begun.length).toBe(begun)
    expect(await s.hub()).toEqual(all)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('three in a row, loaded again while they wait: the hub is asked about each, and they go in his order', async () => {
  const s = await scene('In order, again')
  try {
    await s.add(s.p, ['big.bin', 1_500_000])
    await s.say(s.p, 'First')
    await s.say(s.p, 'Second, a word')
    await s.add(s.p, ['small.bin', 270_000])
    await s.say(s.p, 'Third')
    await expect.poll(s.waiting).toEqual(['First', 'Second, a word', 'Third'])
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await row(s.p, 'Third').waitFor()
    await s.say(s.p, 'Fourth')
    await expect.poll(s.waiting).toEqual(['First', 'Second, a word', 'Third', 'Fourth'])
    s.gate.by.push('small.bin')
    await s.p.waitForTimeout(600)
    expect(await s.hub()).toEqual([])
    s.gate.open = true
    await expect.poll(s.hub, { timeout: 15_000 }).toEqual([['First', 'big.bin'], ['Second, a word'], ['Third', 'small.bin'], ['Fourth']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    await s.p.waitForTimeout(300)
    expect((await s.hub()).length).toBe(4)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the hub has not answered for the first yet: it is not told of the second, which it would send at once', async () => {
  const s = await scene('Not answered yet')
  try {
    let hold = true, first = true
    await s.context.route('**/messages/when-uploaded', async (r) => {
      if (first) { first = false; while (hold) await new Promise((done) => setTimeout(done, 30)) }
      await r.continue().catch(() => {})
    })
    await s.add(s.p, ['big.bin', 1_500_000])
    await s.say(s.p, 'First')
    await expect.poll(() => first).toBe(false)
    await s.add(s.p, ['small.bin', 270_000])
    await s.say(s.p, 'Second')
    await s.say(s.p, 'Third, a word')
    await expect.poll(() => s.up.has('small.bin')).toBe(true)
    await s.bring('small.bin')
    await s.p.waitForTimeout(400)
    expect(await s.waiting()).toEqual([])
    expect(await s.hub()).toEqual([])
    hold = false
    await expect.poll(s.waiting).toEqual(['First', 'Second', 'Third, a word'])
    await s.bring('big.bin')
    await expect.poll(s.hub).toEqual([['First', 'big.bin'], ['Second', 'small.bin'], ['Third, a word']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a hub that keeps no order is told of the first alone: a small file does not arrive before the big one', async () => {
  const s = await scene('No order there')
  try {
    await s.context.route('**/client/state*', async (r) => {
      const res = await wholeState(r), state = await res.json() as { features: string[] }
      await r.fulfill({ response: res, json: { ...state, features: state.features.filter((w) => w !== 'send-in-order') } })
    })
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await box(s.p).waitFor()
    await s.add(s.p, ['big.bin', 1_500_000])
    await s.say(s.p, 'First')
    await expect.poll(s.waiting).toEqual(['First'])
    await s.add(s.p, ['small.bin', 270_000])
    await s.say(s.p, 'Second')
    await expect.poll(() => s.up.has('small.bin')).toBe(true)
    await s.p.waitForTimeout(400)
    expect(await s.waiting()).toEqual(['First'])
    await s.bring('small.bin')
    await s.p.waitForTimeout(400)
    expect(await s.hub()).toEqual([])
    await s.bring('big.bin')
    // Its turn now: the hub is told of it, and has its file already.
    await expect.poll(s.hub).toEqual([['First', 'big.bin'], ['Second', 'small.bin']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
    expect(s.asked).toEqual(['POST /when-uploaded', 'POST /when-uploaded'])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the first is taken back: what he sent behind it goes, and it does not', async () => {
  const s = await scene('First taken back')
  try {
    await s.add(s.p, ['big.bin', 1_500_000])
    await s.say(s.p, 'Back to me')
    await s.say(s.p, 'This one goes')
    await expect.poll(s.waiting).toEqual(['Back to me', 'This one goes'])
    await row(s.p, 'Back to me').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(s.hub).toEqual([['This one goes']])
    await expect.poll(() => box(s.p).inputValue()).toBe('Back to me')
    s.gate.open = true
    await expect.poll(() => busy(s.p)).toBe(0)
    await s.p.waitForTimeout(300)
    expect(await s.hub()).toEqual([['This one goes']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('two windows on the chat: both are done with it when the hub has sent it, whichever hears of it first', async () => {
  const s = await scene('Two windows')
  try {
    const other = await s.context.newPage()
    await visit(other, s.id)
    await s.add(s.p, ['both.bin', 900_000])
    await s.say(s.p, 'Seen twice')
    await expect.poll(s.waiting).toEqual(['Seen twice'])
    await row(other, 'Seen twice').waitFor()
    await s.bring('both.bin')
    for (const p of [s.p, other]) {
      await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
      expect(await row(p, 'Seen twice').count()).toBe(1)
    }
    await expect.poll(() => keptHere(s.p)).toBe(0)
    await expect.poll(() => holding(s.p)).toBe(0)
    const begun = s.begun.length
    s.gate.open = true
    await s.p.waitForTimeout(500)
    expect(s.begun.length).toBe(begun)
    expect(await s.hub()).toEqual([['Seen twice', 'both.bin']])

    // The other one hears of it alone, and clears it from the device.
    s.gate.open = false
    await s.add(s.p, ['alone.bin', 900_000])
    await s.say(s.p, 'Heard there')
    await expect.poll(s.waiting).toEqual(['Heard there'])
    expect(await holding(s.p)).toBe(1)
    await other.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('outbox:send:')) localStorage.removeItem(k) })
    await expect.poll(() => holding(s.p)).toBe(0)
    s.gate.open = true
    await s.p.waitForTimeout(500)
    expect(s.up.get('alone.bin')!.bytes.filter((at) => at > 0)).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('Cancel after the hub was told: words and file are in the box, the file goes on up there, and nothing is sent until he sends it', async () => {
  const s = await scene('Cancelled')
  try {
    await s.add(s.p, ['draft.bin', 800_000])
    await s.say(s.p, 'Not yet')
    await expect.poll(s.waiting).toEqual(['Not yet'])
    await row(s.p, 'Not yet').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(s.p).inputValue()).toBe('Not yet')
    await expect.poll(() => tiles(s.p)).toEqual(['draft.bin'])
    expect(await s.waiting()).toEqual([])
    const begun = s.begun.length
    s.gate.open = true
    await expect.poll(() => busy(s.p)).toBe(0)
    await s.p.waitForTimeout(400)
    expect(await s.hub()).toEqual([])
    expect(s.begun.length).toBe(begun)
    await expect.poll(() => keptHere(s.p)).toBe(0)
    await box(s.p).fill('Now')
    await box(s.p).press('Enter')
    await expect.poll(s.hub).toEqual([['Now', 'draft.bin']])
  } finally { await s.end() }
}, 60_000)

for (const how of ['the page stays', 'the page is loaded again'] as const) {
  test.skipIf(!behaviour)(`Cancel while the hub does not answer, ${how}: he has it back at once, and no byte of the file goes up before the hub has let go of it`, async () => {
    const s = await scene(`Cancelled away, ${how}`)
    try {
      await s.add(s.p, ['away.bin', 800_000])
      await s.say(s.p, 'Never')
      await expect.poll(s.waiting).toEqual(['Never'])
      let away = true
      await s.context.route('**/messages/when-uploaded/*', (r) => (away ? r.abort() : r.continue()))
      await row(s.p, 'Never').getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => box(s.p).inputValue()).toBe('Never')
      await expect.poll(() => tiles(s.p)).toEqual(['away.bin'])
      if (how === 'the page is loaded again') {
        await s.p.reload({ waitUntil: 'domcontentloaded' })
        await expect.poll(() => tiles(s.p)).toEqual(['away.bin'])
      }
      s.gate.open = true
      await s.p.waitForTimeout(1_500)
      // What was on the line as he pressed can still arrive; nothing goes after it.
      expect(s.up.get('away.bin')!.bytes.filter((at) => at > 0)).toEqual([])
      expect(await s.waiting()).toEqual(['Never'])
      expect(await s.hub()).toEqual([])
      away = false
      await expect.poll(s.waiting, { timeout: 20_000 }).toEqual([])
      await expect.poll(() => busy(s.p), { timeout: 20_000 }).toBe(0)
      expect(s.up.get('away.bin')!.bytes.some((at) => at > 0)).toBe(true)
      await s.p.waitForTimeout(400)
      expect(await s.hub()).toEqual([])
      expect(await box(s.p).inputValue()).toBe('Never')
      await expect.poll(() => keptHere(s.p)).toBe(0)
    } finally { await s.end() }
  }, 90_000)
}

test.skipIf(!behaviour)('the page ended before the hub had answered his Cancel: the next one takes it back', async () => {
  const s = await scene('Ended in Cancel')
  try {
    await s.add(s.p, ['late.bin', 800_000])
    await s.say(s.p, 'Take this back')
    await expect.poll(s.waiting).toEqual(['Take this back'])
    // What his press leaves on the device before anything else comes of it.
    await s.p.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('outbox:send:'))!, o = JSON.parse(localStorage.getItem(key)!)
      localStorage.setItem(`outbox:let-go:${o.nonce}`, JSON.stringify({ owner: o.owner, nonce: o.nonce, channelId: o.channelId, keys: o.files.map((f: { key: string }) => f.key) }))
    })
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => box(s.p).inputValue(), { timeout: 15_000 }).toBe('Take this back')
    await expect.poll(() => tiles(s.p)).toEqual(['late.bin'])
    s.gate.open = true
    await expect.poll(() => busy(s.p), { timeout: 15_000 }).toBe(0)
    await s.p.waitForTimeout(400)
    expect(await s.hub()).toEqual([])
    expect(await s.waiting()).toEqual([])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('Cancel that comes too late: the message stands, nothing of it is in the box, and he is told', async () => {
  const s = await scene('Too late')
  try {
    await s.add(s.p, ['gone.bin', 800_000])
    await s.say(s.p, 'Already on its way')
    await expect.poll(s.waiting).toEqual(['Already on its way'])
    // The hub has the last byte as he presses, and its word of that is still on the way to him.
    let hold = true
    await s.context.route('**/messages/when-uploaded/*', async (r) => { await s.bring('gone.bin'); await expect.poll(s.hub).toHaveLength(1); hold = false; await r.continue() })
    await row(s.p, 'Already on its way').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => hold).toBe(false)
    await s.p.getByText('It was already sent.').first().waitFor()
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(s.p, 'Already on its way').count()).toBe(1)
    expect(await box(s.p).inputValue()).toBe('')
    expect(await tiles(s.p)).toEqual([])
    expect(await s.hub()).toEqual([['Already on its way', 'gone.bin']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a word behind a film, both refused, and the word deleted by him: the hub does not send it later either', async () => {
  const s = await scene('Word refused')
  try {
    await s.add(s.p, ['film.bin', 600_000])
    await s.say(s.p, 'The film')
    await s.say(s.p, 'The word')
    await expect.poll(s.waiting).toEqual(['The film', 'The word'])
    const api = f.hub.api as unknown as { post: (...a: unknown[]) => Promise<unknown> }, post = api.post
    api.post = async () => { throw new Error('a fault of the hub') }
    try {
      s.gate.open = true
      await row(s.p, 'The word').getByRole('button', { name: 'Delete' }).first().click({ timeout: 15_000 })
      await expect.poll(s.waiting).toEqual(['The film'])
    } finally { api.post = post }
    await (f.hub.waitingSends as unknown as { look: () => Promise<void> }).look()
    await expect.poll(s.hub).toEqual([['The film', 'film.bin']])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('refused when its files are up, and deleted by him: the hub does not send it later either', async () => {
  const s = await scene('Refused')
  try {
    await s.add(s.p, ['refused.bin', 600_000])
    await s.say(s.p, 'Refused')
    await expect.poll(s.waiting).toEqual(['Refused'])
    // The hub cannot post for a while: its own try leaves the message waiting, the page's is refused.
    const api = f.hub.api as unknown as { post: (...a: unknown[]) => Promise<unknown> }, post = api.post
    api.post = async () => { throw new Error('a fault of the hub') }
    s.gate.open = true
    const failed = row(s.p, 'Refused')
    await failed.getByRole('button', { name: 'Delete' }).first().click({ timeout: 15_000 })
    await expect.poll(s.waiting).toEqual([])
    api.post = post
    await (f.hub.waitingSends as unknown as { look: () => Promise<void> }).look()
    expect(await s.hub()).toEqual([])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the page ended in his Cancel, and the hub had sent it by then: the next one is done with it in any chat, and what waited behind it goes', async () => {
  const s = await scene('Ended too late')
  try {
    await s.add(s.p, ['late.bin', 800_000])
    await s.say(s.p, 'Sent by then')
    await expect.poll(s.waiting).toEqual(['Sent by then'])
    await s.say(s.p, 'Behind it')
    await s.p.evaluate(() => {
      const o = Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).map((k) => JSON.parse(localStorage.getItem(k)!)).find((o) => o.files)!
      localStorage.setItem(`outbox:let-go:${o.nonce}`, JSON.stringify({ owner: o.owner, nonce: o.nonce, channelId: o.channelId, keys: o.files.map((f: { key: string }) => f.key) }))
    })
    await s.p.close()
    await s.bring('late.bin')
    // The word behind it too, where the hub had been told of that one before the page ended.
    await expect.poll(async () => (await s.hub())[0]).toEqual(['Sent by then', 'late.bin'])
    const p = await s.context.newPage()
    await visit(p, f.demo.thread.id)
    await expect.poll(s.hub, { timeout: 15_000 }).toEqual([['Sent by then', 'late.bin'], ['Behind it']])
    await expect.poll(() => keptHere(p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

// In the iPhone and iPad app: iOS sends the file while the page stands still (web/src/away-files.ts).
const sendInApp = async (p: Page, words: string) => { await box(p).fill(words); await p.getByRole('button', { name: 'Send', exact: true }).click(); await expect.poll(() => box(p).inputValue()).toBe('') }

test.skipIf(!behaviour)('in the app, a file he sent is put aside with it, from what the hub lacks; iOS brings the rest, and the hub sends the message', async () => {
  const s = await scene('Put aside', true)
  try {
    s.gate.parts = 2
    await s.add(s.p, ['film.bin', 3_000_000])
    await expect.poll(() => s.up.get('film.bin')?.bytes.length).toBe(2)
    await s.p.waitForTimeout(400)
    // It lies in the box: he may still take it out.
    expect(s.app.said).toEqual([])
    await sendInApp(s.p, 'From the train')
    const id = s.up.get('film.bin')!.id, whole = s.files.get('film.bin')!
    await expect.poll(() => { const k = s.app.kept.get(id); return k && k.from + k.bytes.length }).toBe(whole.length)
    const { from, bytes, size } = s.app.kept.get(id)!
    expect(size).toBe(whole.length)
    // What the hub had by then is not copied.
    expect(from).toBeGreaterThan(0)
    expect(bytes.equals(whole.subarray(from))).toBe(true)
    expect(s.app.said).toEqual(Array(Math.ceil(bytes.length / 1024 / 1024)).fill('piece'))
    await s.p.close()
    expect(await s.iosBrings('film.bin')).toMatchObject({ have: whole.length })
    await expect.poll(s.hub).toEqual([['From the train', 'film.bin']])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('in the app, the page sends the files itself: each is let go of as it is up, and a small file is never put aside', async () => {
  const s = await scene('Let go when up', true)
  try {
    await s.add(s.p, ['film.bin', 2_000_000], ['song.bin', 1_500_000], ['small.bin', 20_000])
    await sendInApp(s.p, 'Here all the time')
    const names = () => ['film.bin', 'song.bin', 'small.bin'].filter((name) => s.app.kept.has(s.up.get(name)?.id ?? ''))
    await expect.poll(() => [...s.app.kept.values()].filter((k) => k.from + k.bytes.length === k.size).length).toBe(2)
    expect(names()).toEqual(['film.bin', 'song.bin'])
    expect(s.app.said).toEqual(Array(4).fill('piece'))
    s.gate.by.push('film.bin')
    await expect.poll(names).toEqual(['song.bin'])
    expect(await s.hub()).toEqual([])
    s.gate.open = true
    await expect.poll(s.hub).toEqual([['Here all the time', 'film.bin', 'song.bin', 'small.bin']])
    await expect.poll(names).toEqual([])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('in the app, taken back while it is still being put aside: no piece comes after the word to let go, and the file goes on up in the box', async () => {
  const s = await scene('Taken back there', true)
  try {
    s.app.slow = 300
    await s.add(s.p, ['film.bin', 5_000_000])
    await sendInApp(s.p, 'Not this one')
    await expect.poll(() => s.app.said.length).toBeGreaterThan(0)
    await row(s.p, 'Not this one').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(s.p).inputValue()).toBe('Not this one')
    await expect.poll(s.waiting).toEqual([])
    await expect.poll(() => tiles(s.p)).toEqual(['film.bin'])
    expect(await busy(s.p)).toBe(1)
    s.gate.open = true
    await expect.poll(() => busy(s.p), { timeout: 15_000 }).toBe(0)
    await s.p.waitForTimeout(700)
    expect(s.app.said.lastIndexOf('piece')).toBeLessThan(s.app.said.indexOf('let go'))
    expect(s.app.kept.size).toBe(0)
    expect(await tiles(s.p)).toEqual(['film.bin'])
    expect(s.up.get('film.bin')!.bytes.length).toBeGreaterThan(1)
    expect(await s.hub()).toEqual([])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('in the app, taken back and iOS does not say that it let go: he has it back, and the page sends no byte beside it until iOS has', async () => {
  const s = await scene('iOS keeps it', true)
  try {
    await s.add(s.p, ['film.bin', 2_000_000])
    await sendInApp(s.p, 'Wait for iOS')
    await expect.poll(s.waiting).toEqual(['Wait for iOS'])
    s.app.stuck = true
    await row(s.p, 'Wait for iOS').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(s.p).inputValue()).toBe('Wait for iOS')
    await expect.poll(() => tiles(s.p)).toEqual(['film.bin'])
    s.gate.open = true
    await s.p.waitForTimeout(1_000)
    expect(s.up.get('film.bin')!.bytes.filter((at) => at > 0)).toEqual([])
    expect(await tiles(s.p)).toEqual(['film.bin'])
    s.app.stuck = false
    await expect.poll(() => busy(s.p), { timeout: 40_000 }).toBe(0)
    expect(await s.hub()).toEqual([])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 90_000)

for (const clock of ['goes on', 'stood still, as on a phone that sleeps']) test.skipIf(!behaviour)(`back after iOS brought the file and the hub sent the message, and the page has not heard (its clock ${clock}): it asks, and begins nothing again`, async () => {
  const s = await scene('Back again')
  try {
    let quiet = false
    await s.context.routeWebSocket((url) => url.pathname.endsWith('/client/events'), (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((m) => server.send(m))
      server.onMessage((m) => { if (!quiet) ws.send(m) })
    })
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await box(s.p).waitFor()
    await s.add(s.p, ['film.bin', 900_000])
    await s.say(s.p, 'While I was away')
    await expect.poll(s.waiting).toEqual(['While I was away'])
    // The line goes, and nothing the hub says arrives.
    quiet = true
    if (clock !== 'goes on') await s.p.evaluate(() => { const at = performance.now(); performance.now = () => at })
    let cut = true
    await s.context.route('**/client/uploads/parts**', (r) => (cut ? r.abort() : r.fallback()))
    s.gate.open = true
    await s.p.waitForTimeout(3_200)
    await s.bring('film.bin')
    await expect.poll(s.hub).toEqual([['While I was away', 'film.bin']])
    const begun = s.begun.length
    cut = false
    await expect.poll(() => keptHere(s.p), { timeout: 40_000 }).toBe(0)
    await s.p.waitForTimeout(500)
    expect(s.begun.length).toBe(begun)
    expect(await s.hub()).toEqual([['While I was away', 'film.bin']])
    await expect.poll(() => s.p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(await row(s.p, 'While I was away').count()).toBe(1)
  } finally { await s.end() }
}, 90_000)

// A voice note (web/src/voice-outbox.ts) goes the same way: the hub has its message before its bytes.
const spoken = async (p: Page, ms = 900) => {
  const mic = p.locator('.composer .mic'), finger = p.viewportSize()!.width < 768 && await p.context().newCDPSession(p)
  const touch = async (type: 'touchStart' | 'touchEnd') => {
    const at = (await mic.boundingBox())!
    if (finger) await finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] })
  }
  if (finger) await touch('touchStart')
  else await mic.click()
  await p.locator('.recording-label[aria-busy=false]').waitFor()
  await p.waitForTimeout(ms)
  if (finger) await touch('touchEnd')
  else await p.getByRole('button', { name: 'Send voice message' }).click()
  await p.locator('.message .voice-message').first().waitFor()
}
const NOTE = 'voice-message.ogg'
const own = (p: Page) => p.locator('.message .voice-message').count()
const settled = (p: Page) => expect.poll(() => p.locator('.message:is(.uploading, .sending, .waiting, .unsent)').count(), { timeout: 20_000 }).toBe(0)
// Without ffmpeg the hub keeps a note as it was recorded, under another name.
const sounds = test.skipIf(!behaviour || engine !== 'chromium' || spawnSync('ffmpeg', ['-version']).status !== 0)

sounds('a voice note, and the phone is put away before it is up: iOS brings it, the hub sends it, and the page opened again sends nothing more', async () => {
  const s = await scene('Spoken and away', true)
  try {
    await spoken(s.p)
    await expect.poll(s.waiting).toEqual([''])
    const [file, { id }] = [...s.up][0]!
    await expect.poll(() => s.app.kept.get(id)?.bytes.length).toBe(s.app.kept.get(id)?.size)
    await s.p.close()
    await s.iosBrings(file)
    await expect.poll(s.hub).toEqual([['', NOTE]])
    const [message] = (await reader.json<{ messages: Array<{ flags: number; attachments: Array<{ duration_secs?: number; waveform?: string; content_type: string }> }> }>(`/client/channels/${s.id}/messages`)).messages.filter((m) => m.attachments.length)
    expect(message!.attachments[0]).toMatchObject({ content_type: 'audio/ogg', duration_secs: expect.any(Number), waveform: expect.stringMatching(/.+/) })
    const begun = s.begun.length, p = await s.context.newPage()
    await visit(p, s.id)
    await expect.poll(() => own(p)).toBe(1)
    await settled(p)
    await p.waitForTimeout(1_000)
    expect(s.begun.length).toBe(begun)
    expect(await s.hub()).toEqual([['', NOTE]])
  } finally { await s.end() }
}, 60_000)

sounds('a voice note is up and the page stands still before it sends the message: the hub has sent it', async () => {
  const s = await scene('Between the two')
  try {
    s.gate.open = true
    await s.context.route('**/messages', (r) => (r.request().method() === 'POST' ? new Promise<void>(() => {}) : r.fallback()))
    await spoken(s.p)
    await expect.poll(s.hub).toEqual([['', NOTE]])
    await settled(s.p)
    expect(await own(s.p)).toBe(1)
  } finally { await s.end() }
}, 60_000)

sounds('a voice note while the page stays: one message, and the hub is told before the first byte', async () => {
  const s = await scene('Stays open')
  try {
    await spoken(s.p)
    await expect.poll(s.waiting).toEqual([''])
    expect([...s.up.values()][0]!.bytes).toEqual([])
    s.gate.open = true
    await expect.poll(s.hub).toEqual([['', NOTE]])
    await settled(s.p)
    await s.p.waitForTimeout(500)
    expect(await own(s.p)).toBe(1)
    expect(await s.hub()).toEqual([['', NOTE]])
    expect(s.begun.length).toBe(1)
    await expect.poll(s.waiting).toEqual([])
  } finally { await s.end() }
}, 60_000)

sounds('a voice note, loaded again while it goes up: it is there once', async () => {
  const s = await scene('Loaded again')
  try {
    await spoken(s.p)
    await expect.poll(s.waiting).toEqual([''])
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => s.begun.length, { timeout: 20_000 }).toBe(2)
    s.gate.open = true
    await expect.poll(s.hub).toEqual([['', NOTE]])
    await settled(s.p)
    expect(await own(s.p)).toBe(1)
    expect(await s.hub()).toEqual([['', NOTE]])
  } finally { await s.end() }
}, 60_000)

for (const late of [false, true]) sounds(`a voice note the line held back, and he deletes it ${late ? 'when the hub has sent it: it stands, and he is told' : 'before the hub has it: iOS brings it all the same, and nothing is sent'}`, async () => {
  const s = await scene(`Deleted ${late ? 'too late' : 'in time'}`, true)
  try {
    let quiet = false
    await s.context.routeWebSocket((url) => url.pathname.endsWith('/client/events'), (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((m) => server.send(m))
      server.onMessage((m) => { if (!quiet) ws.send(m) })
    })
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await box(s.p).waitFor()
    // The hub hears of the message, and no byte of the note leaves the page.
    let cut = true
    await s.context.route('**/client/uploads/parts/**', (r) => (cut ? r.abort() : r.fallback()))
    await spoken(s.p)
    await expect.poll(s.waiting).toEqual([''])
    const [file, { id }] = [...s.up][0]!
    await expect.poll(() => s.app.kept.get(id)?.bytes.length).toBe(s.app.kept.get(id)?.size)
    await s.p.locator('.message .send-waiting').waitFor({ timeout: 30_000 })
    if (late) {
      quiet = true
      await s.iosBrings(file)
      await expect.poll(s.hub).toEqual([['', NOTE]])
    }
    await s.p.locator('.message.waiting .author').click({ button: 'right' })
    await s.p.locator('.message-sheet, .menu-sheet, [role=menu], [role=dialog]').getByText('Delete', { exact: true }).click()
    if (late) {
      await s.p.getByText('It was already sent.').waitFor()
      quiet = cut = false
      await settled(s.p)
      expect(await own(s.p)).toBe(1)
    } else {
      await expect.poll(() => own(s.p)).toBe(0)
      await expect.poll(s.waiting).toEqual([])
      expect(s.app.said.at(-1)).toBe('let go')
      cut = false
      s.gate.open = true
    }
    await s.p.waitForTimeout(3_000)
    expect(await s.hub()).toEqual(late ? [['', NOTE]] : [])
    await expect.poll(() => keptHere(s.p)).toBe(0)
  } finally { await s.end() }
}, 90_000)

sounds('a hub that takes no voice note in parts gets it as before', async () => {
  const s = await scene('An older hub')
  try {
    await s.context.route('**/client/state*', async (r) => {
      const res = await wholeState(r), state = await res.json() as { features: string[] }
      await r.fulfill({ response: res, json: { ...state, features: state.features.filter((w) => w !== 'voice-in-parts') } })
    })
    await s.p.reload({ waitUntil: 'domcontentloaded' })
    await box(s.p).waitFor()
    await spoken(s.p)
    await expect.poll(s.hub).toEqual([['', NOTE]])
    await settled(s.p)
    expect(s.begun).toEqual([])
    expect(s.asked).toEqual(['POST /'])
  } finally { await s.end() }
}, 60_000)

sounds('a film, a voice note and a word in a row, and the phone is put away: the hub sends all three in his order', async () => {
  const s = await scene('One order', true)
  try {
    await s.add(s.p, ['film.bin', 2_000_000])
    await sendInApp(s.p, 'First')
    await expect.poll(s.waiting).toEqual(['First'])
    await spoken(s.p)
    await expect.poll(s.waiting).toEqual(['First', ''])
    await sendInApp(s.p, 'Third')
    await expect.poll(s.waiting).toEqual(['First', '', 'Third'])
    const note = [...s.up.keys()].find((name) => name !== 'film.bin')!
    for (const { id } of s.up.values()) await expect.poll(() => { const k = s.app.kept.get(id); return k && k.from + k.bytes.length === k.size }).toBe(true)
    await s.p.close()
    await s.iosBrings(note)
    await new Promise((done) => setTimeout(done, 600))
    expect(await s.hub()).toEqual([])
    await s.iosBrings('film.bin')
    await expect.poll(s.hub).toEqual([['First', 'film.bin'], ['', NOTE], ['Third']])
    const p = await s.context.newPage()
    await visit(p, s.id)
    await expect.poll(() => own(p)).toBe(1)
    await settled(p)
    expect(await s.hub()).toHaveLength(3)
  } finally { await s.end() }
}, 60_000)

for (const older of [false, true]) sounds(`a long voice note and a short one after it, to ${older ? 'an older hub' : 'this hub'}: the short one does not arrive first`, async () => {
  const s = await scene(`Long, then short ${older}`)
  try {
    s.gate.open = true
    if (older) {
      await s.context.route('**/client/state*', async (r) => {
        const res = await wholeState(r), state = await res.json() as { features: string[] }
        await r.fulfill({ response: res, json: { ...state, features: state.features.filter((w) => w !== 'voice-in-parts') } })
      })
      await s.p.reload({ waitUntil: 'domcontentloaded' })
      await box(s.p).waitFor()
    }
    let first: string | undefined, free = false
    await s.context.route(older ? '**/client/uploads' : '**/client/uploads/parts/**', async (r) => {
      first ??= r.request().url() + (older ? r.request().postDataBuffer()?.length : '')
      if (r.request().url() + (older ? r.request().postDataBuffer()?.length : '') === first) while (!free) await new Promise((done) => setTimeout(done, 30))
      await r.fallback()
    })
    await spoken(s.p, 3_000)
    await expect.poll(() => first).toBeTruthy()
    await spoken(s.p, 1_000)
    await expect.poll(() => own(s.p)).toBe(2)
    await s.p.waitForTimeout(2_000)
    expect(await s.hub()).toEqual([])
    free = true
    await expect.poll(s.hub, { timeout: 20_000 }).toEqual([['', NOTE], ['', NOTE]])
    const said = (await reader.json<{ messages: Array<{ attachments: Array<{ duration_secs: number }> }> }>(`/client/channels/${s.id}/messages`)).messages.flatMap((m) => m.attachments.map((a) => a.duration_secs > 2))
    expect(said).toEqual([true, false])
    await settled(s.p)
  } finally { await s.end() }
}, 60_000)
