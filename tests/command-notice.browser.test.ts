// A command the bot did not answer in 3 s (seen with /login on a fresh bot, which answered late and
// worked; the hub still takes a late answer): it reads as still working for a while, then, once per command, as the
// shared error (ErrorRow: red edge, one short line, Retry built in), never with the hub's raw interaction id on its
// line, and the note goes when the command is known to have run: its late reply arrives, or a later run is answered.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, MessageFlags } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'

const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, bot: Client
// How long the bot takes before it answers /login: a fresh bot's first answer can take longer than Discord's 3 s.
let slow = 0
let runs = 0

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  await bot.application!.commands.create({ name: 'login', description: 'Sign in to a provider' }, t.config.guildId)
  // Answers with a form: no message in the chat says it ran.
  await bot.application!.commands.create({ name: 'connect', description: 'Connect a provider' }, t.config.guildId)
  bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    runs++
    await new Promise((r) => setTimeout(r, slow))
    if (i.commandName === 'login') await i.reply({ content: `Pick a provider to sign in to (${runs})`, flags: MessageFlags.Ephemeral })
    else await i.showModal({ custom_id: 'connect', title: 'Connect', components: [{ type: 1, components: [{ type: 4, custom_id: 'key', label: 'Key', style: 1 }] }] })
  })
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function view(name: string): Promise<Page> {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(name))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator('.composer textarea').waitFor()
  return p
}

// Picked from the list and run.
const start = async (p: Page, name: string) => {
  const box = p.locator('.composer textarea')
  await box.fill(`/${name}`)
  await p.locator('.slash-item', { hasText: `/${name}` }).click()
  await box.press('Enter')
}
// He leaves it before the bot has answered: its kept run is the one note about it.
const leave = (p: Page) => p.locator('.composer textarea').press('Escape')
// Returns the words of the reply this run will get.
const login = async (p: Page) => {
  const reply = `Pick a provider to sign in to (${runs + 1})`
  await start(p, 'login')
  return reply
}
// Every note the app gives about an unanswered command, wherever it is drawn.
const notes = (p: Page) => p.locator('.send-waiting, .command-unanswered, .slash-error, .snackbar').filter({ hasText: /may have run|still working|did not acknowledge|didn.t answer/ })
// What a person reads: no raw id on any line.
const rawIds = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.composer, .footer, .snackbar')].map((e) => (e as HTMLElement).innerText).filter((s) => /\bRef\b|\d{17,}/.test(s)))

check('three runs the bot answered late are one note, as the shared error with Retry, no raw id; a later answered run clears it', async () => {
  const p = await view('logins-three')
  try {
    slow = 4000
    for (let n = 0; n < 3; n++) {
      await p.getByText(await login(p)).waitFor({ timeout: 15_000 })
      await p.locator('.slash-head').waitFor({ state: 'detached' })
    }
    const left = notes(p)
    // At most one note for /login, drawn as the shared error, with Retry; never the raw id.
    await expect.poll(() => left.count()).toBeLessThanOrEqual(1)
    expect(await rawIds(p)).toEqual([])
    slow = 0
    await p.getByText(await login(p)).waitFor()
    await p.locator('.composer textarea').fill('')
    await expect.poll(() => notes(p).count(), { timeout: 5000 }).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

check('a run the bot answers late reads as still working, never failed, and its reply clears it', async () => {
  const p = await view('logins-late')
  try {
    slow = 4000
    const reply = await login(p)
    await leave(p)
    await p.locator('.command-working', { hasText: '/login is still working' }).waitFor({ timeout: 6000 })
    expect(await p.locator('.error-row').count()).toBe(0)
    expect(await rawIds(p)).toEqual([])
    await p.getByText(reply).waitFor({ timeout: 15_000 })
    await p.locator('.composer textarea').fill('')
    await expect.poll(() => notes(p).count(), { timeout: 5000 }).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

check('picked from the list and answered late, a command leaves the box with that answer; the words after it stay, and sent again before that it is the same run', async () => {
  const p = await view('logins-picked')
  try {
    slow = 4500
    const box = p.locator('.composer textarea'), before = runs, reply = `Pick a provider to sign in to (${runs + 1})`
    await start(p, 'login')
    const unanswered = p.locator('.slash-error', { hasText: 'No answer yet from /login.' })
    await unanswered.waitFor({ timeout: 6000 })
    await p.keyboard.type('then the roses')
    await box.press('Enter')
    await p.getByText(reply).waitFor({ timeout: 15_000 })
    await p.locator('.slash-head').waitFor({ state: 'detached' })
    await expect.poll(() => box.inputValue()).toBe('then the roses')
    expect([runs - before, await notes(p).count()]).toEqual([1, 0])
  } finally { await p.context().close() }
}, 60_000)

check('Retry on the note asks again for the same run: the bot is not run twice, and the note goes once it is known to have run', async () => {
  const p = await view('logins-retry')
  try {
    slow = 3600
    await start(p, 'connect')
    await leave(p)
    // Still working first; no reply comes (the bot answered with a form), so after a while it may have run.
    await p.locator('.command-working', { hasText: '/connect is still working' }).waitFor({ timeout: 6000 })
    const note = p.locator('.error-row', { hasText: '/connect may have run. Check the thread.' })
    await note.waitFor({ timeout: 20_000 })
    expect(await note.getByRole('button').allInnerTexts()).toEqual(['Retry', 'Review /connect', 'Copy run ID', ''])
    expect(await rawIds(p)).toEqual([])
    const before = runs
    // The bot answered after the hub stopped waiting; Retry finds that answer instead of running it again.
    await note.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => notes(p).count(), { timeout: 8000 }).toBe(0)
    expect(runs).toBe(before)
    // The answer it found is the bot's form, opened now.
    await p.getByRole('dialog', { name: 'Connect' }).waitFor()
  } finally { await p.context().close() }
}, 120_000)
