// A model picked above a project channel's box goes with the message (`start`): the message is his own and stands in the
// channel, and the thread begins on it, whatever goes with it and whether the bot is there or not.
import type { Message } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
const runnable = behaviour && ready
// WebKit here has no microphone.
const speaks = runnable && engine === 'chromium'
const PICTURE = new URL('../web/public/icon-192.png', import.meta.url).pathname
const PICKED = { model: 'google/gemini-4-pro' }
const heard: string[] = [], commands: string[] = []

/** What the machine's bot can do, as it says so itself. */
async function says(features: string[]) {
  const said = await fetch(`${f.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
  expect(said.status).toBe(200)
  f.hub.events.send('MACHINES_UPDATE', await f.hub.sessions.machines(), { hubOwner: true })
}

beforeAll(async () => {
  if (!runnable) return
  f = await startFold()
  await kimakiModel(f.demo)
  await says(['delivery', 'start-model'])
  // As Kimaki does: a person's message in the project channel begins a thread on it.
  f.demo.bot.on('messageCreate', async (m: Message) => {
    if (m.author.bot || m.channelId !== f.demo.kimaki.id) return
    heard.push(m.id)
    const thread = await m.startThread({ name: m.content.slice(0, 40) || 'Voice note' })
    await thread.send('On it.')
  })
  f.demo.bot.on('interactionCreate', (i) => { if (i.isChatInputCommand()) commands.push(i.commandName) })
}, 120_000)
afterAll(async () => { if (runnable) await f.stop() })

type Sent = { id: string; content: string; flags?: number; author: { username: string }; attachments: unknown[]; start?: unknown; message_reference?: { message_id: string } }
const sent = async (p: Page, words: string) => (await p.evaluate(async (id) => ((await fetch(`/client/channels/${id}/messages`).then((r) => r.json())) as { messages: unknown[] }).messages, f.demo.kimaki.id) as Sent[]).filter((m) => m.content === words)
const box = (p: Page) => p.locator('.composer textarea').first(), pill = (p: Page) => p.locator('.new-thread-model .model-pill')

async function open(size: 'desktop' | 'phone' = 'desktop', before?: (p: Page) => Promise<unknown>) {
  const p = await f.page(size, { theme: 'dark' })
  await before?.(p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await expect.poll(() => pill(p).innerText()).toContain('Claude Fable 5.2')
  return p
}
async function pick(p: Page) {
  await pill(p).click()
  await p.getByRole('menuitem', { name: /^Google/ }).click()
  await p.getByRole('menuitemradio', { name: /Gemini 4 Pro/ }).click()
  await expect.poll(() => pill(p).innerText()).toContain('Gemini 4 Pro')
}
const microphone = (p: Page) => p.context().addInitScript(() => {
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext(), sound = audio.createOscillator(), out = audio.createMediaStreamDestination()
    sound.connect(out)
    sound.start()
    await audio.resume()
    return out.stream
  }
})
/** His one message, on the model he picked, with the card of its thread under it; and the next one begins on the channel's. */
async function begun(p: Page, words: string) {
  await expect.poll(async () => (await sent(p, words)).length, { timeout: 15_000 }).toBe(1)
  const [message] = await sent(p, words)
  expect(message).toMatchObject({ start: PICKED })
  await expect.poll(() => p.locator(`#m-${message!.id} .thread-card`).count(), { timeout: 15_000 }).toBe(1)
  await expect.poll(() => heard.filter((id) => id === message!.id).length).toBe(1)
  await expect.poll(() => pill(p).innerText()).toContain('Claude Fable 5.2')
  expect(commands.filter((name) => name === 'new-session')).toEqual([])
  return message!
}

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!runnable)(`${size}: words on a picked model stand in the channel with their thread's card, as on the channel's own`, async () => {
    const p = await open(size)
    try {
      await pick(p)
      await box(p).fill(`hi from the ${size}`)
      if (size === 'phone') await p.locator('.composer .send').click()
      else await box(p).press('Enter')
      const { id } = await begun(p, `hi from the ${size}`)
      expect(await p.locator(`#m-${id}`).innerText()).toContain(`hi from the ${size}`)
      expect(await box(p).inputValue()).toBe('')
      await box(p).fill(`and again from the ${size}`)
      if (size === 'phone') await p.locator('.composer .send').click()
      else await box(p).press('Enter')
      await expect.poll(async () => (await sent(p, `and again from the ${size}`)).length).toBe(1)
      expect((await sent(p, `and again from the ${size}`))[0]).not.toHaveProperty('start')
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!runnable)('a picture and a reply begin on the picked model too', async () => {
  const p = await open()
  try {
    await pick(p)
    await p.locator('.composer > input[type=file]').first().setInputFiles(PICTURE)
    await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(1)
    // It can be changed with a file in the box: nothing says that files begin on the channel's.
    expect(await pill(p).evaluate((el) => el.localName)).toBe('button')
    expect(await p.locator('.new-thread-model').innerText()).not.toContain('Attachments')
    await box(p).fill('With a picture')
    await box(p).press('Enter')
    const first = await begun(p, 'With a picture')
    expect(first.attachments).toHaveLength(1)
    await pick(p)
    const row = p.locator(`#m-${first.id}`)
    await row.locator('.avatar').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply' }).click()
    await p.locator('.reply-bar').waitFor()
    expect(await pill(p).innerText()).toContain('Gemini 4 Pro')
    await box(p).fill('As a reply')
    await box(p).press('Enter')
    expect((await begun(p, 'As a reply')).message_reference?.message_id).toBe(first.id)
  } finally { await p.context().close() }
}, 90_000)

for (const files of [0, 1])
  test.skipIf(!speaks)(`a voice note ${files ? 'over a picture' : 'alone'} begins on the picked model`, async () => {
    const p = await open('desktop', microphone)
    try {
      const had = (await sent(p, '')).map((m) => m.id)
      await pick(p)
      if (files) {
        await p.locator('.composer > input[type=file]').first().setInputFiles(PICTURE)
        await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(1)
      }
      await p.locator('.composer .mic').click()
      await p.waitForTimeout(1500)
      await p.locator('.composer .send').click()
      const mine = async () => (await sent(p, '')).filter((m) => !had.includes(m.id))
      await expect.poll(async () => (await mine()).length, { timeout: 15_000 }).toBe(1)
      const [note] = await mine()
      expect(note!.flags! & (1 << 13)).toBeTruthy()
      expect(note).toMatchObject({ start: PICKED })
      expect(note!.attachments).toHaveLength(1 + files)
      await expect.poll(() => pill(p).innerText()).toContain('Claude Fable 5.2')
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!speaks)('a voice note taken back and sent without its picture begins on the model the box shows', async () => {
  let go!: () => void
  const held = new Promise<void>((done) => { go = done })
  const p = await open('desktop', async (page) => { await microphone(page); await page.route('**/client/uploads**', async (r) => { await held; await r.continue() }) })
  try {
    const had = (await sent(p, '')).map((m) => m.id)
    await pick(p)
    await p.locator('.composer > input[type=file]').first().setInputFiles(PICTURE)
    await p.locator('.upload-tile.busy').waitFor()
    await p.locator('.composer .mic').click()
    await p.waitForTimeout(1500)
    await p.locator('.composer .send').click()
    await p.locator('.message').last().getByRole('button', { name: 'Cancel' }).click()
    await p.locator('.voice-recovery').waitFor()
    await expect.poll(() => pill(p).innerText()).toContain('Gemini 4 Pro')
    await p.locator('.upload-tile').hover()
    await p.locator('.upload-tile').getByRole('button', { name: /^Remove/ }).click()
    await expect.poll(() => p.locator('.upload-tile').count()).toBe(0)
    go()
    await p.locator('.voice-recovery').getByRole('button', { name: 'Retry' }).click()
    const mine = async () => (await sent(p, '')).filter((m) => !had.includes(m.id))
    await expect.poll(async () => (await mine()).length, { timeout: 15_000 }).toBe(1)
    expect((await mine())[0]).toMatchObject({ start: PICKED })
    expect((await mine())[0]!.attachments).toHaveLength(1)
    await expect.poll(() => pill(p).innerText()).toContain('Claude Fable 5.2')
  } finally { go(); await p.context().close() }
}, 90_000)

test.skipIf(!runnable)('sent while the bot is away it waits for the bot, on the model he picked', async () => {
  const p = await open()
  try {
    await pick(p)
    const token = f.demo.bot.token!
    await f.demo.bot.destroy()
    await expect.poll(() => f.hub.twin.connectedGatewayTokens().size).toBe(0)
    await expect.poll(async () => (await f.hub.sessions.machines()).some((m) => m.online === false && m.features?.includes('start-model'))).toBe(true)
    // A page opened only now knows it too.
    await p.reload()
    await expect.poll(() => pill(p).innerText()).toContain('Gemini 4 Pro')
    await box(p).fill('Sent while it is away')
    await box(p).press('Enter')
    await expect.poll(async () => (await sent(p, 'Sent while it is away')).length).toBe(1)
    await f.demo.bot.login(token)
    await begun(p, 'Sent while it is away')
    await says(['delivery', 'start-model'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!runnable)('a bad line: without a connection it is kept with its model, and an answer that is lost makes no second message', async () => {
  const p = await open()
  try {
    await pick(p)
    let lost = 0
    await p.route((url) => url.pathname.endsWith(`/channels/${f.demo.kimaki.id}/messages`), async (route) => {
      if (route.request().method() !== 'POST' || lost > 1) return route.continue()
      // The first never gets there; of the second the answer does not come back.
      if (lost++) await route.fetch()
      await route.abort('connectionreset')
    })
    await box(p).fill('Over a bad line')
    await box(p).press('Enter')
    expect(await box(p).inputValue()).toBe('')
    await begun(p, 'Over a bad line')
    expect(lost).toBe(2)
    await p.waitForTimeout(1500)
    expect(await sent(p, 'Over a bad line')).toHaveLength(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!runnable)('words that come back to the box bring their model back', async () => {
  const p = await open()
  try {
    await pick(p)
    let refuse = true
    await p.route((url) => url.pathname.endsWith(`/channels/${f.demo.kimaki.id}/messages`), async (route) => {
      if (route.request().method() !== 'POST' || !refuse) return route.continue()
      await route.fulfill({ status: 409, json: { error: 'This looks like it holds a key.', reason: 'looks_secret', spans: [{ start: 0, end: 4, kind: 'jwt' }] } })
    })
    await box(p).fill('Held back')
    await box(p).press('Enter')
    await expect.poll(() => box(p).inputValue()).toBe('Held back')
    await expect.poll(() => pill(p).innerText()).toContain('Gemini 4 Pro')
    refuse = false
    await p.getByRole('button', { name: /^Send anyway/ }).first().click()
    await begun(p, 'Held back')
  } finally { await p.context().close() }
}, 90_000)

for (const known of [true, false]) test.skipIf(!runnable)(`scheduled, it ${known ? 'keeps the model he picked for its time' : 'leaves the picked model in the box where the hub cannot keep it'}`, async () => {
  const p = await open()
  try {
    if (!known) {
      await rewriteState(p, (s) => ({ ...s, features: s.features.filter((x: string) => x !== 'schedule-start') }))
      await p.reload()
    }
    await pick(p)
    await box(p).fill(`For later ${known}`)
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /^In 1 Hour/ }).click()
    await p.getByText(/^Message scheduled for /).waitFor()
    const [row] = await f.hub.schedules['rows']('content = ?', [`For later ${known}`])
    expect(row!.start).toEqual(known ? PICKED : undefined)
    await expect.poll(() => pill(p).innerText()).toContain(known ? 'Claude Fable 5.2' : 'Gemini 4 Pro')
  } finally { await p.context().close() }
}, 90_000)
