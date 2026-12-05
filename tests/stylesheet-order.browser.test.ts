// A component's stylesheet comes after the base sheet in the built PWA (web/src/stylesheets.ts),
// so between two rules of equal weight on one element the component's wins. Measured on a board:
// its table block carries the base sheet's `.ws-table-wrap` and the board's own `.bb-table`.
// Needs `pnpm build:web` and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

// The Workspace popover (phase 0) hides the old board panel and its typed blocks; phase 3 deletes them and these tests.
const OLD_BOARD_HIDDEN = true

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

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(OLD_BOARD_HIDDEN || !ready)("a board's table block keeps its own height limit over the base sheet's", async () => {
  const device = await pairedDevice(hub, 'Order desk')
  const rows = Array.from({ length: 40 }, (_, i) => [`row ${i}`, String(i)])
  const table = '```board:table\n' + JSON.stringify({ columns: ['Name', 'Value'], rows }) + '\n```'
  await demo.thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Long table\nv: 1\n---\n## Results\n${table}\n`) }] })
  await waitFor(async () => (await device.json<{ board?: { versions: unknown[] } }>(`/client/threads/${demo.thread.id}/panels`)).board?.versions.length === 1)

  const origin = `http://localhost:${hub.port}`
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const i = device.cookie!.indexOf('=')
    await ctx.addCookies([{ name: device.cookie!.slice(0, i), value: device.cookie!.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await ctx.newPage()
    p.setDefaultTimeout(8000)
    await visit(p, `${origin}/#/c/${demo.thread.id}?p=board`)
    const block = p.getByRole('region', { name: 'Agent board' }).locator('.ws-table-wrap.bb-table')
    await block.locator('tbody tr').nth(39).waitFor({ state: 'attached' })
    // Forty rows scroll inside the block instead of running the board on for a screen and more.
    expect(await block.evaluate((el) => getComputedStyle(el).maxHeight)).toBe('320px')
    expect(Math.round((await block.boundingBox())!.height)).toBeLessThanOrEqual(320)
    expect(await block.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  } finally {
    await ctx.close()
  }
}, 60_000)
