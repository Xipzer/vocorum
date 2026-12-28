// Message tables in the built PWA: headers and numbers on one line, number columns on the right,
// a table wider than its message scrolls sideways with its hidden edges fading out, and in a
// narrow message (by the message's width, not the screen's) each row of one that does not fit becomes a card.
// Needs `pnpm build:web` and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath) && fs.existsSync(path.join(webDir, 'index.html'))

const BAKES = [
  "**The new oven is better than the old one, but not perfect.** Over the first week:",
  '',
  '| Measure | Share of loaves burnt | Total time cooling | Typical wait at a table | Rye flour / sugar |',
  '|---|---|---|---|---|',
  '| Week one | **2.5%** | **6 minutes**, over 30 small trays | **12.5 s** | **80 / 40 bags** (peak 120) |',
  '| Saturday market day | 35% | 70 minutes | 30.5 s | 20 / 15 |',
  '| Old recipe, small | 15% | 50 minutes | 20.5 s | 30 / 10 |',
].join('\n')

const services = ['gateway', 'uploads', 'search', 'billing', 'auth', 'media']
const WIDE = [
  'Weekly service health:',
  '',
  '| Service | Region | Requests | p50 | p95 | p99 | Errors | Error rate | CPU | Memory | Uptime | Owner |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...services.map((s, i) => `| ${s} | region-${i + 1} | ${(1240 + i * 3517).toLocaleString('en-GB')} | ${12 + i} ms | ${48 + i * 7} ms | ${120 + i * 31} ms | ${i * 13} | ${(i * 0.07).toFixed(2)}% | ${31 + i * 6}% | ${(1.2 + i * 0.4).toFixed(1)} GB | ${(99.99 - i * 0.03).toFixed(2)}% | team-${s} |`),
].join('\n')

// The same table as Kimaki sends it (Discord cannot draw tables): a Components V2 container of
// "**Header** value" groups, one per column, split by separators.
const HEAD = ['Measure', 'Share of loaves burnt', 'Total time cooling', 'Typical wait at a table', 'Rye flour / sugar']
const ROWS = [
  ['Week one', '**2.5%**', '**6 minutes**, over 30 small trays', '**12.5 s**', '**80 / 40 bags** (peak 120)'],
  ['Saturday market day', '35%', '70 minutes', '30.5 s', '20 / 15'],
  ['Old recipe, small', '15%', '50 minutes', '20.5 s', '30 / 10'],
]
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
// Two columns as Kimaki sends them, a group of two lines per row: here one of them is too long for a line of a phone's table.
const LENDERS = {
  flags: 1 << 15,
  components: [{ type: 17, components: [['Harbour bank `0x5309…f32f`', '176'], ['Quayside (bridge) `0x2fc6…befe`', '114'], ['Pier fund `0x88d2…51d3`', '111']].flatMap(([name, boats], i) => [...(i ? [{ type: 14 }] : []), { type: 10, content: `**Lender** ${name}\n**Boats it paid for in our data** ${boats}` }]) }],
}
const COMMANDS = ['| Command | What it does |', '|---|---|', '| `/queue` | Waits until the work now going on is done, then sends your message |', '| `/undo` | Takes the last change back and leaves everything before it as it was |'].join('\n')

const PAIR = ['| Basket | Orders |', '|---|---|', '| 2 or more | 512 |', '| None | 6,204 |'].join('\n')

// Short values in four columns: as wide as a phone's message, not wider.
const DAYS = ['| February | Hours | One | Two |', '|---|---|---|---|', ...[10, 12, 13, 14, 15, 16].map((d) => `| Day ${d} | 08:00 to 17:00 | €5${d} | €6${d} |`)].join('\n')
const SENTENCES = ['| What was asked for there | What was done about it |', '|---|---|', '| The list keeps its place when a new message arrives below | It holds the first row he sees, and counts what came |', '| A long name does not push the time off the row | The name is cut with dots, the time stays |'].join('\n')

const EMPTY = '| Counted at | Tray | Recipe | Cost |\n|---|---|---|---|\n|  |  |  |  |'
const HEADERS = ['| Shop | Typical wait at a table | Longest time cooling |', '|---|---|---|', '| Old town | 4 min | 7 h |', '| Market row | 6 min | 66 h |'].join('\n')
// Shops with a long name each: a phone holds the table only with those names on two lines.
const shops = (n: number) => ['| Shop | Open | Loaves |', '|---|---|---|', ...Array.from({ length: n }, (_, i) => `| Old town by the harbour ${i} | 08:00 to 17:00 | 1,2${10 + i} |`)].join('\n')
const SIX = HEADERS.split('\n').slice(0, 3).concat(['Market row', 'Corner', 'Station', 'Bridge', 'Pier'].map((s) => `| ${s} | 6 min | 66 h |`)).join('\n')
const MANY = Array.from({ length: 150 }, (_, n) => `Step ${n}\n\n| step | ms |\n|---|---|\n| build | ${n} |`).join('\n\n')

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string
const threads: Record<string, string> = {}

const open = async (width: number, height: number, thread: string, touch = false) => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce', hasTouch: touch, isMobile: touch })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await ctx.newPage()
  p.setDefaultTimeout(8000)
  await visit(p, `${origin}/#/c/${threads[thread]}`)
  await p.locator('.md-table-wrap').first().waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

// Each cell's text: how many lines it takes, its alignment, and where its text ends on the right.
const cells = (p: Page) => p.locator('.md-table').first().evaluate((table) => [...table.querySelectorAll('th, td')].map((cell) => {
  const range = document.createRange()
  range.selectNodeContents(cell)
  const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))
  const cs = getComputedStyle(cell)
  return { text: cell.textContent!, scope: cell.getAttribute('scope'), cls: cell.className, column: (cell as HTMLTableCellElement).cellIndex, lines: tops.size, align: cs.textAlign, weight: Number(cs.fontWeight), right: range.getBoundingClientRect().right, cellRight: cell.getBoundingClientRect().right - parseFloat(cs.paddingRight) }
}))

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Table layout')).cookie!
  for (const [name, text] of Object.entries({ bakes: BAKES, wide: WIDE, pair: PAIR, container: CONTAINER, rye: RYE, lenders: LENDERS, commands: COMMANDS, days: DAYS, after: `What it costs:\n\n${DAYS}`, sentences: SENTENCES, empty: EMPTY, headers: HEADERS, six: SIX, shops6: shops(6), shops10: shops(10), many: MANY, quoted: BAKES.replace(/^/gm, '> '), file: { content: 'The plan', files: [{ name: 'plan.md', attachment: Buffer.from(`${DAYS}\n\n${BAKES}`) }] } })) {
    const thread = await demo.kimaki.threads.create({ name: `Table ${name}` })
    await thread.send(text as never)
    threads[name] = thread.id
  }
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

for (const [width, thread] of [[1440, 'bakes'], [3840, 'bakes']] as const) {
  test.skipIf(!ready)(`at ${width}px headers and numbers stay on one line and number columns sit on the right (${thread})`, async () => {
    const p = await open(width, 900, thread)
    try {
      const all = await cells(p)
      const headers = all.filter((c) => c.scope === 'col')
      expect(headers.every((c) => c.cls.includes('fit'))).toBe(true)
      for (const c of headers) expect(c.lines, `header "${c.text}"`).toBe(1)
      const numbers = all.filter((c) => c.cls.split(' ').includes('num'))
      // Columns 1 to 4 hold numbers; the row labels in column 0 do not.
      expect(new Set(numbers.map((c) => c.column))).toEqual(new Set([1, 2, 3, 4]))
      for (const c of numbers) {
        expect(c.lines, `"${c.text}"`).toBe(1)
        expect(c.align, `"${c.text}"`).toBe('right')
        expect(Math.abs(c.right - c.cellRight), `"${c.text}" ends on the column's right edge`).toBeLessThan(1)
      }
      const labels = all.filter((c) => c.scope === 'row')
      expect(labels.map((c) => c.text)).toEqual(['Week one', 'Saturday market day', 'Old recipe, small'])
      for (const c of labels) expect(c.weight).toBeGreaterThanOrEqual(500)
      const wrap = await p.locator('.md-table-wrap').first().evaluate((el) => ({ more: el.dataset['more'] ?? null, scroll: el.scrollWidth - el.clientWidth, boxed: Boolean(el.closest('.container')), card: getComputedStyle(el.parentElement!).borderTopWidth }))
      // A markdown table has no card box around it.
      expect(wrap.card).toBe('0px')
      expect({ ...wrap, card: undefined }).toEqual({ more: null, scroll: 0, boxed: false, card: undefined })
    } finally {
      await p.context().close()
    }
  })
}

// The same table as Kimaki sends it, a group of "**Label** value" lines per record, is never turned on
// its side: four records of five fields are a handful, each read on its own, so they stay Discord's
// cards, a group each, with Discord's bold labels and the value straight after.
test.skipIf(!ready)('a table sent as a container stays as Discord\'s cards: a record a group, bold labels, nothing sideways', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  try {
    const p = await ctx.newPage()
    await visit(p, `${origin}/#/c/${threads['container']}`)
    const message = p.locator('.message', { has: p.locator('.kv') }).last()
    await message.waitFor()
    expect(await message.locator('.md-table').count()).toBe(0)
    const cards = await message.locator('.kv').evaluateAll((all) => all.map((kv) => [...kv.querySelectorAll('.kv-row')].map((row) => {
      const dt = row.querySelector('dt')!, dd = row.querySelector('dd')!
      const a = dt.getBoundingClientRect(), b = dd.getBoundingClientRect()
      return { label: dt.textContent, weight: Number(getComputedStyle(dt).fontWeight), sameLine: Math.abs(a.top - b.top) < 2, after: b.left >= a.right }
    })))
    expect(cards).toHaveLength(4)
    for (const card of cards) {
      expect(card.map((r) => r.label)).toEqual(['Measure', 'Week one', 'Saturday market day', 'Old recipe, small'])
      for (const r of card) expect([r.weight, r.sameLine, r.after]).toEqual([700, true, true])
    }
  } finally {
    await ctx.close()
  }
})

test.skipIf(!ready)('a table wider than its message scrolls sideways, and the hidden side fades out', async () => {
  const p = await open(1024, 768, 'wide')
  try {
    const wrap = p.locator('.md-table-wrap').first()
    const state = () => wrap.evaluate((el) => ({ more: el.dataset['more'] ?? null, mask: getComputedStyle(el).maskImage, overflow: el.scrollWidth > el.clientWidth }))
    const start = await state()
    expect(start.overflow).toBe(true)
    expect(start.more).toBe('right')
    expect(start.mask).toContain('linear-gradient')
    await wrap.evaluate((el) => { el.scrollLeft = 100 })
    await expect.poll(async () => (await state()).more).toBe('left right')
    await wrap.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    await expect.poll(async () => (await state()).more).toBe('left')
    expect(await p.evaluate(() => document.scrollingElement!.scrollLeft)).toBe(0)
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('in a narrow message on a wide screen, each row of a table is a card; a two-column table stays a table', async () => {
  for (const [thread, cards] of [['bakes', true], ['pair', false]] as const) {
    const p = await open(1440, 900, thread)
    try {
      const wide = await p.locator('.md-table tbody tr').first().evaluate((tr) => getComputedStyle(tr).display)
      expect(wide).toBe('table-row')
      // A narrow pane: the message is 380px wide while the screen stays 1440px.
      await p.addStyleTag({ content: '.message > .message-body { width: 380px; max-width: 380px; }' })
      // Whether it fits is asked anew in the next picture, before that is drawn.
      await p.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))))
      const m = await p.locator('.md-table-wrap').first().evaluate((el) => {
        const tr = el.querySelector('tbody tr')!
        const title = tr.querySelector('th > .md-cell')!.getBoundingClientRect()
        const td = tr.querySelector('td')!
        return {
          display: getComputedStyle(tr).display,
          title: tr.querySelector('th')!.textContent,
          label: getComputedStyle(td, '::before').content,
          value: td.querySelector('.md-cell')!.getBoundingClientRect(),
          valueAlign: getComputedStyle(td.querySelector('.md-cell')!).textAlign,
          titleBottom: title.bottom,
          scroll: el.scrollWidth - el.clientWidth,
        }
      })
      if (!cards) {
        expect(m.display).toBe('table-row')
        continue
      }
      expect(m.display).toBe('grid')
      expect(m.title).toBe('Week one')
      expect(m.label).toBe('"Share of loaves burnt"')
      expect(m.valueAlign).toBe('left')
      expect(m.value.top).toBeGreaterThanOrEqual(m.titleBottom)
      expect(m.scroll).toBe(0)
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: path.join(process.env['HUB_SCREENSHOTS'], 'table-cards-narrow-pane.png') })
    } finally {
      await p.context().close()
    }
  }
})

// Each table on screen: how its rows are drawn, and how much of it lies past its edge.
const shapes = (p: Page) => p.locator('.md-table-wrap').evaluateAll((all) => all.map((el) => [getComputedStyle(el.querySelector('tbody tr')!).display, el.scrollWidth - el.clientWidth]))

test.skipIf(!ready)('on a phone a table that fits stays a table, and one that does not is cards, in a message, a quote and a file', async () => {
  for (const [thread, want] of [['days', [['table-row', 0]]], ['sentences', [['table-row', 0]]], ['empty', [['table-row', 0]]], ['bakes', [['grid', 0]]], ['quoted', [['grid', 0]]], ['file', [['table-row', 0], ['grid', 0]]]] as const) {
    const p = await open(390, 844, thread)
    try { expect(await shapes(p), thread).toEqual(want) } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('on a phone a small table stays one only with its words whole, a middling one with its labels and values so, a long one where it fits', async () => {
  // As a table: the most lines a header takes, and a label or value.
  for (const [thread, display, headers, rest] of [['days', 'table-row', 1, 1], ['headers', 'grid'], ['six', 'table-row', 2, 1], ['shops6', 'grid'], ['shops10', 'table-row', 1, 2], ['lenders', 'grid'], ['pair', 'table-row', 1, 1], ['commands', 'table-row', 1, 2]] as const) {
    const p = await open(390, 844, thread)
    try {
      expect(await shapes(p), thread).toEqual([[display, 0]])
      if (display === 'grid') continue
      const all = await cells(p), most = (of: typeof all) => Math.max(...of.map((c) => c.lines))
      expect([most(all.filter((c) => c.scope === 'col')), most(all.filter((c) => c.scope !== 'col'))], thread).toEqual([headers, rest])
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('on a touch screen a table and its lines begin where the words of its message do', async () => {
  for (const [width, thread] of [[390, 'days'], [390, 'after'], [1024, 'after']] as const) {
    const p = await open(width, 844, thread, true)
    try {
      const m = await p.locator('.md-table-card').first().evaluate((card) => {
        const body = card.closest('.message-body')!.getBoundingClientRect(), box = card.querySelector('tbody tr')!.getBoundingClientRect()
        const words = document.createRange(); words.selectNodeContents(card.querySelector('.md-cell')!)
        return { line: Math.round(box.left - body.left), words: Math.round(words.getBoundingClientRect().left - body.left), over: Math.max(0, Math.round(card.getBoundingClientRect().right - body.right)) }
      })
      expect(m, `${thread} at ${width}`).toEqual({ line: 0, words: 0, over: 0 })
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('a table is asked again whether it fits when the screen turns; while its words come it turns to cards once and stays so', async () => {
  const p = await open(390, 844, 'days')
  try {
    await p.setViewportSize({ width: 300, height: 844 })
    await expect.poll(() => shapes(p)).toEqual([['grid', 0]])
    await p.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => shapes(p)).toEqual([['table-row', 0]])
    const sent = (await demo.kimaki.threads.fetch(threads['days']!))!
    const message = (await sent.messages.fetch({ limit: 5 })).find((m) => m.content.includes('February'))!
    await message.edit(DAYS.replace('08:00 to 17:00', 'From eight in the morning until it closes at five in the evening'))
    await expect.poll(() => shapes(p)).toEqual([['grid', 0]])
    await message.edit(`${DAYS}\n\nAnd that is all of them.`)
    await p.getByText('And that is all of them.').waitFor()
    expect(await shapes(p)).toEqual([['grid', 0]])
    await message.edit(DAYS)
    await p.getByText('And that is all of them.').waitFor({ state: 'detached' })
    // Another width asks again.
    await p.setViewportSize({ width: 420, height: 844 })
    await expect.poll(() => shapes(p)).toEqual([['table-row', 0]])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a message with 150 tables is styled a few times as it opens, not anew for every table', async () => {
  const p = await open(1440, 900, 'days')
  try {
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Performance.enable')
    const styled = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleCount')!.value
    const before = await styled()
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${threads['many']}`)
    await expect.poll(() => p.locator('.md-table-wrap[data-fits]').count()).toBe(150)
    expect(await styled() - before).toBeLessThan(100)
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('on a phone a short header over a number column stays on one line, the column as wide as it', async () => {
  const p = await open(390, 844, 'rye')
  try {
    const m = await p.locator('.md-table-wrap').first().evaluate((el) => {
      const th = el.querySelector('thead th.num')!
      const range = document.createRange()
      range.selectNodeContents(th)
      const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
      const right = el.getBoundingClientRect().right
      return { text: th.textContent, lines, textW: range.getBoundingClientRect().width, cell: th.getBoundingClientRect().width, inside: th.getBoundingClientRect().right <= right + 0.5, scroll: el.scrollWidth - el.clientWidth }
    })
    expect(m.text).toBe('Rye a day')
    expect(m.lines).toBe(1)
    expect(m.cell).toBeGreaterThanOrEqual(m.textW)
    expect(m.inside).toBe(true)
    expect(m.scroll).toBe(0)
  } finally {
    await p.context().close()
  }
})
