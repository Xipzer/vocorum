// A bot's run of posts under a person's message shows the bot's head once, as on Discord: when
// the run starts with tool lines, the folded steps carry the head and the text follows them
// without one; when it starts with text, that text carries it and the steps sit under it.
//
// HEADS_DIST  another build's web/dist, drawn with the same data for pairs (checks skipped)
// HEADS_SHOTS a folder for stills of rows that showed a head before, times masked: <stage>-<width>-<n>.png
// HEADS_STAGE the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['HEADS_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HEADS_SHOTS']
const stage = process.env['HEADS_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client, room: TextChannel, url: string
let owner: Awaited<ReturnType<typeof pairedDevice>>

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
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'design-brief' } })).id
  room = (await bot.channels.fetch(id)) as TextChannel
  const say = (content: string) => owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content } })
  await say('Add the footbridge survey to the design brief.')
  // A turn whose first post is a tool line.
  await room.send('-# ┣ read _brief/design.md_')
  await room.send('-# ┣ edit _brief/design.md_ (+6-0)')
  await room.send("I've added that to the design brief.")
  await room.send('The survey link is in the second section.')
  await say('Thanks. Check the map labels too.')
  // A turn that starts with text.
  await room.send('Checking the map labels now.')
  await room.send('-# ┣ shell _Run the map check_')
  await room.send('The labels all match the survey.')
  url = `${owner.origin}/#/c/${id}`
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function view(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`heads ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.getByText('The labels all match the survey.').waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`each bot run shows its head once, steps under it, at ${width}px`, async () => {
    const p = await view(width, height)
    // Every row in order: whether it has a head, whose, and what it holds.
    const rows = () => p.locator('section.chat .chat-history .message').evaluateAll((els) => els.map((m) => {
      const head = m.querySelector(':scope .message-head')
      return `${head ? `[${head.querySelector('.bot-tag') ? 'bot' : 'person'}] ` : ''}${m.querySelector(':scope > button.steps') ? 'steps' : (m.querySelector('.markdown')?.textContent ?? '').trim()}`
    }))
    if (!other) {
      await expect.poll(rows).toEqual([
        '[person] Add the footbridge survey to the design brief.',
        '[bot] steps',
        "I've added that to the design brief.",
        'The survey link is in the second section.',
        '[person] Thanks. Check the map labels too.',
        '[bot] Checking the map labels now.',
        'steps',
        'The labels all match the survey.',
      ])
      const run = p.locator('.message:has(> button.steps)').first()
      expect(await run.locator('.message-head .bot-tag').innerText()).toBe('BOT')
      expect(await run.locator('.message-head .message-time').innerText()).toMatch(/\d/)
      expect(await run.locator('.message-head .avatar').isVisible()).toBe(true)
      // The head sits above the steps line, and the steps line starts where the text does.
      const [head, steps, text] = await Promise.all([run.locator('.message-head').boundingBox(), run.locator('button.steps').boundingBox(), p.locator('.message', { hasText: "I've added that" }).locator('.markdown').boundingBox()])
      expect(steps!.y).toBeGreaterThanOrEqual(head!.y + head!.height - 1)
      expect(Math.round(steps!.x)).toBe(Math.round(text!.x))
      expect(Math.round(head!.x)).toBe(Math.round(text!.x))
    }
    if (shots) {
      fs.mkdirSync(shots, { recursive: true })
      await p.mouse.move(0, 0)
      await p.waitForTimeout(300)
      for (const [n, text] of ['Add the footbridge', 'Thanks. Check the map', 'Checking the map labels now.'].entries())
        await p.locator('.message', { hasText: text }).screenshot({ path: path.join(shots, `${stage}-${width}-${n}.png`), animations: 'disabled', caret: 'hide', mask: [p.locator('.message-time')] })
    }
    await p.context().close()
  }, 60_000)
}
