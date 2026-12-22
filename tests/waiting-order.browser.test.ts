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
  await p.context().route(/\/client\/(uploads|channels\/\d+\/messages)(\?|$)/, (r) => (away && r.request().method() === 'POST' ? r.abort() : r.fallback()))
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
  await p.context().route('**/client/uploads*', async (r) => {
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
