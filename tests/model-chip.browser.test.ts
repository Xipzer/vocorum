// The model chip in a run footer stands in for the bot's own /model: its model part runs /model and
// its effort part /model-variant, each opening the picker the bot answers with. Both parts are
// controls (keyboard, hover, pressed, a 44pt target on a phone); without the commands they stay text.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, MessageFlags, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'
import { modelName } from '../web/src/providers.tsx'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, bot: Client, channel: string, start: string, footer: string
const FOOTER = '-# *studio ⋅ main ⋅ 12s ⋅ 17% ⋅ claude-opus-5-5#high*'
// How the bot answers /model-variant: one menu; a disabled menu then two; one, only once released;
// or two buttons, a menu for all else under them.
let variantReply: 'one' | 'many' | 'late' | 'beside' = 'one'
let release = () => {}
let waits = false
const menu = (id: string, placeholder: string, disabled = false) => ({ type: 1, components: [{ type: 3, custom_id: id, placeholder, disabled, options: ['low', 'medium', 'high', 'max'].map((v) => ({ label: v, value: v })) }] })

async function view(options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 }, ...options })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing('model chip'))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator(`#m-${footer} .model-badge`).waitFor()
  return p
}

const chip = (p: Page) => p.locator(`#m-${footer} .model-badge`)
const sent = (p: Page) => p.waitForRequest((r) => r.url().endsWith('/client/commands') && r.method() === 'POST')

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
  channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'runs' } })).id
  const text = (await bot.channels.fetch(channel)) as TextChannel
  await text.send('Done. The footer fix is in.')
  start = (await text.send('-# *using anthropic/claude-opus-5-5 high ⋅ build*')).id
  footer = (await text.send(FOOTER)).id
  bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    if (i.commandName === 'model') {
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      await i.editReply({ content: '**Set model preference**\nSelect a provider:', components: [{ type: 1, components: [{ type: 3, custom_id: 'provider', placeholder: 'Select a provider', options: ['Anthropic', 'OpenAI'].map((p) => ({ label: p, value: p.toLowerCase() })) }] }] })
    } else if (i.commandName === 'model-variant') {
      const content = '**Current model:** `anthropic/claude-opus-5-5`\nSelect a thinking level:'
      if (variantReply === 'many') return void await i.reply({ flags: MessageFlags.Ephemeral, content, components: [menu('locked', 'Locked level', true), menu('level', 'First level'), menu('other', 'Second level')] as never })
      if (variantReply === 'beside') return void await i.reply({ flags: MessageFlags.Ephemeral, content, components: [{ type: 1, components: ['Claude', 'ChatGPT'].map((label) => ({ type: 2, style: 2, label, custom_id: label })) }, menu('level', 'Another one')] as never })
      if (variantReply === 'late') {
        await i.deferReply({ flags: MessageFlags.Ephemeral })
        await new Promise<void>((resolve) => { release = resolve; waits = true })
        return void await i.editReply({ content, components: [menu('level', 'Late level')] as never })
      }
      await i.reply({ flags: MessageFlags.Ephemeral, content, components: [menu('level', 'Select a thinking level')] as never })
    }
  })
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

test('a model\'s id reads as people write it, and one nobody knows stays as it is', () => {
  const name = (id: string) => modelName({ id })
  expect(['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-4-5-20250929', 'gpt-6.3-astra', 'gemini-4-pro', 'qwen4-35b-a3b'].map(name))
    .toEqual(['Claude Opus 5.6', 'Claude Fable 5.2', 'Claude Sonnet 4.5', 'GPT-6.3 Astra', 'Gemini 4 Pro', 'qwen4-35b-a3b'])
})

check('a run\'s first line names the model the same way, with its id on hover', async () => {
  const p = await view()
  const first = p.locator(`#m-${start} .meta-line`)
  expect((await first.innerText()).replace(/\s+/g, ' ')).toBe('using Claude Opus 5.5 high ⋅ build')
  expect(await first.locator('[title]').getAttribute('title')).toBe('using anthropic/claude-opus-5-5 high')
  await p.context().close()
}, 60_000)

check('without the bot\'s /model the chip is text as before', async () => {
  const p = await view()
  expect(await chip(p).locator('button').count()).toBe(0)
  expect(await chip(p).locator('.model-name').innerText()).toBe('Claude Opus 5.5')
  expect(await chip(p).locator('.model-effort').innerText()).toBe('high')
  await p.context().close()
  for (const name of ['model', 'model-variant']) await bot.application!.commands.create({ name, description: 'model' }, t.config.guildId)
}, 60_000)

check('desktop: the model part opens /model\'s picker, the effort part /model-variant\'s, each on its own', async () => {
  const p = await view()
  const name = chip(p).getByRole('button', { name: 'Change model, now Claude Opus 5.5' })
  const effort = chip(p).getByRole('button', { name: 'Change reasoning, now high' })
  await name.waitFor()
  // The chip keeps its look: the same box, text and effort tint as the plain chip.
  expect(await chip(p).evaluate((el) => [Math.round(el.getBoundingClientRect().height), getComputedStyle(el).fontSize])).toEqual([18, '12px'])
  expect(await name.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none')
  // Hover: the icon button's fill laid over the part's own colour, only on the part under the pointer.
  await name.hover()
  await expect.poll(() => name.evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/gradient/)
  expect(await effort.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none')
  expect(await name.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')
  await p.screenshot({ path: path.join(shots, 'model-chip-hover.png'), clip: (await chip(p).locator('xpath=ancestor::*[contains(@class,"message")][1]').boundingBox())! })

  let request = sent(p)
  await name.click()
  expect((await request).postDataJSON()).toMatchObject({ channelId: channel, name: 'model', options: [] })
  const providers = p.getByRole('dialog', { name: 'Select a provider' })
  await providers.getByRole('option', { name: 'Anthropic' }).waitFor()
  await p.keyboard.press('Escape')
  await providers.waitFor({ state: 'detached' })

  request = sent(p)
  await effort.click()
  expect((await request).postDataJSON()).toMatchObject({ channelId: channel, name: 'model-variant', options: [] })
  const levels = p.getByRole('dialog', { name: 'Select a thinking level' })
  await levels.getByRole('option', { name: 'max' }).waitFor()
  await p.keyboard.press('Escape')
  await p.context().close()
}, 60_000)

check('keyboard: both parts are in the tab order with a focus ring, Enter runs each', async () => {
  const p = await view()
  const name = chip(p).locator('button.model-name'), effort = chip(p).locator('button.model-effort')
  await name.focus()
  await p.keyboard.press('Tab')
  expect(await effort.evaluate((el) => el === document.activeElement)).toBe(true)
  await p.keyboard.press('Shift+Tab')
  expect(await name.evaluate((el) => el === document.activeElement && el.matches(':focus-visible'))).toBe(true)
  expect(await name.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
  await effort.focus()
  const request = sent(p)
  await p.keyboard.press('Enter')
  expect((await request).postDataJSON()).toMatchObject({ name: 'model-variant' })
  await p.getByRole('dialog', { name: 'Select a thinking level' }).waitFor()
  await p.context().close()
}, 60_000)

check('phone: each part is a 44pt target of its own and a tap opens its picker as a sheet', async () => {
  const p = await view({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const name = chip(p).locator('button.model-name'), effort = chip(p).locator('button.model-effort')
  await name.scrollIntoViewIfNeeded()
  const targets = await chip(p).evaluate((badge) => {
    const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button')?.className ?? null
    return [...badge.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      // The last pixel or two are those of what stands next: the command over the message below reaches up into the gap.
      return { part: b.className, top: hit(x, y - 20), bottom: hit(x, y + 20), centre: hit(x, y) }
    })
  })
  expect(targets).toEqual([
    { part: 'model-name', top: 'model-name', bottom: 'model-name', centre: 'model-name' },
    { part: 'model-effort', top: 'model-effort', bottom: 'model-effort', centre: 'model-effort' },
  ])
  // The effort word is narrower than a finger: its target is 44 wide all the same.
  const box = (await effort.boundingBox())!
  expect(box.width).toBeLessThan(40)
  expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.className, { x: box.x + box.width / 2 + 20, y: box.y + box.height / 2 })).toBe('model-effort')
  let request = sent(p)
  await effort.tap()
  expect((await request).postDataJSON()).toMatchObject({ name: 'model-variant' })
  await p.getByRole('dialog', { name: 'Select a thinking level' }).getByRole('option', { name: 'low' }).waitFor()
  await p.screenshot({ path: path.join(shots, 'model-chip-phone-effort.png') })
  await p.keyboard.press('Escape')
  request = sent(p)
  await name.tap()
  expect((await request).postDataJSON()).toMatchObject({ name: 'model' })
  await p.getByRole('dialog', { name: 'Select a provider' }).waitFor()
  await p.context().close()
}, 60_000)

check('the reply opens only its first usable menu, once, and not when it comes after the interaction expired', async () => {
  const p = await view()
  const effort = chip(p).locator('button.model-effort')
  variantReply = 'many'
  try {
    await effort.click()
    const first = p.getByRole('dialog', { name: 'First level' })
    await first.getByRole('option', { name: 'max' }).waitFor()
    expect(await p.getByRole('dialog').count()).toBe(1)
    expect(await p.locator('.select-trigger[aria-expanded=true]').innerText()).toBe('First level')
    await p.keyboard.press('Escape')
    await first.waitFor({ state: 'detached' })
    // Spent: closing it and the reply drawing again do not open it a second time.
    await p.waitForTimeout(600)
    expect(await p.getByRole('dialog').count()).toBe(0)

    variantReply = 'late'
    await effort.click()
    const row = p.locator('.message', { has: p.locator('.used-command', { hasText: /^model-variant$/ }) }).last()
    await expect.poll(() => row.innerText()).toMatch(/thinking|Waiting|Kimaki|desktop/i)
    // The bot holds its reply: let go before that, it would never come.
    await expect.poll(() => waits).toBe(true)
    // Past Discord's 15 minutes for the interaction, as the page counts them.
    await p.clock.setSystemTime(Date.now() + 16 * 60_000)
    release()
    await p.locator('.select-trigger', { hasText: 'Late level' }).waitFor()
    await p.waitForTimeout(600)
    expect(await p.getByRole('dialog').count()).toBe(0)
  } finally {
    variantReply = 'one'
    release()
    await p.context().close()
  }
}, 60_000)

check('a menu under buttons stays closed as the answer comes: it would lie over them', async () => {
  const p = await view()
  try {
    variantReply = 'beside'
    await chip(p).getByRole('button', { name: 'Change reasoning, now high' }).click()
    const trigger = p.locator('.message .select-trigger', { hasText: 'Another one' })
    await trigger.waitFor()
    await p.waitForTimeout(600)
    expect(await trigger.getAttribute('aria-expanded')).not.toBe('true')
    await p.getByRole('button', { name: 'ChatGPT', exact: true }).click({ trial: true })
    await trigger.click()
    await p.getByRole('option', { name: 'max' }).waitFor()
  } finally { variantReply = 'one'; await p.context().close() }
}, 60_000)
