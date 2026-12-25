// A Briefing puts the decision first (docs/briefing.md): while there is something to answer, the
// first screen shows the heading, the callouts and the section that asks, with the first item's
// question, explanation and choices clear of the answers bar; the stat tiles follow the sections
// that ask. The bar at rest is two short rows on a phone and never lies over what was just tapped
// or focused. A Briefing with nothing to answer, or one already sent and opened again, reads as a
// report: tiles first.
// FOLD_SHOTS takes the stills instead (both themes; a phone at the top, answering and at the tiles; a desktop at the top).

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, MODES, ready, safeArea, startFold, still, stills, webDir, type AppMode, type Fold, type Size } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const kit = fs.existsSync(path.join(webDir, 'workspace-kit/manifest.json'))
let f: Fold
let work: ThreadChannel

// Four tiles (one with a note that says what the rest is), one warning, a section of four items
// that ask, two sections that report. `report: false` ends the page with the section that asks.
function spec(id: string, title: string, { asks = true, report = true, note = '520 wait, 410 are not ordered yet' } = {}) {
  return {
    id,
    title,
    subtitle: '9 November 2031, 15:00 UTC. Answer, change or skip each item, then send once.',
    stats: [{ value: '52', label: 'stalls booked since the last meeting' }, { value: '310', label: 'of 1,240 leaflets are printed', note }, { value: '13 / 13', label: 'of your letters handed over' }, { value: '24', label: 'boats on the new timetable' }],
    callouts: [{ tone: 'warn', title: 'Not fixed yet', text: 'Of your 28 open questions, <b>9</b> have an answer. The rest are below with where they stand.' }],
    sections: [
      ...(asks ? [{
        title: 'Needs you', hint: 'clear these and nothing waits on you',
        items: [
          { id: 'accent', title: '1. Flag colour: OK to print?', badge: 'proofs first', text: ['One row of round flags with a ring on the chosen one, then a blank one for your own.'], choices: [{ label: 'Looks right, print it', primary: true }, { label: 'I want changes' }] },
          { id: 'credit', title: '2. Pier lamp repair: tonight or early next week?', badge: 'your pick', text: ['The spare for the lamp that went dark is in the yard. It can go up tonight or wait a day.'], choices: [{ label: "Hang it up tonight together with the rest of this week's repairs", primary: true }, { label: 'Keep tonight as it was picked and add it tomorrow' }, { label: 'Hold it until I have tried it on my own threads' }] },
          { id: 'panels', title: '3. Merge the notice boards nobody reads?', badge: 'idea 26', text: ['The two at the pier are read every day. The boat club and the old mill were not read this month.'], choices: [{ label: 'Merge them', primary: true }, { label: 'Leave them' }, { label: 'Ask me again later' }] },
          { id: 'model', title: '4. New boats on the new timetable?', badge: 'your pick', text: ['Every boat you booked this week is on it already. The rule for new ones is still the old one.'], choices: [{ label: 'Switch the ferries too', primary: true }, { label: 'Leave it' }] },
        ],
      }] : []),
      ...(report || !asks ? [
        { title: 'Fixed and live', items: [{ id: 'send-colour', title: 'Bakery sign back in its old colour', badge: 'up on the wall', tone: 'ok', text: ['The sign is harbour blue again. The door, the shutters and the bench stay green.'] }] },
        { title: 'Built, waiting to land', items: [{ id: 'settings-nav', title: 'Harbour map with its paths drawn in', badge: 'drawn, printing', tone: 'warn', text: ["The paths of the open page stand under its name, with a line that moves as you scroll."] }] },
      ] : []),
    ],
    ...(report && { timeline: [{ when: '21:00 UTC', what: "All lamps go on with this week's repairs" }] }),
  }
}

async function publish(item: string, body: { title: string }) {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${item}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'briefing', 'x-ws-show': '1' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  return body.title
}

beforeAll(async () => {
  if (!ready || !kit) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Decide first' })
  await work.send('Gathering where things stand.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PHONES: Array<[string, Size]> = [['390x844', 'phone'], ['440x956', { width: 440, height: 956 }]]
// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!(behaviour && kit))(`${title} (as ${mode})`, () => body(app, mode), timeout) }
// Each mode publishes a Briefing of its own: one sent in a browser is not the one then opened in the app.
const own = (id: string, mode: string) => `${id}-${mode.replace(/\W+/g, '-')}`
const pop = (p: Page) => p.locator('.workspace-pop')
const inPage = (p: Page) => p.frameLocator('.wsp-frame')
const card = (p: Page, id: string) => inPage(p).locator(`.vk-brief-item[data-item="${id}"]`)
const bar = (p: Page) => inPage(p).locator('.vk-brief-bar')
const order = (p: Page) => inPage(p).locator('.vk-brief > *').evaluateAll((nodes) => nodes.map((n) => n.className.split(' ').at(-1)))
const scrolled = (p: Page) => inPage(p).locator('html').evaluate(() => Math.round(window.scrollY))

// Opens the Briefing titled `title` from its card in the chat, as large as the window allows.
async function open(p: Page, title: string, touch = false, wait = 'accent') {
  // A page with no origin asks for the kit across origins; let the preflight through (workspace-page.browser.test.ts).
  await p.route('**/kit/**', (r) => r.continue())
  await f.go(p, `#/c/${work.id}`)
  const button = p.locator('.message .ws-card', { hasText: title }).last().getByRole('button', { name: 'Open', exact: true })
  await (touch ? button.tap() : button.click())
  await card(p, wait).waitFor()
  await pop(p).getByRole('button', { name: touch ? 'Full screen' : 'Cover the chat' }).click()
  await inPage(p).locator('html').evaluate(() => document.fonts.ready.then(() => true))
  await p.waitForTimeout(500)
}

type Box = { x: number; y: number; width: number; height: number }
async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox()
  if (!b) throw new Error('not drawn')
  return b
}
const foot = (b: Box) => b.y + b.height

// Every part is drawn whole inside the page's frame and the window, and above the answers bar.
// The measured rules are soft assertions, so one run names every rule that does not hold.
async function clear(p: Page, parts: Locator[], what: string) {
  const frame = await box(p.locator('.wsp-frame'))
  const top = (await box(bar(p))).y
  expect(parts.length, what).toBeGreaterThan(0)
  for (const [i, part] of parts.entries()) {
    const b = await box(part)
    expect.soft(b.y, `${what} ${i}: top`).toBeGreaterThanOrEqual(frame.y)
    expect.soft(foot(b), `${what} ${i}: above the answers bar`).toBeLessThanOrEqual(Math.min(top, foot(frame), p.viewportSize()!.height) + 0.5)
  }
}
const asking = (p: Page, id: string) => card(p, id).locator('.vk-brief-choice').all()
const firstItem = async (p: Page) => [card(p, 'accent').locator('.vk-card-title'), card(p, 'accent').locator('.vk-brief-body p').first(), ...(await asking(p, 'accent')), card(p, 'accent').locator('.vk-brief-skip')]
// Check real hits in the frame. A missed press just below Review must not land on Send.
async function touchReach(button: Locator) {
  const hits = await button.evaluate(el => {
    const r = el.getBoundingClientRect()
    return [-21, 0, 21].map(dy => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy)))
  })
  expect.soft(hits, await button.innerText()).toEqual([true, true, true])
}
// Moves the page so `part` ends `gap` px above the answers bar: the worst place to answer from.
async function above(p: Page, part: Locator, gap = 2) {
  const by = foot(await box(part)) - (await box(bar(p))).y + gap
  await inPage(p).locator('html').evaluate((_, y) => window.scrollBy(0, y), by)
}

for (const [name, size] of PHONES) {
  inBoth(`a phone, ${name}: the first screen is the first decision, whole and above the answers bar; the tiles follow the section that asks`, async (app, mode) => {
    const title = await publish(own(`first-${name}`, mode), spec(own(`first-${name}`, mode), `Decide first ${name} (${mode})`))
    const p = await f.page(size, {}, { touch: true, ...app })
    await open(p, title, true)
    // Right after opening, nothing scrolled: the heading, the warning, then the question, its explanation and every choice.
    expect(await scrolled(p)).toBe(0)
    expect.soft(await order(p), 'the order').toEqual(['vk-brief-hero', 'vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-bar', 'vk-brief-stats', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-card'])
    await clear(p, [inPage(p).locator('.vk-brief-hero h1'), inPage(p).locator('.vk-callout-warn'), inPage(p).locator('.vk-brief-sec').first()], 'the heading')
    await clear(p, await firstItem(p), 'the first item')
    expect.soft((await box(inPage(p).locator('.vk-brief-stats'))).y, 'the tiles are under the section that asks').toBeGreaterThanOrEqual(foot(await box(inPage(p).locator('.vk-brief-grid').first())))

    // At rest the bar is two short rows: its title, the count and Review, then Send. No hint yet.
    expect.soft((await box(bar(p))).height, 'the bar at rest').toBeLessThanOrEqual(96)
    expect(await bar(p).locator('.vk-brief-count').innerText()).toBe('0 of 4 answered')
    expect(await bar(p).getByRole('button', { name: 'Review' }).isVisible()).toBe(true)
    expect(await bar(p).getByRole('button', { name: 'Send all answers' }).isVisible()).toBe(true)
    expect.soft(await bar(p).locator('.vk-brief-hint').isVisible(), 'the hint at rest').toBe(false)
    // Review and Send are in a finger's reach, though they are drawn short.
    for (const choice of await asking(p, 'accent')) await touchReach(choice)
    await touchReach(bar(p).getByRole('button', { name: 'Review' }))
    expect((await box(bar(p).getByRole('button', { name: 'Send all answers' }))).height).toBe(40)

    // Answered from right above the bar: the hint comes, and the line that replaced the choice is not under it.
    const last = card(p, 'credit').locator('.vk-brief-choice').last()
    await above(p, last)
    await last.tap()
    await expect.poll(() => card(p, 'credit').getAttribute('data-chosen')).toBe('true')
    await touchReach(bar(p).getByRole('button', { name: 'Review' }))
    await touchReach(bar(p).getByRole('button', { name: 'Send all answers' }))
    expect(await bar(p).locator('.vk-brief-hint').innerText()).toBe('3 left open: they go as open. Skipped items go as skipped.')
    expect(await bar(p).locator('.vk-brief-hint').isVisible()).toBe(true)
    await clear(p, [card(p, 'credit').locator('.vk-brief-chosen'), card(p, 'credit').getByRole('button', { name: 'Change' })], 'the chosen line')
    // Change, again from right above the bar: every choice it opens is above the bar.
    await above(p, card(p, 'credit').getByRole('button', { name: 'Change' }))
    await card(p, 'credit').getByRole('button', { name: 'Change' }).tap()
    await expect.poll(() => card(p, 'credit').getAttribute('data-chosen')).toBe('false')
    await clear(p, await asking(p, 'credit'), 'the reopened choices')
    // Skip, from right above the bar: the button he tapped stays in reach as Unskip.
    await above(p, card(p, 'panels').locator('.vk-brief-skip'))
    await card(p, 'panels').locator('.vk-brief-skip').tap()
    await expect.poll(() => card(p, 'panels').getAttribute('data-state')).toBe('skipped')
    await clear(p, [card(p, 'panels').locator('.vk-brief-skip')], 'Unskip')

    // A control reached by the keyboard, or scrolled to, stops above the bar.
    await inPage(p).locator('html').evaluate(() => window.scrollTo(0, 0))
    await card(p, 'model').locator('.vk-brief-choice').last().evaluate((el: HTMLElement) => el.focus())
    await clear(p, [card(p, 'model').locator('.vk-brief-choice').last()], 'the focused choice')
    await inPage(p).locator('html').evaluate(() => window.scrollTo(0, 0))
    await card(p, 'model').evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
    await clear(p, await asking(p, 'model'), 'the item scrolled to')

    // The bar's own buttons are where they are: reaching Send by the keyboard moves nothing.
    await inPage(p).locator('html').evaluate(() => window.scrollTo(0, 0))
    await bar(p).locator('.vk-brief-send').evaluate((el: HTMLButtonElement) => el.focus())
    expect(await bar(p).locator('.vk-brief-send').evaluate((el) => document.activeElement === el)).toBe(true)
    expect.soft(await scrolled(p), 'focusing Send').toBe(0)

    // At the very end of the page the bar lies over nothing.
    await inPage(p).locator('html').evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const end = await box(inPage(p).locator('.vk-brief > :last-child'))
    const at = await box(bar(p))
    expect.soft(foot(at) <= end.y || at.y >= foot(end), 'the bar is clear of the last part of the page').toBe(true)
    await p.context().close()
  }, 90_000)
}

inBoth('a phone: when the section that asks ends the page, its last choice is above the bar at the very end, and a long note wraps inside its tile', async (app, mode) => {
  const title = await publish(own('first-end', mode), spec(own('first-end', mode), `Decide first, nothing after (${mode})`, { report: false, note: 'the other 410 are not ordered yet: threads/sidebar/composer/settings/workspace/voice/search/inbox/pins/members' }))
  const p = await f.page('phone', {}, app)
  await open(p, title, true)
  await clear(p, await firstItem(p), 'the first item')
  await inPage(p).locator('html').evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const tiles = inPage(p).locator('.vk-brief-stats')
  // The tiles close the page here; the bar has gone back to its place above them.
  expect.soft((await box(tiles)).y, 'the tiles close the page').toBeGreaterThanOrEqual(foot(await box(bar(p))))
  expect.soft(foot(await box(card(p, 'model').locator('.vk-brief-choice').last())), 'the last choice at the very end').toBeLessThanOrEqual((await box(bar(p))).y)
  const tile = tiles.locator('.vk-stat', { has: inPage(p).locator('.vk-stat-note') })
  const note = await box(tile.locator('.vk-stat-note'))
  const around = await box(tile)
  expect.soft(note.x).toBeGreaterThanOrEqual(around.x)
  expect.soft(note.x + note.width, 'the note ends inside its tile').toBeLessThanOrEqual(around.x + around.width)
  expect.soft(await tile.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the tile does not overflow').toBe(true)
  expect(note.height).toBeGreaterThan(18)
  await p.context().close()
}, 90_000)

// An iPad's screen has a status bar and a home bar. At Full screen the Workspace is the whole window there: its head
// starts under the status bar and its page ends above the home bar, as the phone's sheet does at its full height.
// (It took the whole window with no room for either: the title and the tools lay under the clock and the battery.)
const IPAD = { width: 1376, height: 1032 }
const BARS = { top: 24, bottom: 20 }
inBoth('an iPad: at Full screen the head stands under the status bar and the page ends above the home bar, the first decision clear of the answers bar', async (app, mode) => {
  if (engine !== 'chromium') return
  const title = await publish(own('first-ipad', mode), spec(own('first-ipad', mode), `Decide first on an iPad (${mode})`))
  const p = await f.page(IPAD, {}, { touch: true, ...app })
  await safeArea(p, BARS)
  await open(p, title, true)
  const head = await box(pop(p).locator('.panel-head')), frame = await box(p.locator('.wsp-frame'))
  expect.soft(head.y, 'the head starts under the status bar').toBeGreaterThanOrEqual(BARS.top)
  expect.soft(foot(frame), 'the page ends above the home bar').toBeLessThanOrEqual(IPAD.height - BARS.bottom)
  // The window is still the Workspace's from edge to edge: only what it holds keeps clear of the bars.
  expect(await box(pop(p))).toEqual({ x: 0, y: 0, width: IPAD.width, height: IPAD.height })
  await clear(p, await firstItem(p), 'the first item')
  for (const choice of await asking(p, 'accent')) await touchReach(choice)
  await p.context().close()
})

test.skipIf(!behaviour || !kit)('a desktop: the section that asks is above the tiles, its first item clear of the bar, and the hint stays beside Send', async () => {
  const title = await publish('first-desktop', spec('first-desktop', 'Decide first on a desktop'))
  const p = await f.page('desktop')
  await open(p, title)
  expect(await scrolled(p)).toBe(0)
  expect.soft((await order(p)).slice(0, 6), 'the order').toEqual(['vk-brief-hero', 'vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-bar', 'vk-brief-stats'])
  await clear(p, await firstItem(p), 'the first item')
  expect.soft((await box(inPage(p).locator('.vk-brief-stats'))).y, 'the tiles are under the section that asks').toBeGreaterThanOrEqual(foot(await box(inPage(p).locator('.vk-brief-grid').first())))
  expect(await bar(p).locator('.vk-brief-hint').innerText()).toBe('4 left open: they go as open. Skipped items go as skipped.')
  expect(await bar(p).locator('.vk-brief-hint').isVisible()).toBe(true)
  await p.context().close()
}, 90_000)

for (const [width, height] of [[393, 852], [744, 1133]] as const) inBoth(`a question has the width of its card, badge and Skip under it on a phone where it is long, and two notices stand as far apart as the rest (${width} wide)`, async (app, mode) => {
  const id = own(`first-width-${width}`, mode), words = spec(id, `The width of a question (${width}, ${mode})`)
  words.callouts.push({ tone: 'info', title: 'Not tried yet', text: 'The lamp at the old mill.' })
  Object.assign(words.sections[0]!.items[2]!, { title: '3. One lamp less?', badge: undefined })
  await publish(id, words)
  const p = await f.page({ width, height }, {}, { ...app, touch: true })
  await open(p, words.title, true)
  const item = card(p, 'credit'), title = await box(item.locator('.vk-card-title')), badge = await box(item.locator('.vk-badge').first()), skip = await box(item.getByRole('button', { name: 'Skip' })), head = await box(item.locator('.vk-card-head'))
  const middle = (b: Box) => b.y + b.height / 2
  expect(Math.abs(middle(badge) - middle(skip)), 'badge and Skip in one row').toBeLessThanOrEqual(2)
  if (width < 600) {
    expect(title.width).toBeGreaterThan(head.width * 0.9)
    expect(badge.y).toBeGreaterThanOrEqual(foot(title))
  } else expect(Math.abs(middle(title) - middle(badge)), 'one row where there is room').toBeLessThanOrEqual(2)
  const short = card(p, 'panels'), named = await box(short.locator('.vk-card-title')), out = await box(short.getByRole('button', { name: 'Skip' }))
  expect(Math.abs(middle(named) - middle(out)), 'a short question shares its row with Skip').toBeLessThanOrEqual(2)
  const row = await box(short.locator('.vk-card-head'))
  expect(row.x + row.width - out.x - out.width, 'Skip at its end').toBeCloseTo(0, 0)
  const [one, two] = await inPage(p).locator('.vk-callout').all(), next = await box(inPage(p).locator('.vk-brief-sec').first())
  const upper = await box(one!), lower = await box(two!)
  expect(lower.y - foot(upper)).toBeCloseTo(14, 0)
  expect(next.y - foot(lower), 'a section begins further down').toBeGreaterThan(14)
  expect(await inPage(p).locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await p.context().close()
}, 90_000)

inBoth('a Briefing with nothing to answer reads as a report: tiles first, and no answers bar', async (app, mode) => {
  const report = await publish(own('first-report', mode), spec(own('first-report', mode), `Only a report (${mode})`, { asks: false }))
  const p = await f.page('phone', {}, app)
  await open(p, report, true, 'send-colour')
  expect(await order(p)).toEqual(['vk-brief-hero', 'vk-brief-stats', 'vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-card'])
  expect(await bar(p).count()).toBe(0)
  await p.context().close()
}, 90_000)

inBoth('Send itself moves nothing under him; opened again, a sent Briefing reads as a report: tiles first', async (app, mode) => {
  const title = await publish(own('first-sent', mode), spec(own('first-sent', mode), `Decide, then sent (${mode})`))
  const p = await f.page('phone', {}, app)
  await open(p, title, true)
  await card(p, 'accent').getByRole('button', { name: 'Looks right, print it' }).tap()
  await card(p, 'credit').scrollIntoViewIfNeeded()
  const before = (await box(card(p, 'credit'))).y
  await bar(p).getByRole('button', { name: 'Send all answers' }).tap()
  await expect.poll(() => bar(p).locator('.vk-brief-status').innerText()).toBe('Sent. Your answers went to the agent.')
  expect.soft((await order(p)).slice(0, 6), 'the order just after Send').toEqual(['vk-brief-hero', 'vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-bar', 'vk-brief-stats'])
  expect.soft(Math.abs((await box(card(p, 'credit'))).y - before), 'the item he was looking at stays').toBeLessThanOrEqual(1)
  await p.context().close()
  const again = await f.page('phone', {}, app)
  await open(again, title, true)
  await expect.poll(() => bar(again).locator('.vk-brief-hint').innerText()).toMatch(/^Sent at \d\d:\d\d\./)
  expect((await order(again)).slice(0, 6)).toEqual(['vk-brief-hero', 'vk-brief-stats', 'vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-bar'])
  await again.context().close()
}, 90_000)

// Stills, both themes: a phone at the top, with one item answered and at the tiles; a desktop at the top.
for (const theme of ['vocorum', 'og'] as const) {
  for (const size of ['phone', 'desktop'] as const) {
    test.skipIf(!stills || !kit)(`stills: the decision first, ${theme}, ${size}`, async () => {
      const id = `shot-${theme}-${size}`
      const title = await publish(id, spec(id, 'Harbour: where things stand'))
      const p = await f.page(size, theme === 'og' ? { theme: 'og' } : {})
      const name = (s: string) => `briefing-first-${theme === 'og' ? 'dark' : 'vocorum'}-${size}-${s}`
      await open(p, title, size === 'phone')
      await p.waitForTimeout(600)
      await still(p, name('1-top'))
      if (size === 'phone') {
        await card(p, 'accent').getByRole('button', { name: 'Looks right, print it' }).tap()
        await expect.poll(() => card(p, 'accent').getAttribute('data-chosen')).toBe('true')
        await still(p, name('2-answering'))
        // The tiles, where they are now: under the answers bar at its own place, above the report.
        await inPage(p).locator('.vk-brief-stats').evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await still(p, name('3-tiles'))
      }
      await p.context().close()
    }, 90_000)
  }
}
