// A buttons message the owner answered, in headless Chromium. Kimaki edits it after a click to one
// line, `-# clicked "<label>"`, and drops the buttons. As on Discord the choice shows on the buttons:
// the chosen one marked with a check and an accent ring, the others greyed and disabled, and the
// `clicked` line not shown. A client that never saw the buttons shows the choice as one chip.
//
// CHOSEN_DIST   another build's web/dist, drawn with the same data for pairs (checks skipped)
// HUB_SCREENSHOTS  the folder for stills: <stage>-<scene>-<width>.png (default: hub-screenshots in the temp dir)
// CHOSEN_STAGE  the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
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

const shoot = async (p: Page, scene: string, width: number) => {
  fs.mkdirSync(shots, { recursive: true })
  await p.mouse.move(0, 0)
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${scene}-${width}.png`), animations: 'disabled', caret: 'hide' })
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`an answered buttons message keeps its buttons with the choice marked, at ${width}px`, async () => {
    ask = await channel.send({ content: ASK, components: ROW } as never)
    const p = await open(width, height)
    const line = p.locator(`#m-${ask.id}`)
    await line.getByRole('button', { name: 'Hold for review' }).waitFor()
    await shoot(p, 'asked', width)

    // The bot's edit after the click: one line, no buttons.
    await ask.edit({ content: CLICKED, components: [] })
    const chosen = line.getByRole('button', { name: 'Chosen: Approve and publish' })
    await (other ? line.getByRole('button', { name: 'Hold for review' }).waitFor({ state: 'detached' }) : chosen.waitFor())
    await shoot(p, 'answered', width)
    if (other) { await p.context().close(); return }
    // The question stays, the `clicked` line does not.
    expect(await line.innerText()).toContain(ASK)
    expect(await line.getByText('clicked', { exact: false }).count()).toBe(0)
    // All three buttons, every one disabled; only the chosen one has the check and the ring.
    const buttons = line.locator('.action-row .button')
    expect(await buttons.allInnerTexts()).toEqual(['Approve and publish', 'Hold for review', 'Discard'])
    for (const b of await buttons.all()) expect(await b.isDisabled()).toBe(true)
    expect(await line.locator('.button.chosen').count()).toBe(1)
    expect(await chosen.locator('svg').count()).toBe(1)
    expect(await chosen.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
    expect(Number(await chosen.evaluate((el) => getComputedStyle(el).opacity))).toBe(1)
    expect(Number(await line.getByRole('button', { name: 'Hold for review' }).evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1)

    // Opened after the click, the buttons are gone from the record: the choice shows as one chip.
    await p.reload()
    await visit(p, url)
    const chip = p.locator(`#m-${ask.id} .action-row .button.chosen`)
    await chip.waitFor()
    expect(await chip.innerText()).toBe('Approve and publish')
    expect(await chip.isDisabled()).toBe(true)
    expect(await p.locator(`#m-${ask.id}`).getByText('clicked', { exact: false }).count()).toBe(0)
    await shoot(p, 'reopened', width)
    await p.context().close()
  }, 90_000)
}
