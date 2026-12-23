// A bar at the foot of a kit page (R179): the Briefing's answers bar in every version that has one, and a page's own
// `vk-footbar`. It stands a little above the edge, and nothing of the page that goes on under it shows below it or beside
// its round corners; where it rests in the page, its ground covers nothing of what follows.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { engine, executablePath, safeArea, webkitRun } from './fold-kit.ts'

const kit = path.resolve(import.meta.dirname, '../web/workspace-kit')
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const check = test.skipIf(!executablePath)
let browser: Browser
beforeAll(async () => { if (executablePath) browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser })
afterAll(async () => { await browser?.close() })

const words = 'Words that go by under the bar, from one side of the page to the other and on to the next line. '
const items = (n: number, ask: boolean) => Array.from({ length: n }, (_, i) => ({ id: `${ask ? 'ask' : 'told'}${i}`, title: `${i + 1}. What is it to be?`, text: [words.repeat(3)], ...(ask && { choices: [{ label: 'Yes', primary: true }, { label: 'No' }] }) }))
const spec = { id: 'foot', title: 'Where things stand', stats: [{ value: '3', label: 'open' }], callouts: [], sections: [{ title: 'Needs you', items: items(8, true) }, { title: 'Done', items: items(8, false) }] }
const briefing = `<script type="application/json" data-vk-briefing>${JSON.stringify(spec)}</script>`
const own = `<div>${`<p>${words.repeat(2)}</p>`.repeat(20)}</div><div class="vk-card vk-footbar"><button class="vk-btn">Save</button></div><p class="after">${words}</p>${`<p>${words}</p>`.repeat(30)}`

const open = async (version: string, body: string, light = false, home = 0) => {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await p.route('http://pages.test/**', (r) => {
    const at = new URL(r.request().url()).pathname
    if (at === '/') return r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/kit/${version}/kit.css"><script type="module" src="/kit/${version}/kit.js"></script><body class="vk"><main class="vk-page vk-stack">${body}</main>` })
    const file = path.join(kit, at.replace('/kit/', ''))
    return fs.existsSync(file) ? r.fulfill({ contentType: TYPES[path.extname(file)] ?? 'text/plain', body: fs.readFileSync(file) }) : r.fulfill({ status: 404 })
  })
  if (home) await safeArea(p, { bottom: home })
  await p.goto('http://pages.test/')
  if (light) await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.locator('.vk-brief-bar, .vk-footbar').waitFor()
  await p.evaluate(() => document.fonts.ready.then(() => true))
  return p
}
// What is seen from the bar's lower corners down to the edge, as wide as the bar, without the card itself.
const ground = async (p: Page) => {
  const b = (await p.locator('.vk-brief-bar, .vk-footbar').boundingBox())!, foot = b.y + b.height
  expect(844 - foot).toBeGreaterThanOrEqual(8)
  const under = await sharp(await p.screenshot({ clip: { x: b.x, y: foot, width: b.width, height: 844 - foot } })).removeAlpha().raw().toBuffer()
  const corner = await sharp(await p.screenshot({ clip: { x: b.x, y: foot - 2, width: 2, height: 2 } })).removeAlpha().raw().toBuffer()
  return Buffer.concat([under, corner]).toString('hex')
}

for (const [what, version, body] of [['a Briefing', 'v3', briefing], ['a Briefing of before', 'v2', briefing], ["a page's own bar", 'v3', own]] as const)
  for (const light of [false, true]) check(`${what} (${version}${light ? ', light' : ''}): nothing of the page shows under the bar at its foot`, async () => {
    const p = await open(version, body, light)
    try {
      const seen = new Set<string>()
      for (let y = 0; y <= 180; y += 9) {
        await p.evaluate((y) => window.scrollTo(0, y), y)
        seen.add(await ground(p))
      }
      expect(seen.size, 'the ground looks the same wherever the page stands').toBe(1)
      // And a press there reaches nothing that is hidden.
      expect(await p.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight - 3)?.closest('.vk-brief-bar, .vk-footbar') !== null)).toBe(true)
    } finally { await p.close() }
  }, 60_000)

for (const [what, body, after] of [['a Briefing', briefing, '.vk-brief-bar + *'], ["a page's own bar", own, '.after']] as const)
  for (const home of engine === 'chromium' ? [0, 34] : [0]) check(`${what}, ${home} for the home bar: at its place in the page the bar's ground covers nothing of what follows`, async () => {
    const p = await open('v3', body, false, home)
    try {
      await p.locator(after).evaluate((el) => el.scrollIntoView({ block: 'center' }))
      const at = await p.locator(after).evaluate((el) => {
        const bar = document.querySelector('.vk-footbar')!, foot = parseFloat(getComputedStyle(bar).bottom)
        return { foot, gap: el.getBoundingClientRect().top - bar.getBoundingClientRect().bottom }
      })
      expect(at.foot).toBe(8 + home)
      expect(at.gap).toBeGreaterThanOrEqual(at.foot)
    } finally { await p.close() }
  }, 60_000)
