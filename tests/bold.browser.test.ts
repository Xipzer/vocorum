// Bold in messages in the built PWA: heavier than the browser's 700 and in the bright text colour,
// so a bold phrase stands apart as plainly as Discord's; quiet lines keep their quieter bold.
// Needs `pnpm build:web` and a Playwright Chromium.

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
let thread: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Bold')).cookie!
  thread = await demo.kimaki.threads.create({ name: 'Bold text' })
  await thread.send('**The fixes worked.** None of the long dropouts have returned.\n-# **Quiet** subtext')
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`bold in a message is weight 750 in the bright text colour (${theme} theme); subtext keeps 500`, async () => {
    const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
    try {
      const i = cookie.indexOf('=')
      await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const p = await ctx.newPage()
      p.setDefaultTimeout(8000)
      if (theme === 'dark') await p.addInitScript(() => localStorage.setItem('theme', 'dark'))
      await visit(p, `${origin}/#/c/${thread.id}`)
      await p.locator('.paragraph strong', { hasText: 'The fixes worked.' }).waitFor()
      const m = await p.evaluate(() => {
        const style = (sel: string) => getComputedStyle(document.querySelector(sel)!)
        const probe = document.createElement('span')
        probe.style.color = 'var(--text-strong)'
        document.body.append(probe)
        const strongColour = getComputedStyle(probe).color
        probe.remove()
        return {
          weight: style('.paragraph strong').fontWeight,
          colour: style('.paragraph strong').color,
          body: style('.paragraph').color,
          strongColour,
          subtext: style('.subtext strong').fontWeight,
        }
      })
      expect(m.weight).toBe('750')
      expect(m.colour).toBe(m.strongColour)
      if (theme === 'vocorum') expect(m.colour).not.toBe(m.body)
      expect(m.subtext).toBe('500')
    } finally {
      await ctx.close()
    }
  })
}
