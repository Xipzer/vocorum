// Kimaki's thinking lines among its tool lines, in headless Chromium: a finished "-# thought"
// line folds into the steps with the tool lines around it, and a live "-# thinking" line is the
// current step while the agent works.
//
// THOUGHT_DIST  another build's web/dist, drawn with the same data for pairs (checks skipped)
// THOUGHT_SHOTS a folder for stills: <stage>-<width>-<collapsed|expanded>.png
// THOUGHT_STAGE the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['THOUGHT_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['THOUGHT_SHOTS']
const stage = process.env['THOUGHT_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

// A finished turn, then a turn still running whose newest step is a live thought.
const SCENE = [
  'Checking the footbridge survey.',
  '-# ┣ shell _List the survey files_',
  '-# thought · 34s · The gate labels come from the survey, not the map',
  '-# ┣ read _notes/footbridge.md_\n-# ◼︎ edit *survey.md* (+4-1)',
  '-# thought · 8s',
  '-# ┣ shell _Run the map check_',
  '-# thought · 21s · The map check passes, write it up',
  'The map is ready. Now the docs site.',
  '-# ┣ shell _Build the docs site_',
  '-# thought · 15s · The build is slow because of the images',
  '-# ┣ read _docs/images.md_',
  '-# thinking · 12s · Resize the images before the build',
]

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client, room: TextChannel, url: string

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
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'footbridge' } })).id
  room = (await bot.channels.fetch(id)) as TextChannel
  for (const content of SCENE) await room.send(content)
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
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`thought ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.getByText('The map is ready. Now the docs site.').waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

const shoot = async (p: Page, width: number, state: string) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${width}-${state}.png`), animations: 'disabled', caret: 'hide' })
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`thought lines fold into the steps, live and finished, at ${width}px`, async () => {
    const p = await view(width, height)
    await room.sendTyping()
    const done = p.locator('button.steps').first()
    const running = p.locator('button.steps').last()
    if (!other) {
      // Every tool and thought line of the finished turn is one run; its summary is the last headline.
      await expect.poll(() => done.innerText()).toMatch(/^7 steps\s+The map check passes, write it up$/)
      expect(await p.locator('.message', { hasText: 'The gate labels come from' }).count()).toBe(0)
      // The live thought is the current step, outside the fold.
      const live = p.locator('.steps-live .step-thought.live')
      await expect.poll(() => live.innerText()).toMatch(/^\s*12s\s*Resize the images before the build$/)
      await expect.poll(() => running.innerText()).toMatch(/^3 steps\s+docs\/images\.md$/)
    }
    await shoot(p, width, 'collapsed')
    await done.click()
    await room.sendTyping()
    if (!other) {
      const rows = p.locator('.steps-list').first().locator('.subtext')
      await expect.poll(() => rows.allInnerTexts()).toEqual([
        '┣ shell List the survey files',
        expect.stringMatching(/^\s*34s\s*The gate labels come from the survey, not the map$/),
        '┣ read notes/footbridge.md',
        '◼︎ edit survey.md (+4-1)',
        expect.stringMatching(/^\s*8s\s*Thought$/),
        '┣ shell Run the map check',
        expect.stringMatching(/^\s*21s\s*The map check passes, write it up$/),
      ])
      expect(await p.locator('.steps-list .step-thought.live').count()).toBe(0)
      // One pitch: two steps sent in one message stand as close as two sent apart.
      const boxes = await rows.evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom] as const }))
      expect(boxes.slice(1).map(([top], i) => Math.round(top - boxes[i]![1]))).toEqual([0, 0, 0, 0, 0, 0])
    }
    await running.click()
    await room.sendTyping()
    // Opened, the live thought stays where it was, under the steps before it.
    if (!other) await expect.poll(() => p.locator('.unfolds + .steps-live .step-thought.live').innerText()).toMatch(/^\s*12s\s*Resize the images before the build$/)
    await shoot(p, width, 'expanded')
    await p.context().close()
  }, 60_000)
}

check('when the agent stops, the live thought folds in and the summary is its headline', async () => {
  if (other) return
  const p = await view(1440, 900)
  // No typing: the agent is not working, once the notice of a moment ago (which a window that
  // opens the thread is told of) and its grace have run out.
  await expect.poll(() => p.locator('button.steps').last().innerText(), { timeout: 30_000 }).toMatch(/^4 steps\s+Resize the images before the build$/)
  expect(await p.locator('.steps-live').count()).toBe(0)
  await p.context().close()
}, 60_000)
