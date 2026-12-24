// What he sent while the hub could not be reached stands in the order he sent it, also after a restart, and reaches
// the hub in that order. Voice notes and typed messages are kept by two lists (voice-outbox.ts, outbox.ts): put back
// one list after the other, a photo sent after a note stood above it. Synthetic files and the browser's own test tone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, startFold, behaviour, type Fold } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium' // The only one with a made microphone.
let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const note = async (p: Page) => {
  await p.getByRole('button', { name: 'Record a voice message' }).click()
  await p.locator('.recording-label').waitFor()
  await p.waitForTimeout(1200)
  await p.keyboard.press('Enter')
  await p.locator('.recording-label').waitFor({ state: 'detached' })
}
const hub = (p: Page, id: string) => p.evaluate((id) => fetch(`/client/channels/${id}/messages?limit=50`).then((r) => r.json()).then((j: { messages: Array<{ content: string; flags?: number }> }) => j.messages.filter((m) => m.content !== 'Ready').map((m) => ((m.flags ?? 0) & 8192 ? 'note' : /photo|words/.exec(m.content)?.[0]))), id)
const type = async (p: Page, words: string, file?: string) => {
  if (file) await p.locator('.composer > input[type=file]').first().setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from('some bytes') })
  await box(p).fill(words)
  await box(p).press('Enter')
  await expect.poll(() => box(p).inputValue()).toBe('')
}

test.skipIf(!ready)('notes, files and words sent with the hub away keep their order through a restart, and arrive in it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sent with the hub away' })
  await thread.send('Ready')
  const p = await f.page('desktop')
  let away = true
  await p.context().route(/\/client\/(uploads(\/parts)?|channels\/\d+\/messages(\/when-uploaded)?)(\?|$)/, (r) => (away && r.request().method() === 'POST' ? r.abort() : r.fallback()))
  const shown = () => p.locator('.chat-history .message').evaluateAll((all) => all.filter((el) => !el.textContent!.includes('Ready')).map((el) => (el.querySelector('.voice-message') ? 'note' : /photo|words/.exec(el.textContent!)?.[0] ?? el.textContent)))
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await note(p)
    await type(p, 'the photo', 'photo.txt')
    await note(p)
    await type(p, 'the words')
    const order = ['note', 'photo', 'note', 'words']
    await expect.poll(shown).toEqual(order)
    await p.waitForTimeout(800) // Both lists have it on the device.
    await p.reload()
    await expect.poll(async () => (await shown()).length).toBe(4)
    expect(await shown()).toEqual(order)
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(async () => (await hub(p, thread.id)).length, { timeout: 45_000 }).toBe(4)
    expect(await hub(p, thread.id)).toEqual(order)
  } finally { await p.context().close() }
}, 120_000)

// A gate at the hub's door: `voice` and `file` say what becomes of an upload of that kind.
async function scene(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  const p = await f.page('desktop'), gate: Record<'voice' | 'file', 'open' | 'shut' | 'lost' | 'refused'> = { voice: 'open', file: 'open' }
  let over = false
  await p.context().route('**/client/uploads**', async (r) => {
    const kind = decodeURIComponent(r.request().headers()['x-filename'] ?? '').startsWith('photo') ? 'file' : 'voice'
    while (gate[kind] === 'shut' && !over) await new Promise((go) => setTimeout(go, 50))
    if (over || gate[kind] === 'lost') return r.abort().catch(() => {})
    if (gate[kind] === 'refused') return r.fulfill({ status: 403, json: { message: 'Not here' } })
    await r.fallback()
  })
  await f.go(p, `#/c/${thread.id}`)
  await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
  return { p, gate, id: thread.id, end: async () => { over = true; await p.context().close() } }
}
const row = (p: Page, words: string) => p.locator('.message').filter({ hasText: words })

test.skipIf(!ready)('words sent while the note before them goes up wait for it, and say so when it takes long', async () => {
  const s = await scene('Words after a note'), { p, gate } = s
  try {
    gate.voice = 'shut'
    await note(p)
    await type(p, 'the words')
    await row(p, 'the words').getByText('Sends after the message above').waitFor()
    expect(await hub(p, s.id)).toEqual([])
    gate.voice = 'open'
    await expect.poll(() => hub(p, s.id), { timeout: 20_000 }).toEqual(['note', 'words'])
    expect(await p.getByText('Sends after the message above').count()).toBe(0)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!ready)('a file sent after a note that takes long says one thing: that it goes after it', async () => {
  const s = await scene('A file after a note'), { p, gate } = s
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    gate.voice = 'shut'
    await note(p)
    await type(p, 'the photo', 'photo.txt')
    await row(p, 'the photo').getByText('Sends after the message above').waitFor()
    expect(await row(p, 'the photo').locator('.send-waiting').count()).toBe(1)
    gate.voice = 'open'
    await expect.poll(() => hub(p, s.id), { timeout: 20_000 }).toEqual(['note', 'photo'])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!ready)('a note sent while the files before it go up waits for them', async () => {
  const s = await scene('A note after a file'), { p, gate } = s
  try {
    gate.file = 'shut'
    await type(p, 'the photo', 'photo.txt')
    await note(p)
    await p.locator('.message').filter({ has: p.locator('.voice-message') }).getByText('Sends after the message above').waitFor()
    expect(await hub(p, s.id)).toEqual([])
    gate.file = 'open'
    await expect.poll(() => hub(p, s.id), { timeout: 20_000 }).toEqual(['photo', 'note'])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!ready)('a note that answers a message takes the reply with it as it is sent: what is typed while it goes up answers nothing', async () => {
  const s = await scene('A note that answers'), { p, gate } = s
  try {
    gate.voice = 'shut'
    const asked = p.locator('.messages .message').filter({ hasText: 'Ready' }).first()
    await asked.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    const bar = p.locator('.footer .reply-bar')
    await bar.waitFor()
    await note(p)
    await bar.waitFor({ state: 'detached' })
    await type(p, 'the words')
    expect(await hub(p, s.id)).toEqual([])
    gate.voice = 'open'
    await expect.poll(() => hub(p, s.id), { timeout: 20_000 }).toEqual(['note', 'words'])
    const id = (await asked.getAttribute('id'))!.slice(2)
    expect((await f.hub.twin.prisma.message.findMany({ where: { channelId: s.id }, orderBy: { id: 'asc' } })).slice(-2).map((m) => m.messageReference && JSON.parse(m.messageReference).message_id)).toEqual([id, null])
  } finally { await s.end() }
}, 60_000)

for (const end of ['refused', 'lost'] as const) test.skipIf(!ready)(`a note that is ${end === 'refused' ? 'refused' : 'not taken by a hub in reach'} holds nothing back`, async () => {
  const s = await scene(`A note ${end}`), { p, gate } = s
  try {
    gate.voice = end
    await note(p)
    await type(p, 'the words')
    await expect.poll(() => hub(p, s.id), { timeout: 10_000 }).toEqual(['words'])
    gate.voice = 'open'
    if (end === 'refused') await p.locator('.message').filter({ has: p.locator('.voice-message') }).getByRole('button', { name: 'Retry' }).first().click()
    await expect.poll(() => hub(p, s.id), { timeout: 40_000 }).toEqual(['words', 'note'])
  } finally { await s.end() }
}, 90_000)

// Each upload of a note asks `say` what becomes of it.
async function notesDoor(p: Page, say: (nth: number) => 'open' | 'lost' | Promise<void>) {
  let nth = 0
  await p.context().route('**/client/uploads/parts?*', async (r) => {
    const what = say(nth++)
    if (what === 'lost') return r.abort().catch(() => {})
    if (what !== 'open') await what
    await r.fallback().catch(() => {})
  })
}
const chat = async (name: string) => { const t = await f.demo.kimaki.threads.create({ name }); await t.send('Ready'); return t.id }
const open = async (p: Page, id: string) => { await f.go(p, `#/c/${id}`); await p.getByRole('button', { name: 'Record a voice message' }).waitFor() }

test.skipIf(!ready)('where he sends what waits himself, Send all keeps the order too', async () => {
  const id = await chat('He sends it all himself'), p = await f.page('desktop', { 'send:hold': '1' })
  let away = true
  await p.context().route(/\/client\/(uploads(\/parts)?|channels\/\d+\/messages(\/when-uploaded)?)(\?|$)/, (r) => (away && r.request().method() === 'POST' ? r.abort() : r.fallback()))
  try {
    await open(p, id)
    await note(p)
    await type(p, 'the words')
    await row(p, 'the words').getByText('Waiting to send').waitFor({ timeout: 25_000 })
    await expect.poll(() => p.getByRole('button', { name: 'Send all' }).count(), { timeout: 25_000 }).toBeGreaterThan(0)
    away = false
    await row(p, 'the words').getByRole('button', { name: 'Send all' }).click()
    await expect.poll(async () => (await hub(p, id)).length, { timeout: 20_000 }).toBe(2)
    expect(await hub(p, id)).toEqual(['note', 'words'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('where he sends what waits himself, Send all also sends a note that stands behind words', async () => {
  const id = await chat('Words before the note'), p = await f.page('desktop', { 'send:hold': '1' })
  let away = true
  await p.context().route(/\/client\/(uploads(\/parts)?|channels\/\d+\/messages(\/when-uploaded)?)(\?|$)/, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    if (away) return r.abort()
    if (r.request().url().includes('/messages')) await new Promise((go) => setTimeout(go, 1_500)) // The note comes to its turn while these go.
    await r.fallback().catch(() => {})
  })
  try {
    await open(p, id)
    await type(p, 'the words')
    await note(p)
    await row(p, 'the words').getByText('Waiting to send').waitFor({ timeout: 25_000 })
    await expect.poll(() => p.getByRole('button', { name: 'Send all' }).count(), { timeout: 25_000 }).toBeGreaterThan(0)
    away = false
    await p.getByRole('button', { name: 'Send all' }).last().click()
    await expect.poll(() => hub(p, id), { timeout: 20_000 }).toEqual(['words', 'note'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a note whose next try came while another was going is tried again, and holds nothing back for good', async () => {
  const [one, two] = [await chat('One goes slowly'), await chat('Two waits')], p = await f.page('desktop')
  let release = () => {}
  const slow = new Promise<void>((go) => { release = go })
  // The first note is lost, then goes slowly; the second is lost meanwhile.
  await notesDoor(p, (nth) => (nth === 0 || nth === 2 ? 'lost' : nth === 1 ? slow : 'open'))
  try {
    await open(p, one)
    await note(p)
    await p.waitForTimeout(2_500)
    await open(p, two)
    await note(p)
    await p.waitForTimeout(5_000)
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await p.waitForTimeout(500)
    release()
    await expect.poll(() => hub(p, one), { timeout: 10_000 }).toEqual(['note'])
    await type(p, 'the words')
    await expect.poll(() => hub(p, two), { timeout: 15_000 }).toEqual(['note', 'words'])
  } finally { release(); await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a note the hub did not take holds nothing back while it is tried again', async () => {
  const id = await chat('Tried again'), p = await f.page('desktop')
  let release = () => {}
  const slow = new Promise<void>((go) => { release = go })
  await notesDoor(p, (nth) => (nth === 0 ? 'lost' : slow))
  try {
    await open(p, id)
    await note(p)
    await p.waitForTimeout(3_000)
    await type(p, 'the words')
    await expect.poll(() => hub(p, id), { timeout: 5_000 }).toEqual(['words'])
    release()
    await expect.poll(() => hub(p, id), { timeout: 15_000 }).toEqual(['words', 'note'])
  } finally { release(); await p.context().close() }
}, 60_000)
