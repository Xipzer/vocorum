// A series of a chart on a page that an agent made can say what it measures: then its marks, its key and its line in the tip have the
// hue the app gives that. The hues themselves are the app's by themes.test.ts.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { engine, executablePath, webkitRun } from './fold-kit.ts'

const kit = path.resolve(import.meta.dirname, '../web/workspace-kit')
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
let browser: Browser
beforeAll(async () => { if (executablePath) browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser })
afterAll(async () => { await browser?.close() })

const labels = ['Mon', 'Tue', 'Wed']
const CHARTS = {
  // Says what each is.
  named: { type: 'line', labels, series: [{ name: 'Memory', measure: 'memory', values: [41, 44, 52] }, { name: 'Processor', measure: 'cpu', values: [12, 31, 20] }] },
  bars: { type: 'bar', labels, series: [{ name: 'Orders', values: [3, 5, 4] }, { name: 'Spent', measure: 'spend', values: [1, 2, 3] }] },
  // Two computers' memory, a word the app has no hue for, and nothing said.
  twice: { type: 'line', labels, series: [{ name: 'atlas', measure: 'memory', values: [41, 44, 52] }, { name: 'juno', measure: 'memory', values: [20, 22, 21] }] },
  other: { type: 'line', labels, series: [{ name: 'Beans', measure: 'beans', values: [1, 2, 3] }, { name: 'Peas', values: [3, 2, 1] }] },
}

for (const theme of ['vocorum', 'light']) test.skipIf(!executablePath)(`${theme}: what a series says it measures has its hue; two of one measure, and what says nothing, have the colours that tell series apart`, async () => {
  const p = await browser.newPage({ viewport: { width: 600, height: 1200 } })
  try {
    await p.route('http://pages.test/**', (r) => {
      const at = new URL(r.request().url()).pathname
      if (at === '/') return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="/kit/v3/kit.css"><script type="module" src="/kit/v3/kit.js"></script><body class="vk">${Object.entries(CHARTS).map(([id, spec]) => `<div id="${id}" data-vk-chart><script type="application/json">${JSON.stringify(spec)}</script></div>`).join('')}` })
      const file = path.join(kit, at.replace('/kit/', ''))
      return fs.existsSync(file) ? r.fulfill({ contentType: TYPES[path.extname(file)] ?? 'text/plain', body: fs.readFileSync(file) }) : r.fulfill({ status: 404 })
    })
    await p.goto('http://pages.test/')
    await p.locator('#other .vk-chart-line').first().waitFor()
    const seen: Record<string, string[][]> = {}
    for (const id of Object.keys(CHARTS)) {
      const plot = (await p.locator(`#${id} svg`).boundingBox())!
      await p.mouse.move(plot.x + plot.width / 2, plot.y + plot.height / 2)
      await p.locator(`#${id} .vk-chart-tip`).waitFor()
      // By series: every colour it is drawn in, and the token that is.
      seen[id] = await p.locator(`#${id}`).evaluate((root) => {
        const probe = root.appendChild(document.createElement('i')), tokens = [...['memory', 'cpu', 'spend'].map((x) => `measure-${x}`), 'series-1', 'series-2']
        const is = Object.fromEntries(tokens.map((x) => { probe.style.color = `var(--vk-${x})`; return [getComputedStyle(probe).color, x] }))
        probe.remove()
        return [1, 2].map((n) => [...new Set([...root.querySelectorAll(`.vk-s${n}`)].flatMap((el) => { const s = getComputedStyle(el); return el.matches('.vk-chart-line') ? [s.stroke] : el.matches('rect, circle') ? [s.fill] : [getComputedStyle(el, '::before').backgroundColor] }))].map((c) => is[c] ?? c))
      })
    }
    expect(seen).toEqual({ named: [['measure-memory'], ['measure-cpu']], bars: [['series-1'], ['measure-spend']], twice: [['series-1'], ['series-2']], other: [['series-1'], ['series-2']] })
    // The names stay words: none of them is in a hue.
    expect(await p.locator('.vk-chart-key > span').evaluateAll((all) => new Set(all.map((el) => getComputedStyle(el).color)).size)).toBe(1)
  } finally { await p.close() }
})
