// A buttons message the owner answered, in headless Chromium. Kimaki edits it after a click to one
// line, `-# clicked "<label>"`, and drops the buttons; as on Discord that grey line, with (edited),
// is what shows in their place. Pressed, a button shows three dots and the others are disabled;
// not answered in time, a red line says so.
//
// CHOSEN_DIST   another build's web/dist, drawn with the same data for pairs (checks skipped)
// HUB_SCREENSHOTS  the folder for stills: <stage>-<scene>-<width>.png (default: hub-screenshots in the temp dir)
// CHOSEN_STAGE  the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type Message, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['CHOSEN_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = process.env['CHOSEN_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

const button = (custom_id: string, label: string, style = 2) => ({ type: 2, style, label, custom_id })
const ASK = 'The docs overhaul is ready. Publish it to the public site now?'
const ROW = [{ type: 1, components: [button('agent-ui:a1:0', 'Approve and publish', 1), button('agent-ui:a1:1', 'Hold for review'), button('agent-ui:a1:2', 'Discard', 4)] }]
const CLICKED = '-# clicked "Approve and publish"'

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client
let channel: TextChannel, url = '', ask: Message

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'publish' } })).id
  channel = (await bot.channels.fetch(id)) as TextChannel
  await channel.send('Rebuilt the docs site and checked every link.')
  url = `${owner.origin}/#/c/${id}`
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function open(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`chosen ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.evaluate(() => document.fonts.ready)
  return p
}

// A success button's fill against the theme's --success-button, in the Vocorum theme and in OG.
const greens = (b: Locator) => b.evaluate((el) => ['vocorum', 'og'].map((theme) => {
  const root = document.documentElement
  if (theme === 'og') root.dataset['theme'] = 'og'
  const probe = document.createElement('div')
  probe.style.background = 'var(--success-button)'
  document.body.append(probe)
  const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
  probe.remove()
  delete root.dataset['theme']
  return pair
}))

const shoot = async (p: Page, scene: string, width: number) => {
  fs.mkdirSync(shots, { recursive: true })
  await p.mouse.move(0, 0)
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${scene}-${width}.png`), animations: 'disabled', caret: 'hide' })
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`an answered buttons message shows the bot's one grey line in place of its buttons, as Discord does, at ${width}px`, async () => {
    ask = await channel.send({ content: ASK, components: ROW } as never)
    const p = await open(width, height)
    const line = p.locator(`#m-${ask.id}`)
    await line.getByRole('button', { name: 'Hold for review' }).waitFor()
    await shoot(p, 'asked', width)
    // The bot's edit after the click: one line, no buttons.
    await ask.edit({ content: CLICKED, components: [] })
    const clicked = line.locator('.clicked-line')
    await clicked.waitFor()
    await shoot(p, 'answered', width)
    expect(await clicked.innerText()).toBe('clicked "Approve and publish" (edited)')
    expect(await clicked.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(24)
    expect(await line.locator('.action-row').count()).toBe(0)
    expect(await line.innerText()).not.toContain(ASK)
    await p.context().close()
  }, 90_000)
}

for (const [width, height] of [[1440, 900], [440, 956]] as const) {
  check(`a press waits with three dots in the same button, and a bot that does not answer gets Discord's red line, at ${width}px`, async () => {
    const go = await channel.send({ content: '', components: [{ type: 1, components: [button('go:1', 'Phone ready, go', 3), button('go:2', 'Not yet')] }] } as never)
    const p = await open(width, height)
    const line = p.locator(`#m-${go.id}`)
    const b = line.locator('.action-row .button').first()
    await b.waitFor()
    // Discord's size: the label's width, 32 tall, 12 each side, 8 corners, on a phone too.
    const size = await b.evaluate((el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return [Math.round(r.height), s.paddingLeft, s.borderRadius, s.fontWeight] })
    expect(size).toEqual([32, '12px', '8px', '500'])
    const wide = (await b.boundingBox())!.width
    expect(wide).toBeLessThan(160)
    // The bot's style 3 is the theme's green, at rest, pressed and disabled.
    for (const [fill, green] of await greens(b)) expect(fill).toBe(green)
    await b.click()
    // Waiting: dots in place of the label, the button as wide as before.
    await line.locator('.button-dots').waitFor()
    expect(await b.locator('.button-label').evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
    expect((await b.boundingBox())!.width).toBe(wide)
    // The other button: disabled at once, and dimmed; the pressed one keeps its colour.
    const other = line.getByRole('button', { name: 'Not yet' })
    expect(await other.isDisabled()).toBe(true)
    expect(Number(await other.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1)
    expect(Number(await b.evaluate((el) => getComputedStyle(el).opacity))).toBe(1)
    for (const [fill, green] of await greens(b)) expect(fill).toBe(green)
    // Side by side, each as wide as its label.
    expect(Math.round((await other.boundingBox())!.y)).toBe(Math.round((await b.boundingBox())!.y))
    // No answer in time: the label is back and the line says so under the buttons.
    const failed = line.locator('.interaction-failed')
    await failed.waitFor({ timeout: 8000 })
    expect(await failed.innerText()).toMatch(/didn't respond in time$/)
    expect(await line.locator('.button-dots').count()).toBe(0)
    expect(await b.isDisabled()).toBe(false)
    expect(await other.isDisabled()).toBe(false)
    await b.evaluate((el) => { (el as HTMLButtonElement).disabled = true })
    for (const [fill, green] of await greens(b)) expect(fill).toBe(green)
    await b.evaluate((el) => { (el as HTMLButtonElement).disabled = false })
    await shoot(p, 'unanswered', width)
    await p.context().close()
  }, 60_000)
}
