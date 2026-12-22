// The model a new thread starts on, picked above a project channel's box (Xipz, 19 Dec): the provider
// bubble and the model pill show the channel's model (the bot's first /model choice), a pick goes with
// the first message as /new-session's model and variant, and the channel default goes as a plain
// message. Attachments, and a bot whose /new-session takes no model, show the channel's model, read-only.
// Never a message and a switch after. Discord's Dark theme throughout.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Message } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
const runnable = behaviour && engine === 'chromium'
const starts: Array<{ channelId: string; prompt: string | null; model: string | null; variant: string | null }> = []
const plain: string[] = []
const shots = process.env['HUB_SCREENSHOTS']

async function newSession(withModel: boolean) {
  const guild = f.demo.kimaki.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'new-session').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, {
    name: 'new-session',
    description: 'Start a new session in this channel',
    options: [
      { name: 'prompt', description: 'The first prompt', type: 3 },
      ...(withModel ? [
        { name: 'model', description: 'Model for this session', type: 3, autocomplete: true },
        { name: 'variant', description: 'Thinking level, or none', type: 3, autocomplete: true },
      ] : []),
    ],
  }])
}

beforeAll(async () => {
  if (!runnable) return
  f = await startFold()
  await kimakiModel(f.demo)
  await newSession(true)
  f.demo.bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== 'new-session') return
    starts.push({ channelId: i.channelId, prompt: i.options.getString('prompt'), model: i.options.getString('model'), variant: i.options.getString('variant') })
    await i.reply({ content: 'Session started.' })
  })
  f.demo.bot.on('messageCreate', (m: Message) => { if (!m.author.bot && m.channelId === f.demo.kimaki.id) plain.push(m.content) })
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 100))
  expect(check(), what).toBe(true)
}

test.skipIf(!runnable)('desktop: the channel model shows above the box, a pick starts the thread on it, the default sends a plain message', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  const shot = async (tag: string) => { if (shots) await p.screenshot({ path: `${shots}/desktop-${tag}.png`, animations: 'disabled' }) }
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const row = p.locator('.new-thread-model')
  const pill = row.locator('.model-pill')
  await expect.poll(() => pill.innerText()).toContain('Claude Fable 5.2')
  expect(await row.getAttribute('class')).not.toContain('changed')
  expect(await row.locator('.model-bubble .provider-mark').getAttribute('aria-label')).toBe('Anthropic')
  await shot('row')

  // Not in a thread: its session has started already.
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  expect(await row.count()).toBe(0)

  // The default: a plain message, no /new-session.
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const box = p.locator('.composer textarea').first()
  await box.fill('Start on the default')
  await box.press('Enter')
  await until(() => plain.includes('Start on the default'), 'the plain message reached the channel')
  expect(starts).toEqual([])

  // A pick: Google's Gemini 4 Pro at high.
  await pill.click()
  await p.getByRole('menuitem', { name: /^Google/ }).click()
  await shot('popover')
  await p.getByRole('menuitemradio', { name: /Gemini 4 Pro/ }).click()
  await expect.poll(() => pill.innerText()).toContain('Gemini 4 Pro')
  expect(await row.getAttribute('class')).toContain('changed')
  await pill.click()
  await p.getByRole('menuitem', { name: /^Reasoning/ }).click()
  await p.getByRole('menuitemradio', { name: /^High$/ }).click()
  await expect.poll(() => pill.innerText()).toContain('High')
  await shot('changed')

  // It is the draft's: a reload keeps it.
  await p.reload()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await expect.poll(() => pill.innerText()).toContain('Gemini 4 Pro')

  await box.fill('Start on Gemini')
  await box.press('Enter')
  await until(() => starts.length === 1, 'the thread started with /new-session')
  expect(starts[0]).toEqual({ channelId: f.demo.kimaki.id, prompt: 'Start on Gemini', model: 'google/gemini-4-pro', variant: 'high' })
  expect(plain).not.toContain('Start on Gemini')
  // The choice ends with the thread it started; the box is empty again.
  await expect.poll(() => pill.innerText()).toContain('Claude Fable 5.2')
  expect(await row.getAttribute('class')).not.toContain('changed')
  expect(await box.inputValue()).toBe('')
  await p.context().close()
}, 90_000)

test.skipIf(!runnable)('attachments start with the channel model: the row is read-only and says so', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const row = p.locator('.new-thread-model')
  await expect.poll(() => row.locator('.model-pill').innerText()).toContain('Claude Fable 5.2')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ntm-')), 'notes.txt')
  fs.writeFileSync(file, 'notes')
  await p.locator('input[type=file]').first().setInputFiles(file)
  await expect.poll(() => row.innerText()).toContain('Attachments start with the channel’s model')
  expect(await row.locator('button').count()).toBe(0)
  if (shots) await p.screenshot({ path: `${shots}/desktop-attachments.png`, animations: 'disabled' })
  await p.context().close()
}, 60_000)

test.skipIf(!runnable)('phone: the picker is a sheet, and a local model shows its chip', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const pill = p.locator('.new-thread-model .model-pill')
  await expect.poll(() => pill.innerText()).toContain('Claude Fable 5.2')
  if (shots) await p.screenshot({ path: `${shots}/phone-row.png`, animations: 'disabled' })
  await pill.tap()
  const sheet = p.locator('.sheet-layer.phone .sheet')
  await sheet.waitFor()
  expect(await p.locator('.sheet-layer.phone.pop').count()).toBe(0)
  if (shots) await p.screenshot({ path: `${shots}/phone-sheet.png`, animations: 'disabled' })
  await p.getByRole('menuitem', { name: /^gpu-box/ }).tap()
  await p.getByRole('menuitemradio', { name: /local-fast/ }).tap()
  await expect.poll(() => pill.innerText()).toContain('local-fast')
  expect(await p.locator('.new-thread-model .model-bubble .provider-mark').getAttribute('class')).toContain('local')
  if (shots) await p.screenshot({ path: `${shots}/phone-local.png`, animations: 'disabled' })
  await p.context().close()
}, 60_000)

// A thread's Model sheet opened at once on what it knew; this one waited for the bot with nothing to see (22 Dec).
for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!runnable)(`${size}: the picker is there at the press while the bot is slow, fills in place, and says so when it does not answer`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    let hold: Promise<void> = Promise.resolve(), refuse = false, asked = 0
    await p.route('**/client/autocomplete', async (route) => {
      asked++
      await hold
      await (refuse ? route.fulfill({ status: 503, json: { error: 'The bot is away.' } }) : route.continue()).catch(() => {})
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const pill = p.locator('.new-thread-model .model-pill')
    await expect.poll(() => pill.innerText()).toContain('Claude Fable 5.2')
    await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (localStorage.getItem(k)?.includes('claude-fable')) localStorage.removeItem(k) })
    await p.reload()
    await expect.poll(() => pill.innerText()).toContain('Claude Fable 5.2')
    let go!: () => void
    hold = new Promise((r) => { go = r })
    const before = asked
    await pill.click()
    const menu = p.locator('.sheet-layer [role=menu]').first()
    await menu.waitFor({ timeout: 2000 })
    await expect.poll(() => asked).toBeGreaterThan(before)
    expect(await menu.getByRole('menuitemradio', { checked: true }).innerText()).toContain('Claude Fable 5.2')
    expect(await menu.innerText()).toContain('Loading models')
    if (shots) await p.screenshot({ path: `${shots}/${size}-loading.png`, animations: 'disabled' })
    go()
    await menu.getByRole('menuitem', { name: /^Google/ }).waitFor()
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })

    // The next one opens on the list it already has, with the bot still silent.
    hold = new Promise((r) => { go = r })
    await pill.click()
    await menu.getByRole('menuitem', { name: /^Google/ }).waitFor({ timeout: 2000 })
    refuse = true
    go()
    await expect.poll(() => menu.innerText()).toContain('Could not load')
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })

    // He picks from the list at hand and opens the picker again before the bot has answered: the pick
    // holds, and nothing says it failed (his iPhone, 22 Dec: "Model not changed: The catalogue changed").
    refuse = false
    hold = new Promise((r) => { go = r })
    const open = async () => { await pill.click(); await menu.getByRole('menuitem', { name: /^Google/ }).waitFor({ timeout: 2000 }) }
    await open()
    await menu.getByRole('menuitem', { name: /^Google/ }).click()
    const gemini = p.locator('.sheet-layer').getByRole('menuitemradio', { name: /Gemini/ }).first()
    const picked = (await gemini.innerText()).split('\n')[0]!
    await gemini.click()
    await open()
    await p.keyboard.press('Escape')
    await open()
    go()
    await expect.poll(() => pill.innerText()).toContain(picked)
    expect(await p.locator('.snackbar').count()).toBe(0)
    await p.context().close()
  }, 60_000)

test.skipIf(!runnable)('an older bot, whose /new-session takes no model: the row shows the channel model, read-only', async () => {
  await newSession(false)
  try {
    const p = await f.page('desktop', { theme: 'dark' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator('.new-thread-model')
    await expect.poll(() => row.locator('.model-pill').innerText()).toContain('Claude Fable 5.2')
    expect(await row.locator('button').count()).toBe(0)
    expect(await row.getAttribute('title')).toBe('This bot picks the model per channel. /model changes the channel default.')
    await p.context().close()
  } finally {
    await newSession(true)
  }
}, 60_000)
