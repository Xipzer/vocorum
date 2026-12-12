// Wide screens in the built PWA: no layout of their own and no wide mode. No Activity column, no
// Workspace column (it floats over the chat: workspace-popover.browser.test.ts), and the Dashboard
// keeps its one layout, grown with the window. What grows with the window is measured in
// no-wide-mode.browser.test.ts. Needs `pnpm build:web` and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath) && fs.existsSync(path.join(webDir, 'index.html'))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string
let ask: ThreadChannel

const open = async (width: number, height: number) => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await ctx.newPage()
  p.setDefaultTimeout(8000)
  return p
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Wide desk')).cookie!
  ask = await demo.kimaki.threads.create({ name: 'Pick the release train' })
  await ask.send(`<@${t.config.ownerUserId}> **Question:** Beta first, or straight to stable?`)
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('at 2560px the conversation keeps its own layout: no wide mode, text runs the lane, no extra columns', async () => {
  const p = await open(2560, 1440)
  try {
    await visit(p, `${origin}/#/c/${ask.id}`)
    await p.locator('.composer textarea').waitFor()
    expect(await p.locator('.wide-screen').count()).toBe(0)
    expect(await p.locator('.chat-header').getByRole('button', { name: 'Activity', exact: true }).count()).toBe(0)
    expect(await p.getByRole('complementary', { name: 'Workspace' }).count()).toBe(0)
    expect(await p.locator('.message > .message-body').first().evaluate((el) => getComputedStyle(el).maxWidth)).toBe('none')
    await visit(p, `${origin}/#/overview`)
    await p.locator('.db .ov-item', { hasText: 'Pick the release train' }).waitFor()
    expect(await p.locator('.ovg').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('at 3440px a session opens with no column beside it, even with the old Workspace column setting', async () => {
  const p = await open(3440, 1440)
  try {
    await p.addInitScript(() => localStorage.setItem('wideWorkspace', 'on'))
    await visit(p, `${origin}/#/c/${ask.id}`)
    await p.locator('.composer textarea').waitFor()
    await p.waitForTimeout(300)
    expect(await p.getByRole('complementary').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('at 1280px the Dashboard keeps its rows', async () => {
  const p = await open(1280, 800)
  try {
    await visit(p, `${origin}/#/c/${ask.id}`)
    await p.locator('.composer textarea').waitFor()
    expect(await p.locator('.activity-pane').count()).toBe(0)
    await visit(p, `${origin}/#/overview`)
    await p.locator('.ov .ov-item', { hasText: 'Pick the release train' }).waitFor()
    expect(await p.locator('.ovg').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)
