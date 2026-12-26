// A mark after a channel pill (a full stop, a comma, a bracket) stays on the pill's line: a long
// pill is cut short enough to leave room for it, on a phone too.
// Needs a built web and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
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
let channel = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Pill')).cookie!
  const long = await demo.kimaki.threads.create({ name: 'Loss of use deep dive with every quote and the long tail of each reply' })
  const thread = await demo.kimaki.threads.create({ name: 'Pill marks' })
  channel = thread.id
  await thread.send(`Let me read the main thread <#${long.id}>. Then the rest.`)
  await thread.send(`Dates: https://discord.com/channels/${hub.options.config.guildId}/${long.id}/${(await long.send('Quote one')).id}`)
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('on a phone a long channel pill wraps like text, as Discord\'s, and the full stop stays on its last line', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const i = cookie.indexOf('=')
    await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await ctx.newPage()
    p.setDefaultTimeout(8000)
    await visit(p, `${origin}/#/c/${channel}`)
    const glue = p.locator('.message .chip-glue', { hasText: 'Loss of use' })
    await glue.waitFor()
    const m = await glue.evaluate((el) => {
      const rects = [...el.querySelector('.channel-chip')!.getClientRects()]
      const chip = rects.at(-1)!
      const range = document.createRange()
      const mark = el.lastChild!
      range.setStart(mark, 0)
      range.setEnd(mark, 1)
      const dot = range.getBoundingClientRect()
      return { text: mark.textContent, chipBottom: chip.bottom, dotBottom: dot.bottom, dotLeft: dot.left, chipRight: chip.right, lines: rects.length }
    })
    expect(m.text).toBe('.')
    // The name is long enough to wrap, and the mark sits just after the pill's last line.
    expect(m.lines).toBeGreaterThan(1)
    expect(Math.abs(m.dotBottom - m.chipBottom)).toBeLessThan(6)
    expect(m.dotLeft).toBeGreaterThanOrEqual(m.chipRight - 1)
    // The sign that it leads to a message stands beside the name's last word, wherever the name wraps.
    const pill = p.locator('.message .channel-chip', { has: p.locator('svg:nth-of-type(2)') })
    for (let width = 330; width <= 430; width += 5) {
      await p.setViewportSize({ width, height: 844 })
      const [word, sign] = await pill.evaluate((el) => {
        const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange()
        let last: Node = el
        while (words.nextNode()) if (words.currentNode.textContent!.trim()) last = words.currentNode
        range.selectNodeContents(last)
        const at = [range.getBoundingClientRect(), [...el.querySelectorAll('svg')].at(-1)!.getBoundingClientRect()]
        return at.map((r) => (r.top + r.bottom) / 2)
      })
      expect(Math.abs(word! - sign!), `at ${width}`).toBeLessThan(6)
    }
  } finally {
    await ctx.close()
  }
}, 60_000)
