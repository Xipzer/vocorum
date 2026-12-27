// Message tables in WebKit, the engine of Safari and of the desktop app on macOS: the same layout
// as in Chromium, for a markdown table and for the same table sent as a container (as Kimaki does).
// WebKit here has no TLS and keeps no Secure cookie on plain http, so the hub is open on this
// computer and the app signs itself in. Needs `pnpm build:web` and Playwright's WebKit.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
// WebKit drivers are tied to one browser build: pinned to the cached Playwright WebKit.
import { webkit, type Browser } from 'playwright-webkit'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const webkitPath = process.env['PLAYWRIGHT_WEBKIT'] ?? (fs.existsSync(path.join(cache, 'webkit-2248/pw_run.sh')) ? path.join(cache, 'webkit-2248/pw_run.sh') : undefined)
const ready = Boolean(webkitPath) && fs.existsSync(path.join(webDir, 'index.html'))

const HEAD = ['Measure', 'Share of loaves burnt', 'Total time cooling', 'Typical wait at a table', 'Rye flour / sugar']
const ROWS = [
  ['Week one', '**2.5%**', '**6 minutes**, over 30 small trays', '**12.5 s**', '**80 / 40 bags** (peak 120)'],
  ['Saturday market day', '35%', '70 minutes', '30.5 s', '20 / 15'],
  ['Old recipe, small', '15%', '50 minutes', '20.5 s', '30 / 10'],
]
const MARKDOWN = [`| ${HEAD.join(' | ')} |`, `|${HEAD.map(() => '---').join('|')}|`, ...ROWS.map((r) => `| ${r.join(' | ')} |`)].join('\n')
const CONTAINER = {
  flags: 1 << 15,
  components: [{ type: 17, components: HEAD.slice(1).flatMap((h, j) => [...(j ? [{ type: 14 }] : []), { type: 10, content: [`**${HEAD[0]}** ${h}`, ...ROWS.map((r) => `**${r[0]}** ${r[j + 1]}`)].join('\n') }]) }],
}

// A two-column comparison sent as a container (titled groups), as on a phone: its number column
// under a short header ("Rye a day") must stay as wide as the header, never a letter a line. Long enough to stay a table.
const RYE = {
  flags: 1 << 15,
  components: [{ type: 17, components: [['Big ovens, 3 Jan to 14 May (132 days)', '60'], ['Small, since 15 May', '25'], ['Difference (most a baker can have sold)', '35'], ...Array.from({ length: 6 }, (_, i) => [`Oven ${i + 4}`, `${20 + i}`])].flatMap(([title, value], i) => [...(i ? [{ type: 14 }] : []), { type: 10, content: `${title}\n**Rye a day** ${value}` }]) }],
}

// As wide as a phone's message; and one far wider, in a file.
const DAYS = ['| February | Hours | One | Two |', '|---|---|---|---|', ...[10, 12, 13, 14].map((d) => `| Day ${d} | 08:00 to 17:00 | €5${d} | €6${d} |`)].join('\n')
const FILE = { content: 'The plan', files: [{ name: 'plan.md', attachment: Buffer.from(`${DAYS}\n\n${MARKDOWN}`) }] }

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
const threads: Record<string, string> = {}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: initHub(t.paths, { localAccess: 'open' }), port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  for (const [name, message] of Object.entries({ markdown: MARKDOWN, container: CONTAINER, rye: RYE, days: DAYS, file: FILE })) {
    const thread = await demo.kimaki.threads.create({ name: `Table ${name}` })
    await thread.send(message as never)
    threads[name] = thread.id
  }
  browser = await webkit.launch({ executablePath: webkitPath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

for (const thread of ['markdown']) {
  test.skipIf(!ready)(`WebKit draws the table (${thread}) as Chromium does: unboxed, numbers right on one line, labels leading; cards on a phone`, async () => {
    for (const width of [1440, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      try {
        const p = await ctx.newPage()
        p.setDefaultTimeout(15_000)
        await visit(p, `http://localhost:${hub.port}/#/c/${threads[thread]}`)
        const wrap = p.locator('.md-table-wrap').first()
        await wrap.waitFor()
        await p.evaluate(() => document.fonts.ready)
        const m = await wrap.evaluate((el) => {
          const lines = (cell: Element) => {
            const range = document.createRange()
            range.selectNodeContents(cell)
            return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
          }
          const first = el.querySelector('tbody tr')!
          return {
            boxed: Boolean(el.closest('.container')),
            row: getComputedStyle(first).display,
            headerLines: [...el.querySelectorAll('thead th')].map(lines),
            numbers: [...first.querySelectorAll('td.num')].map((td) => [getComputedStyle(td).textAlign, lines(td)]),
            labelWeight: Number(getComputedStyle(first.querySelector('th')!).fontWeight),
            scroll: el.scrollWidth - el.clientWidth,
          }
        })
        expect(m.boxed).toBe(false)
        expect(m.scroll).toBe(0)
        if (width === 1440) {
          expect(m.row).toBe('table-row')
          expect(m.headerLines).toEqual([1, 1, 1, 1, 1])
          expect(m.numbers).toEqual([['right', 1], ['right', 1], ['right', 1], ['right', 1]])
          expect(m.labelWeight).toBeGreaterThanOrEqual(500)
        } else {
          expect(m.row).toBe('grid')
        }
      } finally {
        await ctx.close()
      }
    }
  }, 60_000)
}

// Sent as a container (a group per record, as Kimaki does), it stays Discord's cards in WebKit too:
// no table, and the labels bold with their values on the same line.
test.skipIf(!ready)('WebKit draws the table sent as a container as Discord\'s cards, as Chromium does', async () => {
  for (const width of [1440, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const p = await ctx.newPage()
      p.setDefaultTimeout(15_000)
      await visit(p, `http://localhost:${hub.port}/#/c/${threads['container']}`)
      const message = p.locator('.message', { has: p.locator('.kv') }).last()
      await message.waitFor()
      expect(await message.locator('.md-table').count()).toBe(0)
      const rows = await message.locator('.kv-row').evaluateAll((all) => all.map((row) => {
        const dt = row.querySelector('dt')!, dd = row.querySelector('dd')!
        return [Number(getComputedStyle(dt).fontWeight), Math.abs(dt.getBoundingClientRect().top - dd.getBoundingClientRect().top) < 2]
      }))
      expect(rows).toHaveLength(16)
      for (const r of rows) expect(r).toEqual([700, true])
    } finally {
      await ctx.close()
    }
  }
}, 60_000)

test.skipIf(!ready)('WebKit on a phone: a short header over a number column stays on one line, the column as wide as it', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
  try {
    const p = await ctx.newPage()
    p.setDefaultTimeout(15_000)
    await visit(p, `http://localhost:${hub.port}/#/c/${threads['rye']}`)
    const wrap = p.locator('.md-table-wrap').first()
    await wrap.waitFor()
    await p.evaluate(() => document.fonts.ready)
    const m = await wrap.evaluate((el) => {
      const th = el.querySelector('thead th.num')!
      const range = document.createRange()
      range.selectNodeContents(th)
      const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
      return { text: th.textContent, lines, text_w: range.getBoundingClientRect().width, cell: th.getBoundingClientRect().width, scroll: el.scrollWidth - el.clientWidth }
    })
    expect(m.text).toBe('Rye a day')
    expect(m.lines).toBe(1)
    expect(m.cell).toBeGreaterThanOrEqual(m.text_w)
    expect(m.scroll).toBe(0)
  } finally {
    await ctx.close()
  }
}, 60_000)

test.skipIf(!ready)('WebKit on a phone: a table that fits stays a table, one that does not is cards, in a file too', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
  try {
    const p = await ctx.newPage()
    p.setDefaultTimeout(15_000)
    for (const [thread, want] of [['days', [['table-row', 0]]], ['file', [['table-row', 0], ['grid', 0]]]] as const) {
      await visit(p, `http://localhost:${hub.port}/#/c/${threads[thread]}`)
      await expect.poll(() => p.locator('.md-table-wrap').evaluateAll((all) => all.map((el) => [getComputedStyle(el.querySelector('tbody tr')!).display, el.scrollWidth - el.clientWidth])), { timeout: 10_000, message: thread }).toEqual(want)
    }
  } finally {
    await ctx.close()
  }
}, 60_000)
