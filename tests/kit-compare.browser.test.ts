// Several things compared (docs/compare.md), drawn by the kit alone in a page of its own.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { engine, executablePath, webkitRun } from './fold-kit.ts'

const kit = path.resolve(import.meta.dirname, '../web/workspace-kit')
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const check = test.skipIf(!executablePath)
let browser: Browser
beforeAll(async () => { if (executablePath) browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser })
afterAll(async () => { await browser?.close() })

const PIC = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2230%22/%3E'
const LONG = ['A very bright top-floor flat with a harbour terrace', 'Donaudampfschifffahrtsgesellschaftswohnung']
const things = (n: number) => Array.from({ length: n }, (_, i) => ({
  name: LONG[i] ?? `Flat ${i + 1}`, good: 'Bright.', bad: 'Loud.', place: '1 Made-up Street', ...(i === 1 && { pick: true }),
  facts: { Rent: `€${1000 + i * 100} a month`, Size: `${50 + i} m²`, Lift: 'Yes', ...(i && { Pets: 'No' }) },
  pictures: [{ src: PIC, caption: 'Kitchen' }, { src: 'data:image/png;base64,AAAA', caption: 'Bath' }],
}))
const spec = (n: number, more = {}) => ({ title: 'Compared', facts: [{ name: 'Rent', best: 'low' }, { name: 'Size', best: 'high' }], things: things(n), ...more })
const open = async (said: object | string, width: number, light = false, drawn = '.vk-compare h1', without = '') => {
  const p = await browser.newPage({ viewport: { width, height: 780 } }), errors: string[] = []
  p.on('pageerror', (e) => errors.push(String(e)))
  await p.route('http://pages.test/**', (r) => {
    const at = new URL(r.request().url()).pathname
    if (at === '/') return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html${light ? ' data-theme="light"' : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/kit/v3/kit.css"><script type="module" src="/kit/v3/kit.js"></script><script type="module" src="/kit/v3/compare.js"></script><style>@keyframes late{from{visibility:hidden}}[data-vk-compare-else]{animation:late 0s 1s both}</style><body class="vk"><main class="vk-page"><script type="application/json" data-vk-compare>${typeof said === 'string' ? said : JSON.stringify(said)}</script><p data-vk-compare-else>It did not load.</p></main>` })
    const file = path.join(kit, at.replace('/kit/', ''))
    return at !== without && fs.existsSync(file) ? r.fulfill({ contentType: TYPES[path.extname(file)] ?? 'text/plain', body: fs.readFileSync(file) }) : r.fulfill({ status: 404 })
  })
  await p.goto('http://pages.test/')
  await p.locator(drawn).waitFor()
  return { p, errors }
}

for (const n of [2, 8]) for (const width of [360, 1280]) for (const light of [false, true]) check(`${n} things, ${width} wide${light ? ', light' : ''}: all are there with their numbers, and the page does not slide sideways`, async () => {
  const { p, errors } = await open(spec(n), width, light)
  try {
    const names = width < 760 ? '.vk-cmp-row .vk-cmp-name' : '.vk-cmp-names td'
    expect((await p.locator(names).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(things(n).map((t, i) => `${i + 1} ${t.name}${i === 1 ? ' My pick' : ''}`))
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    // The best number of each fact that says which is best, and what is the same for all only once.
    expect(await p.locator(width < 760 ? '.vk-cmp-glance .vk-cmp-best' : '.vk-cmp-best').allInnerTexts()).toEqual(width < 760 ? ['€1000 a month', `${49 + n} m²`] : ['€1000 a month', `${49 + n} m²`])
    expect(await p.locator('.vk-cmp-same').first().innerText()).toMatch(/The same for all: Lift Yes|Both: /)
    // A picture that does not come says so.
    await expect.poll(() => p.locator('.vk-cmp-lost').count()).toBeGreaterThan(0)
    expect(await p.locator('[data-vk-compare-else]').count()).toBe(0)
    expect(errors).toEqual([])
  } finally { await p.close() }
}, 60_000)

for (const width of [360, 390]) check(`the four facts on a phone, ${width} wide: no word is broken in two, and each stands under its name`, async () => {
  const metro = ['1 min, Trianglen', '8 min, Frederiksberg', '2 min, Enghave Plads'], view = ['South, not shown', 'Harbour, unproven', 'Yard']
  const { p } = await open({ title: 'Flats', things: metro.map((m, i) => ({ name: `Flat ${i}`, facts: { 'All in, a month': `${19 + i},050 kr.`, Metro: m, View: view[i], Size: `${88 + i * 10} m²` } })) }, width)
  try {
    const broken = await p.locator('.vk-cmp-line').evaluateAll((lines) => lines.flatMap((line) => {
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), out: string[] = []
      for (let t = walk.nextNode(); t; t = walk.nextNode()) for (const w of t.nodeValue!.matchAll(/\S+/g)) {
        const r = document.createRange(); r.setStart(t, w.index); r.setEnd(t, w.index + w[0].length)
        if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) out.push(w[0])
      }
      return out
    }))
    expect(broken).toEqual([])
    const lefts = await p.locator('.vk-cmp-line').evaluateAll((lines) => lines.map((l) => [...l.children].map((c) => Math.round(c.getBoundingClientRect().left)).join()))
    expect(new Set(lefts).size).toBe(1)
  } finally { await p.close() }
}, 60_000)

check('two side by side: a number before each name and on each picture, and one chosen twice changes places', async () => {
  const { p } = await open(spec(4), 360)
  try {
    const [first, second] = [p.getByRole('combobox', { name: 'First' }), p.getByRole('combobox', { name: 'Second' })]
    expect((await first.locator('option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(things(4).map((t, i) => `${i + 1} ${t.name}`))
    const chosen = async () => [await first.inputValue(), await second.inputValue()]
    // My pick comes first.
    expect(await chosen()).toEqual(['1', '0'])
    const pictures = () => p.locator('.vk-cmp-both .vk-cmp-of .vk-cmp-n').allInnerTexts()
    expect((await pictures()).slice(0, 2)).toEqual(['2', '1'])
    await second.selectOption('1')
    expect(await chosen()).toEqual(['0', '1'])
    expect((await pictures()).slice(0, 2)).toEqual(['1', '2'])
  } finally { await p.close() }
}, 60_000)

for (const [what, best, values, marked] of [
  ['hours beside minutes', 'low', ['1 h 10 min', '45 min', '50 min'], []],
  ['two parts each', 'low', ['1 h 10 min', '1 h 40 min', '2 h 5 min'], []],
  ['kilometres beside metres', 'low', ['1.2 km', '900 m', '950 m'], []],
  ['another number first', 'low', ['Line 4, 3 min', 'Line 2, 5 min', 'Line 1, 9 min'], []],
  ['two currencies', 'low', ['€900', '$950', '€990'], []],
  ['one unit, words after it', 'low', ['8 min, M1 M2 M3', 'about 2 min, M3', '10 min to the bridge'], ['about 2 min, M3']],
  ['large numbers, one not known', 'low', ['19,050 kr. a month', '', '9.800 kr. a month'], ['9.800 kr. a month']],
  ['currency before, one without a number', 'low', ['CHF 1 200', 'On request', 'CHF 950'], ['CHF 950']],
  ['one and many', 'high', ['1 bedroom and an office', '2 bedrooms', '2 bedrooms, one small'], ['2 bedrooms', '2 bedrooms, one small']],
  ['a decimal below one', 'low', ['0.125 l', '0,5 l', '2 l'], ['0.125 l']],
  ['points of ten', 'high', ['8.4/10', '9,1/10', '7/10'], ['9,1/10']],
] as const) check(`the best is marked only where it is one: ${what}`, async () => {
  const { p } = await open({ facts: [{ name: 'It', best }], title: 'Best', things: values.map((v, i) => ({ name: `T${i}`, facts: v ? { It: v } : {} })) }, 1280)
  try { expect(await p.locator('.vk-cmp-best').allInnerTexts()).toEqual(marked) } finally { await p.close() }
}, 60_000)

check('a page that cannot be drawn says so: cut data, no things, and the file that draws it not there', async () => {
  for (const said of ['{"title":"Cut","things":[{"name', { things: [] }]) {
    const { p } = await open(said, 360, false, '[data-vk-compare-else]')
    try { await expect.poll(() => p.locator('main').innerText()).toBe('This comparison is damaged and cannot be drawn. Ask for it again in the chat.') } finally { await p.close() }
  }
  const { p } = await open(spec(2), 360, false, '[data-vk-compare-else]', '/kit/v3/compare.js')
  try { expect(await p.locator('main').innerText()).toBe('It did not load.') } finally { await p.close() }
}, 60_000)

check('a picture opens among those of its own thing; the area does not open', async () => {
  const big = PIC.replace('width=%2240%22 height=%2230%22', 'width=%22400%22 height=%22300%22'), area = { w: 800, h: 600, tiles: [[0, 0, big]], marks: [[100, 100, 0], [700, 500, 1]] }
  const of = ['Kitchen', 'Bath', 'View'].map((caption) => ({ src: big, caption })), said = spec(3, { area, things: things(3).map((t) => ({ ...t, pictures: of })) })
  const { p } = await open(said, 360)
  try {
    await p.locator('.vk-cmp-area').click({ position: { x: 60, y: 60 } })
    expect(await p.locator('.vk-viewer').count()).toBe(0)
    await p.locator('.vk-cmp-both .vk-cmp-pic').nth(2).click()
    const said = p.locator('.vk-viewer-caption')
    await expect.poll(() => said.innerText()).toContain('Bath')
    const seen = [await said.innerText()]
    for (let i = 0; i < 4; i++) { await p.keyboard.press('ArrowRight'); seen.push(await said.innerText()) }
    expect(new Set(seen).size).toBe(2)
    expect(seen.at(-1)).toContain('View')
  } finally { await p.close() }
}, 60_000)

check('on a wide page the names stay in view while all columns fit', async () => {
  const facts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Fact ${i}`, `V${i}`])), many = (n: number) => spec(n, { things: things(n).map((t, i) => ({ ...t, facts: { ...facts, Own: `${i}` } })) })
  for (const [n, stays] of [[3, true], [8, false]] as const) {
    const { p } = await open({ ...many(n), things: many(n).things.map((t, i) => ({ ...t, facts: Object.fromEntries(Object.entries(t.facts).map(([k, v]) => [k, `${v} ${i}`])) })) }, 1100)
    try {
      await p.evaluate(() => scrollTo(0, 900))
      const top = () => p.locator('.vk-cmp-names td').first().evaluate((el) => Math.round(el.getBoundingClientRect().top))
      if (stays) await expect.poll(top).toBe(0)
      else expect(await top()).toBeLessThan(-300)
      expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    } finally { await p.close() }
  }
}, 60_000)

check('the area is drawn with a number for each and its credit; without one there is none', async () => {
  const area = { w: 800, h: 600, tiles: [[0, 0, PIC], [256, 0, PIC]], marks: [[100, 100, 0], [700, 500, 1]] }
  const { p } = await open(spec(3, { area }), 360)
  try {
    expect(await p.locator('.vk-cmp-area .vk-cmp-n').allInnerTexts()).toEqual(['1', '2'])
    expect(await p.locator('.vk-cmp-credit').innerText()).toBe('© OpenStreetMap contributors')
  } finally { await p.close() }
  const none = await open(spec(3), 360)
  try { expect(await none.p.locator('.vk-cmp-where').count()).toBe(0) } finally { await none.p.close() }
}, 60_000)
