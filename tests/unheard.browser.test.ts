// The pearl of an agent nobody hears of (web/src/unheard.css). Every colour it goes through is read over what really lies
// behind it, in every theme and colour theme. And it is one thing: a row's mark and its name in one layer, each where it
// was, all rows in step, and over into what is true without a dark moment or a jump.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import type { SessionSummary } from '../src/sessions.ts'
import { ratioOf } from './contrast-kit.ts'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { levels } from './level-kit.ts'

let f: Fold
const ids: string[] = [], threads: Array<{ send: (text: string) => Promise<unknown> }> = []
// The first is opened, the last two have news.
const NAMES = ['Harbour lamps', 'Lighthouse 🚢 rota', 'قائمة المراكب', 'Tide tables for the week, checked against the old almanac', 'Mend the nets', 'Old pier', 'Paint the boat', 'Storm log']
const DOES = ['busy', 'busy', 'background', 'busy', 'waiting', 'idle', 'busy', 'background']
const feed = () => f.hub.sessions.activity as unknown as { hello: (machine: string) => string; report: (machine: string, told: object) => void; limits: { quiet: number; gone: number } }
const report = (does = DOES) => feed().report('workstation', { epoch: feed().hello('workstation'), seq: 1, threads: ids.map((id, i) => ({
  id, running: does[i] === 'busy', workers: false, waiting: does[i] === 'waiting', ...(does[i] === 'busy' && { startedAt: Date.now() - 134_000 }), ...(does[i] === 'background' && { background: 1 }),
})) })
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  for (const name of NAMES) {
    const thread = await (await f.demo.website.send(name)).startThread({ name })
    await thread.send('Ready')
    ids.push(thread.id)
    threads.push(thread)
  }
  await threads[1]!.send(`Reported to https://discord.com/channels/${f.demo.website.guild.id}/${ids[0]}.`)
  await waitFor(() => ids.every((id) => f.hub.sessions.summaryOf(id)))
  // One report stands as long as a page is looked at.
  feed().limits.quiet = feed().limits.gone = 3_600_000
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const HUB = '**/client/**'
const row = (p: Page, id: string) => p.locator(`.sidebar [data-thread-row][data-nav="${id}"]`)
/** A page with the first thread open, and the way to take its line. */
async function open(size: 'desktop' | 'phone', kept: Record<string, string> = {}, more?: (sessions: SessionSummary[]) => SessionSummary[]) {
  report()
  const p = await f.page(size, kept)
  if (more) await p.route('**/client/overview', async (r) => { const answer = await r.fetch(), all = await answer.json() as { sessions: SessionSummary[] }; await r.fulfill({ response: answer, json: { ...all, sessions: more(all.sessions) } }) })
  let away = false
  const lines = new Set<{ close: () => unknown }>()
  await p.routeWebSocket('**/client/events', (client) => { if (away) return void client.close(); client.connectToServer(); lines.add(client) })
  await f.go(p, `#/c/${ids[0]}`)
  await row(p, ids[0]!).and(p.locator('[data-thread-activity="busy"]')).waitFor({ state: 'attached' })
  for (const i of [6, 7]) await threads[i]!.send('Ready again')
  await row(p, ids[7]!).and(p.locator('.unread')).waitFor({ state: 'attached' })
  return {
    p,
    lose: async () => { away = true; await p.route(HUB, (r) => r.abort()); for (const line of lines) await line.close(); await p.locator('.pearl-words, .name-pearl').first().waitFor({ state: 'attached', timeout: 15_000 }) },
    back: async () => { away = false; await p.unroute(HUB) },
  }
}
const toList = async (p: Page) => { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.waitForTimeout(600) }

type Rect = [x: number, y: number, w: number, h: number]
type Spot = { what: string; at: Rect; least: number }
type Colour = [number, number, number]
type Weak = { theme: string; what: string; ratio: number; ink: string; ground: string }
const hex = (c: Colour) => `#${c.map((n) => n.toString(16).padStart(2, '0')).join('')}`
const raw = async (p: Page) => { const { data, info } = await sharp(await p.screenshot({ animations: 'allow', caret: 'hide' })).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, width: info.width } }
const pixel = ({ data, width }: { data: Buffer; width: number }, x: number, y: number): Colour => { const i = (y * width + x) * 3; return [data[i]!, data[i + 1]!, data[i + 2]!] }

/** The weakest colour of each spot on the page in each theme: its letters drawn as a whole band, at five moments of the way it
 *  flows, a fifth of it apart. */
async function weakest(p: Page) {
  const themes = await p.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`*, *::before, *::after { transition: none !important; }
      [data-look='whole'] :is(.name-pearl, .pearl-words) { -webkit-background-clip: border-box !important; background-clip: border-box !important; }
      [data-look='whole'] :is(.name-pearl, .pearl-words) * { visibility: hidden !important; }
      [data-look='bare'] :is(.name-pearl, .pearl-words, .st.unheard, [data-unheard] .emoji) { visibility: hidden !important; }
      [data-look='bare'] [data-edge='unheard']::before { background: none !important; }`)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    const found: Array<[theme: string, gradient?: string]> = ['vocorum', 'light', 'ash', 'dark', 'onyx'].map((id) => [id])
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) {
          const id = /^:root\[data-theme-gradient=['"]?([a-z0-9-]+)['"]?\]$/.exec(rule.selectorText)?.[1], base = rule.style.getPropertyValue('--theme-base').trim().replace(/['"]/g, '')
          if (id && base) found.push([base === 'og' ? 'dark' : base, id])
        } else if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
      }
    }
    for (const s of document.styleSheets) walk(s.cssRules)
    return found
  })
  expect(themes.length).toBeGreaterThan(20)
  const spots: Spot[] = await p.evaluate(() => {
    const out: Array<{ what: string; at: [number, number, number, number]; least: number }> = []
    const add = (el: Element, what: string, x: number, y: number, w: number, h: number, least: number, seen = [x + w * 0.1, x + w / 2, x + w * 0.9]) => {
      // The card beside a row lets the pointer through: nothing lies over that. And a card's own button lies over all of it, unseen.
      const shows = (at: number) => { const top = document.elementFromPoint(at, y + h / 2); return Boolean(el.closest('.thread-peek') || (top && (el.contains(top) || top.contains(el) || (top.matches('.thread-open') && top.closest('.panel-thread')?.contains(el))))) }
      if (w >= 2 && h >= 2 && x >= 0 && y >= 0 && x + w <= innerWidth && y + h <= innerHeight && seen.every(shows)) out.push({ what, at: [x, y, w, h], least })
    }
    for (const el of document.querySelectorAll('.name-pearl, .pearl-words')) {
      const text = document.createRange()
      text.selectNodeContents(el)
      const t = text.getBoundingClientRect(), box = el.getBoundingClientRect(), left = Math.max(t.left, box.left), right = Math.min(t.right, box.right), line = Math.min(20, box.height)
      const place = el.closest('.channel') ? `${el.closest('.channel.active') ? 'the open row' : el.closest('.channel.unread') ? 'an unread row' : 'a read row'}${el.closest('.channel')!.matches(':hover') ? ' under the pointer' : ''}` : `words in ${[...(el.closest('.status-line, .thread-peek, .panel-thread, .today-row, .run-row, .agent-now, .agent-row, .link-item, .vcard-row') ?? el.parentElement!).classList][0]}`
      // Without the line's outermost pixels: a band is half drawn there, and no letter reaches them.
      add(el, place, left, box.top + (box.height - line) / 2 + 1, right - left, line - 2, 4.5)
      if (el.matches('.name-pearl')) add(el, 'the mark of a row', box.left + 0.5, box.top + box.height / 2 - 2, 2.5, 4, 3, [left + 4])
      if (el.matches('[data-dot]')) add(el, 'the dot before words', box.left + 2, box.top + box.height / 2 - 2, 4, 4, 3)
    }
    for (const el of document.querySelectorAll('.st.unheard')) { const r = el.getBoundingClientRect(); add(el, 'a dot', r.left + r.width / 4, r.top + r.height / 4, r.width / 2, r.height / 2, 3) }
    for (const el of document.querySelectorAll('[data-edge="unheard"]')) { const r = el.getBoundingClientRect(); add(el, 'the edge of a card', r.left + 1, r.top + 14, 3, r.height - 28, 3) }
    return out
  })
  const worst = new Map<string, Weak>()
  for (const [theme, gradient] of themes) {
    await p.evaluate(([theme, gradient]) => {
      document.documentElement.dataset['theme'] = theme
      if (gradient) document.documentElement.dataset['themeGradient'] = gradient
      else delete document.documentElement.dataset['themeGradient']
      document.documentElement.dataset['look'] = 'bare'
    }, [theme, gradient] as const)
    const ground = await raw(p)
    await p.evaluate(() => { document.documentElement.dataset['look'] = 'whole' })
    for (const part of [0, 1, 2, 3, 4]) {
      await p.evaluate((part) => { for (const a of document.getAnimations()) if ((a as CSSAnimation).animationName === 'pearl') { a.pause(); a.currentTime = Number(a.effect!.getTiming().duration) * part / 5 + 1 } }, part)
      const drawn = await raw(p)
      for (const { what, at: [x, y, w, h], least } of spots) for (let j = Math.ceil(y); j < Math.floor(y + h); j++) for (let i = Math.ceil(x); i < Math.floor(x + w); i++) {
        const ink = pixel(drawn, i, j), under = pixel(ground, i, j), ratio = Math.round(ratioOf(ink, under) * 100) / 100, key = `${gradient ?? theme} ${what}`
        if (ratio - least < (worst.get(key)?.ratio ?? 99) - least) worst.set(key, { theme: gradient ?? theme, what, ratio, ink: hex(ink), ground: hex(under) })
      }
    }
    await p.evaluate(() => { delete document.documentElement.dataset['look'] })
  }
  return { spots, worst: [...worst.values()] }
}
/** What is under its measure, as text. */
const tooWeak = ({ spots, worst }: Awaited<ReturnType<typeof weakest>>) => {
  const least = new Map(spots.map((s) => [s.what, s.least]))
  if (process.env['PEARL_TABLE']) fs.appendFileSync(process.env['PEARL_TABLE'], worst.sort((a, b) => a.ratio - b.ratio).slice(0, 60).map((w) => `${w.ratio.toFixed(2)} ${w.what} in ${w.theme}: ${w.ink} on ${w.ground}\n`).join(''))
  return worst.filter((w) => w.ratio < least.get(w.what)!).map((w) => `${w.ratio} ${w.what} in ${w.theme}: ${w.ink} on ${w.ground}`)
}
const kinds = ({ spots }: { spots: Spot[] }) => [...new Set(spots.map((s) => s.what))].sort()

test.skipIf(!behaviour || engine !== 'chromium')('every colour can be read in every theme: the list, a row under the pointer and its card, the line over the box', async () => {
  const { p, lose } = await open('desktop')
  try {
    await row(p, ids[1]!).hover()
    await p.locator('.thread-peek').waitFor()
    await lose()
    await p.waitForTimeout(1200)
    const seen = await weakest(p)
    expect(kinds(seen)).toEqual(['a read row', 'a read row under the pointer', 'an unread row', 'the dot before words', 'the mark of a row', 'the open row', 'words in status-line', 'words in thread-peek'])
    expect(tooWeak(seen)).toEqual([])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour || engine !== 'chromium')('every colour can be read in every theme: the cards of the Threads list and of Agents', async () => {
  const { p, lose } = await open('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header button[aria-label="Threads"]').click()
    await p.locator('.side-panel .thread-row').first().waitFor()
    await lose()
    await p.waitForTimeout(1200)
    const cards = await weakest(p)
    expect(kinds(cards)).toEqual(expect.arrayContaining(['the edge of a card', 'words in result']))
    // No hue of a measure is among them, and none of it is a bar of anything.
    expect(await levels(p)).toEqual([])
    expect(tooWeak(cards)).toEqual([])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour || engine !== 'chromium')('every colour can be read in every theme on a phone: its list, and an agent\'s own page', async () => {
  const { p, lose } = await open('phone')
  try {
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.agent-now').waitFor()
    await lose()
    await p.waitForTimeout(1200)
    const page = await weakest(p)
    expect(kinds(page)).toEqual(expect.arrayContaining(['a dot', 'words in agent-card']))
    expect(tooWeak(page)).toEqual([])
  } finally { await p.context().close() }
  const list = await open('phone')
  try {
    await toList(list.p)
    await list.lose()
    await list.p.waitForTimeout(1200)
    const seen = await weakest(list.p)
    expect(kinds(seen)).toEqual(expect.arrayContaining(['a read row', 'an unread row', 'the mark of a row']))
    expect(tooWeak(seen)).toEqual([])
  } finally { await list.p.context().close() }
}, 240_000)

/** Where a row's own mark and its letters are drawn, and where the layer over them has both. */
const drawnAt = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.sidebar .channel[data-thread-activity]')].map((row) => {
  const name = row.querySelector('.channel-name')!, over = row.querySelector('.name-pearl'), box = row.getBoundingClientRect(), mark = getComputedStyle(row, '::after')
  const letters = (el: Element) => { const r = document.createRange(); r.selectNode([...el.childNodes].find((n) => n !== over)!); const { left, top } = r.getBoundingClientRect(); return [left, top].map((n) => Math.round(n * 10) / 10) }
  const half = parseFloat(mark.height) / 2, sign = over && getComputedStyle(over, '::before'), at = over?.getBoundingClientRect()
  return {
    id: row.getAttribute('data-nav') ?? `linked ${row.getAttribute('data-opens')}`, waits: row.getAttribute('data-thread-activity') === 'waiting',
    letters: letters(name), over: over && letters(over),
    mark: [box.left + parseFloat(mark.left), box.top + parseFloat(mark.top) + parseFloat(mark.marginTop) + half].map((n) => Math.round(n * 10) / 10),
    sign: over && [at!.left + parseFloat(sign!.left), at!.top + parseFloat(sign!.top) + parseFloat(sign!.marginTop) + parseFloat(sign!.height) / 2].map((n) => Math.round(n * 10) / 10),
  }
}))
/** Since when each that moves goes round. What is covered stands still meanwhile (still.ts). */
const turns = (p: Page) => p.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName === 'pearl' && a.playState === 'running').map((a) => a.startTime))

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the mark and the name are one layer, each where it was, and every row turns with the others`, async () => {
  // One with a line under its name, and the channel over them, which is one conversation with its agent.
  await fetch(`${f.hub.localUrl}/hub/threads/${ids[6]}/meta`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ role_line: 'Two coats, the second one in white' }) })
  const { p, lose } = await open(size, {}, (sessions) => [...sessions, { ...sessions.find((s) => s.id === ids[0])!, id: f.demo.website.id, title: 'One talk' }])
  try {
    if (size === 'desktop') {
      // The linked ones under the open thread are rows too, further in and with a sign before their name.
      await p.locator('.sidebar .linked-chip, .sidebar [aria-label$="linked session"]').first().click()
      await p.locator('.sidebar .linked-row').first().waitFor()
    } else await toList(p)
    await p.waitForTimeout(500)
    const before = await drawnAt(p)
    expect(before.filter((r) => !r.waits).length).toBe(size === 'desktop' ? 8 : 7)
    expect(before.every((r) => r.over === null)).toBe(true)
    await lose()
    await p.waitForTimeout(1200)
    const now = await drawnAt(p)
    expect(now.map(({ id, letters }) => ({ id, letters }))).toEqual(before.map(({ id, letters }) => ({ id, letters })))
    const moving = now.filter((r) => r.over)
    expect(moving.map((r) => r.id)).toEqual(before.filter((r) => !r.waits).map((r) => r.id))
    for (const r of moving) {
      expect(r.over, r.id).toEqual(r.letters)
      expect(Math.abs(r.sign![0]! - r.mark[0]!), `${r.id}: the mark from the edge`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(r.sign![1]! - r.mark[1]!), `${r.id}: the mark's middle`).toBeLessThanOrEqual(0.5)
    }
    const all = await turns(p)
    expect(all.length).toBeGreaterThanOrEqual(moving.length)
    expect(new Set(all).size).toBe(1)
    // One that comes later turns with them as soon as it moves.
    if (size === 'phone') {
      await row(p, ids[1]!).tap()
      await p.locator('.status-line .pearl-words').waitFor()
      await expect.poll(async () => new Set(await turns(p)).size, { timeout: 1000 }).toBe(1)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('to who reads it aloud or copies it a name is the name, with what is known beside it', async () => {
  const { p, lose } = await open('desktop')
  try {
    await lose()
    const one = p.locator('.sidebar').getByRole('button', { name: NAMES[1], exact: true })
    expect(await one.getAttribute('aria-description')).toMatch(/^was working, last heard of at \d\d:\d\d$|^was working, last heard of at \d{1,2}:\d\d [AP]M$/)
    expect(await one.locator('.name-pearl').getAttribute('aria-hidden')).toBe('true')
    const words = p.locator('.status-line .pearl-words')
    await words.waitFor()
    expect(await words.innerText()).toMatch(/^Was working, last heard of at /)
    const copied = await p.evaluate((id) => {
      const name = document.querySelector(`.sidebar [data-thread-row][data-nav="${id}"] .channel-name`)!, all = document.createRange()
      all.selectNodeContents(name)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(all)
      return getSelection()!.toString()
    }, ids[7])
    expect(copied.split(NAMES[7]!).length - 1).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the truth comes to the mark and the name together, without a moment darker than both', async () => {
  const { p, lose, back } = await open('desktop')
  try {
    await lose()
    await p.waitForTimeout(1200)
    // Meanwhile one came to rest.
    report(DOES.map((does, i) => (i === 3 ? 'idle' : does)))
    await p.evaluate((ids) => {
      const seen: Array<Array<[layer: number, letters: number, mark: number] | null>> = ((window as unknown as { seen: unknown }).seen = [])
      const alpha = (colour: string) => { const parts = colour.match(/[\d.]+/g)!.map(Number); return parts.length > 3 ? parts[3]! : 1 }
      const look = () => {
        seen.push(ids.map((id) => {
          const row = document.querySelector(`.sidebar [data-thread-row][data-nav="${id}"]`)!, name = row.querySelector('.channel-name')!, over = row.querySelector('.name-pearl')
          return over && [Number(getComputedStyle(over).opacity), alpha(getComputedStyle(name).webkitTextFillColor), Number(getComputedStyle(row, '::after').opacity)]
        }))
        if (seen.length < 3000) requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, [ids[0], ids[3], ids[6]])
    await back()
    await p.waitForFunction(() => !document.querySelector('.name-pearl'), null, { timeout: 20_000 })
    const seen = await p.evaluate(() => (window as unknown as { seen: Array<Array<[number, number, number] | null>> }).seen)
    for (const at of [0, 1, 2]) {
      const way = seen.map((all) => all[at]).filter((one): one is [number, number, number] => one != null && one[0] < 1)
      // Not from one picture to the next: it takes its time, and goes one way.
      expect(way.length).toBeGreaterThan(4)
      expect(way.every((one, i) => !i || one[0] <= way[i - 1]![0])).toBe(true)
      expect(Math.max(...way.map(([layer, letters]) => (1 - layer) * (1 - letters))), 'the letters').toBeLessThan(0.08)
    }
    expect(await row(p, ids[0]!).getAttribute('data-thread-activity')).toBe('busy')
    expect(await row(p, ids[3]!).getAttribute('data-thread-activity')).toBe(null)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a name turns to pearl without a moment in which less of it is seen', async () => {
  const { p, lose } = await open('desktop')
  try {
    await p.evaluate((id) => {
      const seen: number[] = (window as unknown as { seen: number[] }).seen = []
      const look = () => {
        const name = document.querySelector(`.sidebar [data-thread-row][data-nav="${id}"] .channel-name[data-unheard]`), pearl = name?.querySelector('.name-pearl')
        if (name && pearl) {
          const paint = document.createElement('canvas').getContext('2d')!
          paint.fillStyle = getComputedStyle(name).webkitTextFillColor
          paint.fillRect(0, 0, 1, 1)
          seen.push(1 - (1 - paint.getImageData(0, 0, 1, 1).data[3]! / 255) * (1 - Number(getComputedStyle(pearl).opacity)))
        }
        requestAnimationFrame(look)
      }
      look()
    }, ids[1]!)
    await lose()
    await p.waitForTimeout(1500)
    const seen = await p.evaluate(() => (window as unknown as { seen: number[] }).seen)
    expect(seen.length).toBeGreaterThan(5)
    expect(Math.min(...seen)).toBeGreaterThan(0.9)
  } finally { await p.context().close() }
}, 90_000)
