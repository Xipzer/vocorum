// He presses Send and puts the phone away: the page tells the hub of the message before its files are up, and the hub
// sends it when it has them (web/src/when-uploaded.ts, src/waiting-sends.ts). The page and the hub together: the phone's
// own sending of the bytes, with the page away, is stood in for by `bring`.
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type http from 'node:http'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, wholeState, type TestDevice } from './helpers.ts'

let f: Fold, reader: TestDevice
beforeAll(async () => { if (behaviour) { f = await startFold(); reader = await pairedDevice(f.hub, 'reader') } }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const row = (p: Page, words: string) => p.locator('.message').filter({ hasText: words })
const tiles = (p: Page) => p.locator('.composer-box .upload-tile').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')))
const keptHere = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => /^outbox:(send|let-go):/.test(k)).length)
// The windows that send files up hold a lock for each message.
const holding = (p: Page) => p.evaluate(async () => (await navigator.locks.query()).held!.filter((l) => l.name!.startsWith('vocorum-files:')).length)
const visit = async (p: Page, id: string) => { await f.go(p, `#/c/${id}`); await box(p).waitFor() }

// A thread of its own, and a gate where the bytes of an upload come in: closed until `open`, but for the names it lets by.
async function scene(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  const parts = f.hub.attachments.parts, take = parts.part, begin = parts.begin
  const gate = { open: false, by: [] as string[] }, up = new Map<string, { id: string; device: string; bytes: number[] }>(), begun: string[] = []
  parts.begin = async (input) => {
    const said = await begin.call(parts, input), file = decodeURIComponent(input.filename)
    begun.push(file)
    up.set(file, { id: said.id, device: input.device, bytes: up.get(file)?.bytes ?? [] })
    return said
  }
  let over = false
  parts.part = async (id, device, at, req, again) => {
    const [file, one] = [...up].find(([, u]) => u.id === id)!
    while (!gate.open && !gate.by.includes(file)) {
      if (over || req.destroyed) return { ok: false, have: at }
      await new Promise((done) => setTimeout(done, 30))
    }
    one.bytes.push(at)
    return take.call(parts, id, device, at, req, again)
  }
  const p = await f.page('desktop'), context = p.context()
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
  const waiting = async () => (await f.hub.store.db.execute({ sql: "SELECT body FROM waiting_sends WHERE channel_id = ? AND error IS NOT 'taken back' ORDER BY created_at", args: [thread.id] })).rows.map((r) => (JSON.parse(String(r['body'])) as { content: string }).content)
  const hub = async () => (await reader.json<{ messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }>(`/client/channels/${thread.id}/messages`)).messages
    .filter((m) => m.content !== 'Ready').map((m) => [m.content, ...m.attachments.map((a) => a.filename)])
  return { p, context, id: thread.id, gate, up, begun, asked, add, say, bring, waiting, hub, end: async () => { over = true; Object.assign(parts, { part: take, begin }); await context.close() } }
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
    await expect.poll(() => s.p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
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
    await expect.poll(() => s.p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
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
      await expect.poll(() => s.p.locator('.composer-box .upload-tile.busy').count(), { timeout: 20_000 }).toBe(0)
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
    await expect.poll(() => s.p.locator('.composer-box .upload-tile.busy').count(), { timeout: 15_000 }).toBe(0)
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
