// Markdown pipe tables in the built PWA: header words stay whole, nothing widens the page, and on
// phones each row becomes a card of "header: value" pairs instead of a table to scroll sideways.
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

const TABLE = [
  'Release readiness by service:',
  '',
  '| Service | Environment | Throughput | Availability | Regression | Owner notes |',
  '| --- | --- | ---: | ---: | --- | --- |',
  '| gateway | production | 1,240 | 99.98% | none | Rolled out behind the canary flag on Tuesday morning |',
  '| uploads | staging | 310 | 99.10% | flaky retries | Waiting on the storage migration before promoting |',
  '| search | production | 880 | 99.95% | none | Index rebuild finished overnight without errors |',
].join('\n')

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string
let thread: ThreadChannel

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
  cookie = (await pairedDevice(hub, 'Table phone')).cookie!
  thread = await demo.kimaki.threads.create({ name: 'Release readiness' })
  await thread.send(TABLE)
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

for (const [width, height] of [[390, 844], [320, 640], [1584, 991]] as const) {
  test.skipIf(!ready)(`at ${width}px table headers keep whole words, and on phones rows become cards`, async () => {
    const p = await open(width, height)
    try {
      await visit(p, `${origin}/#/c/${thread.id}`)
      const wrap = p.locator('.md-table-wrap').first()
      await wrap.waitFor()
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: path.join(process.env['HUB_SCREENSHOTS'], `md-table-${width}.png`) })
      const m = await wrap.evaluate((el) => {
        const range = document.createRange()
        const words = [...el.querySelectorAll('thead th')].map((th) => {
          // The widest single word in the header, measured with the cell's own font.
          const canvas = document.createElement('canvas').getContext('2d')!
          const cs = getComputedStyle(th)
          canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
          const word = Math.max(...th.textContent!.split(/\s+/).map((w) => canvas.measureText(w).width))
          range.selectNodeContents(th)
          // Lines of text, not the cell's height over the line height: the cell has padding.
          return { text: th.textContent, word, lines: new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size, content: range.getBoundingClientRect().width }
        })
        const body = el.closest('.message-body') ?? el.parentElement!
        return {
          words,
          wrap: el.getBoundingClientRect(),
          body: body.getBoundingClientRect(),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          overflowX: getComputedStyle(el).overflowX,
          page: document.documentElement.scrollWidth,
          viewport: document.documentElement.clientWidth,
        }
      })
      expect(m.page).toBeLessThanOrEqual(m.viewport)
      if (width >= 768) {
        for (const h of m.words) {
          if (!/\s/.test(h.text!.trim())) expect(h.lines, `${h.text} breaks inside the word`).toBe(1)
          expect(h.content + 0.5, `${h.text} squeezed`).toBeGreaterThanOrEqual(h.word)
        }
        // A markdown table has no card; a hovered row lights up 8px past the text on either side.
        expect(m.wrap.right).toBeLessThanOrEqual(m.body.right + 8.5)
        expect(await wrap.evaluate((el) => el.parentElement!.className)).toBe('md-table-card')
      } else {
        expect(m.wrap.right).toBeLessThanOrEqual(m.body.right + 0.5)
        expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
        const cards = await wrap.evaluate((el) => [...el.querySelectorAll('tbody tr')].map((tr) => ({
          display: getComputedStyle(tr).display,
          title: tr.querySelector('th')!.textContent,
          pairs: [...tr.querySelectorAll('td')].map((td) => [getComputedStyle(td, '::before').content.replace(/^"|"$/g, ''), td.textContent]),
        })))
        expect(cards.map((c) => c.display)).toEqual(['grid', 'grid', 'grid'])
        expect(cards[0]!.title).toBe('gateway')
        expect(cards[0]!.pairs).toEqual([['Environment', 'production'], ['Throughput', '1,240'], ['Availability', '99.98%'], ['Regression', 'none'], ['Owner notes', 'Rolled out behind the canary flag on Tuesday morning']])
        expect(await wrap.evaluate((el) => getComputedStyle(el.querySelector('thead')!).display)).toBe('none')
      }
    } finally {
      await p.context().close()
    }
  })
}
