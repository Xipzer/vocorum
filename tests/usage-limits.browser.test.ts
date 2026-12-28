// Limits on the Usage page, in the built app as the hub owner, from what a machine's bot reported
// to the hub: a ledger with no cards, what cannot be used first, three columns that line up down
// the page with every bar on the same two edges, a sentence on top that says who has room, a
// thread opened from the list of what uses an account, a new report showing by itself, and a
// phone that stacks each limit without anything running off the screen.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
//
//   pnpm vitest run tests/usage-limits.browser.test.ts

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { about, says } from './scale-page-kit.ts'
import { finger } from './touch-kit.ts'
import { Hub } from '../src/hub.ts'
import { usage } from '../src/usage/server.ts'

const webDir = process.env['VOCORUM_TEST_WEB_DIR'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
// A Friday afternoon, in the page's own time zone; a year the hub's own clock has not reached,
// since the hub drops a refusal whose end has passed.
const NOW = Date.parse('2027-12-03T14:42:00Z')

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let accounts: Array<Record<string, unknown>>
// What the machine's bot tells the hub: everything it runs on now.
const report = async (list: unknown[]) => {
  const r = await fetch(`${hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts: list }) })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [usage()] })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
  const threads: ThreadChannel[] = []
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) threads.push(await demo.kimaki.threads.create({ name: `${name} thread` }))
  accounts = [
    { id: 'studio:team', provider: 'Studio', kind: 'plan', name: 'Team', account: 'work@example.com', extra: { enabled: false }, status: 'ok', threads: [], last_limited: null, read_at: NOW - 6 * MIN,
      limits: [{ id: '5h', label: '5-hour', used: 22, window: 5 * HOUR, resets_at: NOW + 3 * HOUR + 5 * MIN }, { id: 'wk', label: 'Weekly', used: 18, window: 7 * DAY, resets_at: NOW + 5 * DAY }] },
    { id: 'studio:key-4f2a', provider: 'Studio', kind: 'key', name: 'Agents key', hint: 'sk-…4f2a', status: 'ok', spend: { today: 4.2, month: 231.64 }, last_limited: { at: NOW - DAY + 7 * HOUR, ms: 4 * MIN }, read_at: NOW - 3 * MIN,
      threads: [{ id: demo.thread.id, working: true }],
      limits: [{ id: 'rpm', label: 'Requests', used: 12, limit: 50, unit: 'requests', window: MIN, resets_at: NOW + 30_000 }, { id: 'tpm', label: 'Tokens', used: 38_000, limit: 400_000, unit: 'tokens', window: MIN, resets_at: NOW + 30_000 }] },
    { id: 'atelier:pro', provider: 'Atelier', kind: 'plan', name: 'Pro', account: 'sam@example.com', status: 'ok', balance: { amount: 1240, unit: 'credits' }, last_limited: null, read_at: NOW - 2 * MIN,
      threads: threads.map((thread) => ({ id: thread.id, working: false })),
      limits: [{ id: '5h', label: '5-hour', used: 84, window: 5 * HOUR, resets_at: NOW + 2 * HOUR }, { id: 'wk', label: 'Weekly', used: 47, window: 7 * DAY, resets_at: NOW + 2 * DAY }] },
    { id: 'studio:max', provider: 'Studio', kind: 'plan', name: 'Max', account: 'sam@example.com', status: 'limited', since: NOW - 22 * MIN, until: NOW + 38 * MIN, limited_by: { limit: '5-hour' }, extra: { enabled: true, used: 12, limit: 50 }, threads: [], last_limited: null, read_at: NOW - MIN,
      limits: [{ id: '5h', label: '5-hour', used: 100, window: 5 * HOUR, resets_at: NOW + 38 * MIN }, { id: 'wk', label: 'Weekly', used: 30, window: 7 * DAY, resets_at: NOW + 4 * DAY }] },
    { id: 'lumen:pro', provider: 'Lumen', kind: 'plan', name: 'Pro', account: 'sam@example.com', status: 'ok', limits: [], threads: [], read_at: NOW - 4 * MIN },
    { id: 'studio:key-9c1d', provider: 'Studio', kind: 'key', name: 'Spare key', hint: 'sk-…9c1d', status: 'credit', since: NOW - 2 * HOUR, limits: [], threads: [], read_at: NOW - 2 * HOUR },
    { id: 'studio:max-2', provider: 'Studio', kind: 'plan', name: 'Max', account: 'other@example.com', status: 'limited', until: NOW + 2 * DAY, limited_by: { limit: 'Weekly Opus', model: 'Opus' }, active: true, threads: [], read_at: NOW - MIN,
      limits: [{ id: '5h', label: '5-hour', used: 10, window: 5 * HOUR, resets_at: NOW + 4 * HOUR }, { id: 'opus', label: 'Weekly Opus', used: 100, window: 7 * DAY, resets_at: NOW + 2 * DAY }, { id: 'sonnet', label: 'Weekly Sonnet', used: 0, window: 7 * DAY, resets_at: null }] },
  ]
  await report(accounts)
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(phone = false, theme?: string) {
  const owner = await pairedDevice(hub, phone ? 'phone' : 'desktop')
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { isMobile: true, hasTouch: true }), locale: 'en-GB', timezoneId: 'UTC', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  if (theme) await context.addInitScript((value) => localStorage.setItem('theme', value), theme)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.clock.setFixedTime(NOW)
  await visit(page, `${origin}/#/x/usage`)
  await page.locator('.pl-account, .pl .settings-item').first().waitFor()
  return page
}
// An account's row group, by the words under its name.
const account = (page: Page, kind: string) => page.locator('.pl-account', { has: page.locator('.pl-kind', { hasText: kind }) }).first()
const signedIn = (page: Page, who: string) => page.locator('.pl-account', { has: page.locator('.pl-name', { hasText: who }) })
const edges = (page: Page, selector: string, side: 'left' | 'right') => page.locator(selector).evaluateAll((els, side) => [...new Set(els.filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect()[side as 'left' | 'right'])))], side)
const names = (page: Page) => page.locator('.pl-kind').allInnerTexts()

test.skipIf(!ready)('a ledger: what cannot be used first, three columns that line up, every bar on two edges, and the words for each limit', async () => {
  const page = await open()
  expect(await page.getByRole('tab', { name: 'Limits' }).getAttribute('aria-selected')).toBe('true')
  expect(await names(page)).toEqual(['Studio Max login', 'Studio API key · sk-…9c1d', 'Studio Max login', 'Atelier Pro login', 'Studio API key · sk-…4f2a', 'Studio Team login', 'Lumen Pro login'])
  expect(await page.locator('.pl-headline').innerText()).toBe('5 of 7 accounts have room. The next limit to free up is 5-hour on sam@example.com, in 38m.')
  // The name is who is signed in, or the key's label; the state is plain text at the end of that line.
  expect(await page.locator('.pl-name').allInnerTexts()).toEqual(['sam@example.com', 'Spare key', 'other@example.com', 'sam@example.com', 'Agents key', 'work@example.com', 'sam@example.com'])
  expect(await page.locator('.pl-state').allInnerTexts()).toEqual(['Limited until 15:20 · 5-hour', 'Out of credit since 12:42', 'Opus limited until Sun 14:42', 'Close', 'Fine', 'Fine', ''])
  // Only the key out of credit needs intervention. A timed limit recovers by itself.
  const drawn = await page.locator('.pl-account').evaluateAll((els) => els.map((e) => { const s = getComputedStyle(e); return [s.backgroundColor, s.boxShadow, s.borderRadius, getComputedStyle(e, '::before').width].join(' ') }))
  expect(drawn.slice(0, 2)).toEqual(['rgba(0, 0, 0, 0) none 0px auto', 'rgba(0, 0, 0, 0) none 0px 2px'])
  expect(new Set(drawn.slice(2))).toEqual(new Set(['rgba(0, 0, 0, 0) none 0px auto']))
  // The columns: who is 276px, every bar starts and ends on the same edges, the numbers and the resets each on one edge.
  for (const [selector, side] of [['.pl-who', 'left'], ['.pl-label', 'left'], ['.pl-track', 'left'], ['.pl-track', 'right'], ['.pl-numbers', 'left'], ['.pl-when', 'right'], ['.pl-state', 'right']] as const) expect(await edges(page, selector, side), `${selector} ${side}`).toHaveLength(1)
  expect(await edges(page, '.pl-when', 'right')).toEqual(await edges(page, '.pl-state', 'right'))
  const [head, limits] = await Promise.all([page.locator('.pl-account').first().boundingBox(), page.locator('.pl-limits').first().boundingBox()])
  expect(Math.round(limits!.x - head!.x)).toBe(14 + 276 + 24)
  // A bar is 6px, and its colour says how full it is: never the accent.
  const bar = (kind: string, label: string) => says(account(page, kind).locator('.pl-limit', { hasText: label }).locator('.pl-track'))
  for (const [kind, used] of [['Studio Team', 22], ['Atelier Pro', 84], ['Studio Max', 100]] as const) expect(await bar(kind, '5-hour'), kind).toSatisfy(about(used))
  expect(Math.round((await page.locator('.pl-track').first().boundingBox())!.height)).toBe(6)
  // Each limit: how much is used and left, when it resets in words, the clock time under it.
  const row = (kind: string, label: string) => account(page, kind).locator('.pl-limit', { hasText: label })
  expect(await row('Studio Max', '5-hour').innerText()).toBe('5-hour\n100% used · 0% left\nback in 38m\n15:20')
  expect(await row('Studio Team', '5-hour').innerText()).toBe('5-hour\n22% used · 78% left\nresets in 3h 5m\n17:47')
  // Used faster than its window passes: when it runs out, where the clock time would be.
  expect(await row('Atelier Pro', '5-hour').innerText()).toBe('5-hour\n84% used · 16% left\nresets in 2h\nruns out about 15:16')
  expect(await signedIn(page, 'Agents key').locator('.pl-limit', { hasText: 'Requests' }).innerText()).toBe('Requests\n12 of 50 · 38 left\neach minute')
  expect(await row('Atelier Pro', '5-hour').getByRole('meter').getAttribute('aria-valuenow')).toBe('84')
  // The bar says its pace on hover: how much is used against how much of the window has passed.
  expect(await row('Atelier Pro', '5-hour').getByRole('meter').getAttribute('title')).toBe('84% used, 60% of the window gone')
  expect(await signedIn(page, 'Agents key').locator('.pl-limit', { hasText: 'Requests' }).getByRole('meter').getAttribute('title')).toBe('12 of 50')
  expect(await account(page, 'Studio Team').locator('.pl-who').innerText()).toBe('Studio Team login\nWorkstation\nSaved')
  // Refused for one model only: the state names it, with no rule on the left; a window not yet used says so.
  const other = signedIn(page, 'other@example.com')
  expect(await other.locator('.pl-state').getAttribute('class')).toBe('pl-state close')
  expect(await other.locator('.pl-who').innerText()).toBe('Studio Max login\nWorkstation\nIn use')
  expect(await other.locator('.pl-limit', { hasText: 'Weekly Sonnet' }).innerText()).toBe('Weekly Sonnet\n0% used · 100% left\nnot used yet')
  // Paid use beyond the plan as a bar of its own, or a word when it is off; a login's credit as a plain line.
  expect(await account(page, 'Studio Max').locator('.pl-limit', { hasText: 'Extra usage' }).innerText()).toBe('Extra usage\n12 of 50 · 38 left\nthis month')
  expect(await account(page, 'Studio Team').locator('.pl-limit', { hasText: 'Extra usage' }).innerText()).toBe('Extra usage\noff')
  expect(await account(page, 'Atelier Pro').locator('.pl-limit', { hasText: 'Credit' }).innerText()).toBe('Credit\n1,240 credits')
  // What a key's agents spent stands with its limits (it was on the Dashboard alone).
  expect(await signedIn(page, 'Agents key').locator('.pl-limit', { hasText: 'Spent' }).innerText()).toBe('Spent\n$231.64 this month, $4.20 today')
  // A key with nothing to report says why, and shows its state alone.
  expect(await signedIn(page, 'Spare key').locator('.pl-limits').innerText()).toBe('A key reports no limits')
  // Nothing reported is said, never drawn as an empty bar.
  expect(await account(page, 'Lumen Pro').locator('.pl-limits').innerText()).toBe('No limits reported')
  expect(await account(page, 'Lumen Pro').locator('.pl-track').count()).toBe(0)
  // What uses it: a count that lists the threads; one opens from its name.
  expect(await account(page, 'Studio Team').locator('.pl-rows .pl-quiet').innerText()).toBe('Saved')
  await account(page, 'Atelier Pro').getByRole('button', { name: '5 threads' }).click()
  expect(await page.locator('.sheet-item .sheet-item-text').allInnerTexts()).toEqual(['One thread', 'Two thread', 'Three thread', 'Four thread', 'Five thread'])
  await page.keyboard.press('Escape')
  // A machine reports again: the page shows it by itself.
  await report(accounts.map((a) => (a['id'] === 'studio:team' ? { ...a, limits: [{ id: '5h', label: '5-hour', used: 91, window: 5 * HOUR, resets_at: NOW + 3 * HOUR + 5 * MIN }] } : a)))
  await expect.poll(() => names(page)).toEqual(['Studio Max login', 'Studio API key · sk-…9c1d', 'Studio Max login', 'Studio Team login', 'Atelier Pro login', 'Studio API key · sk-…4f2a', 'Lumen Pro login'])
  expect(await account(page, 'Studio Team').locator('.pl-state').innerText()).toBe('Close')
  await report(accounts)
  await expect.poll(() => names(page)).toEqual(['Studio Max login', 'Studio API key · sk-…9c1d', 'Studio Max login', 'Atelier Pro login', 'Studio API key · sk-…4f2a', 'Studio Team login', 'Lumen Pro login'])
  await signedIn(page, 'Agents key').getByRole('button', { name: '1 thread' }).click()
  await page.locator('.sheet-item', { hasText: 'Fix footer on short turns' }).click()
  await expect.poll(() => page.url()).toBe(`${origin}/#/c/${demo.thread.id}`)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: a line for each login with its nearest limit, and all its limits on the page behind it', async () => {
  const page = await open(true)
  await expect.poll(() => page.locator('.pl .settings-heading').innerText()).toBe('5 of 7 have room')
  const line = page.locator('.pl .settings-item.opens', { hasText: '84%' })
  expect(await line.locator('.settings-item-note').innerText()).toMatch(/^Pro\n84% · 2h$/)
  // Every bar on the same two edges.
  expect(await edges(page, '.pl .of-limits > .usage-bar', 'left')).toHaveLength(1)
  expect(await edges(page, '.pl .of-limits > .usage-bar', 'right')).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.pl *')].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5))).toBe(true)
  await line.tap()
  const behind = page.locator('.behind')
  await behind.getByText('5-hour').waitFor()
  expect(await behind.locator('.settings-value').allInnerTexts()).toEqual(['84% · 2h', '47% · 2d', '1,240 credits', '5 threads'])
  await behind.locator('.settings-item.opens', { hasText: '5 threads' }).tap()
  expect(await page.locator('.sheet-item .sheet-item-text').allInnerTexts()).toEqual(['One thread', 'Two thread', 'Three thread', 'Four thread', 'Five thread'])
  await page.keyboard.press('Escape')
  await page.locator('.sheet-item').first().waitFor({ state: 'detached' })
  await behind.locator('.settings-phone-head button').tap()
  await behind.waitFor({ state: 'detached' })
  // The other view is a tap away.
  await page.getByRole('tab', { name: 'Activity' }).tap()
  await page.getByRole('switch', { name: 'Count what I use' }).waitFor()
  await page.getByRole('tab', { name: 'Limits' }).tap()
  // A finger that sets off on a login takes the page along and goes back to the list, as anywhere else on a page.
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { y, height } = (await line.boundingBox())!, hand = await finger(page)
  expect(await page.locator('.app > .sidebar[data-covered]').count()).toBe(1)
  await hand.down(y + height / 2, 60)
  for (const x of [80, 130, 190, 250]) await hand.move(y + height / 2, x)
  await page.locator('.chat.usage[data-swiping]').waitFor()
  await hand.move(y + height / 2, 370)
  await hand.up()
  await page.locator('.app > .sidebar:not([data-covered])').waitFor()
  await page.context().close()
}, 60_000)

// Logins that are signed out, as their machines report them: no account, only the name each is saved under, which
// the second machine's credential store had numbered "(2)". One email is one login, saved on both. Of any other
// name each line says its machine, so the "(2)" goes; two copies on one machine keep it, since the
// machine cannot tell those apart. USAGE_SHOTS keeps the stills.
test.skipIf(!ready)('one email on two machines is one login; its machine tells other names apart, and the "(2)" goes', async () => {
  const mac = await hub.store.addBot('Mac')
  await hub.reload()
  const fromMac = (list: unknown[]) => fetch(`${hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${mac.clientId}:${mac.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts: list }) })
  const away = (id: string, hint: string, since: number) => ({ id, provider: 'Studio', kind: 'plan', name: 'Max', hint, status: 'login', since, limits: [], threads: [], read_at: NOW - HOUR })
  try {
    await report([...accounts, away('studio:pat', 'pat@example.com', NOW - 2 * DAY), away('studio:shop', 'Shop', NOW - 2 * DAY)])
    expect((await fromMac([away('studio:pat-2', 'pat@example.com (2)', NOW - DAY), away('studio:shop-2', 'Shop (2)', NOW - DAY), away('studio:film', 'Film', NOW - DAY), away('studio:film-2', 'Film (2)', NOW - DAY), away('studio:other', 'other@example.com', NOW - DAY)])).ok).toBe(true)
    for (const phone of [false, true]) for (const theme of ['vocorum', 'dark']) {
      const page = await open(phone, theme)
      if (phone) {
        // A line for each, where it is saved on the page behind it.
        const lines = page.locator('.pl .settings-item.opens')
        await expect.poll(() => lines.count()).toBe(12)
        expect((await lines.locator('.settings-name').allInnerTexts()).slice(-5).sort()).toEqual(['Film', 'Film (2)', 'Shop', 'Shop', 'pat@example.com'])
        await lines.filter({ hasText: 'pat@example.com' }).tap()
        await expect.poll(() => page.locator('.behind .settings-name').allInnerTexts()).toEqual(expect.arrayContaining(['Workstation', 'Mac']))
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        await page.context().close()
        continue
      }
      const rows = page.locator('.pl-away summary')
      await expect.poll(() => rows.count()).toBe(5)
      const said = await rows.evaluateAll((all) => all.map((r) => [r.querySelector('b')!.textContent, ...[...r.querySelectorAll('.pl-side > li')].map((li) => li.lastChild!.textContent)]))
      expect(said).toEqual(expect.arrayContaining([['pat@example.com', 'Workstation', 'Mac'], ['Shop', 'Workstation'], ['Shop', 'Mac'], ['Film', 'Mac'], ['Film (2)', 'Mac']]))
      // Signed out on the Mac alone, it is still the account it was, and says where.
      const other = signedIn(page, 'other@example.com')
      const computers = (of: typeof other) => of.locator('.pl-rows > li').evaluateAll((all) => all.map((li) => [li.querySelector('.pl-row-name')!.textContent, li.lastChild!.textContent]))
      expect([await other.locator('.pl-state').innerText(), await computers(other)]).toEqual(['Opus limited until Sun 14:42', [['Workstation', 'In use'], ['Mac', 'Signed out']]])
      // Signed in, it says so under what it is, and nothing runs off the screen.
      const group = signedIn(page, 'work@example.com')
      expect((await computers(group)).map(([name]) => name)).toEqual(['Workstation'])
      for (const d of await page.locator('.pl-away details').all()) await d.evaluate((el) => { (el as HTMLDetailsElement).open = true })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.pl *')].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5))).toBe(true)
      const shots = process.env['USAGE_SHOTS']
      if (shots) {
        await page.locator('.pl-away').scrollIntoViewIfNeeded()
        await page.screenshot({ path: path.join(shots, `logins-${phone ? 'phone' : 'desktop'}-${theme}.png`), fullPage: true })
      }
      await page.context().close()
    }
  } finally {
    await fromMac([])
    await report(accounts)
  }
}, 120_000)

test.skipIf(!ready)('limits that could not be read say so once, in plain words, and Retry reads them', async () => {
  const page = await open(true)
  try {
    await page.route('**/client/usage/plans', (r) => r.fulfill({ status: 500, json: { error: 'SQLITE_BUSY: database is locked' } }))
    await page.reload()
    const error = page.locator('.usage .not-loaded')
    await error.waitFor()
    expect(await error.locator('b').innerText()).toBe('Couldn’t load the limits.')
    if (process.env['ERROR_SHOTS']) await page.screenshot({ path: path.join(process.env['ERROR_SHOTS'], 'usage-limits.png') })
    await page.unroute('**/client/usage/plans')
    await error.getByRole('button', { name: 'Retry' }).click()
    await page.locator('.pl .settings-item').first().waitFor()
    expect(await error.count()).toBe(0)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)("what nothing runs on has no pace, and an account's computers stand in the order of the app's own list", async () => {
  const page = await open()
  try {
    const week = [{ id: 'wk', label: 'Weekly', used: 66, window: 7 * DAY, resets_at: NOW + 5 * DAY }]
    const plan = (who: string, more: object) => ({ id: `studio:${who}`, provider: 'Studio', kind: 'plan', name: 'Max', account: `${who}@example.com`, status: 'ok', limits: week, threads: [], last_limited: null, read_at: NOW, machines: ['attic', 'workshop', 'yard'], ...more })
    await page.route('**/client/overview', async (r) => { const answer = await r.fetch(), body = await answer.json(); await r.fulfill({ response: answer, json: { ...body, machines: ['yard', 'workshop', 'attic'].map((name) => ({ ...body.machines[0], name })) } }) })
    await page.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [plan('spare', { active: false, active_on: [] }), plan('busy', { active: true, active_on: ['attic', 'yard'], threads: [{ id: demo.thread.id, name: 'Shelf', working: true }] })] } }))
    await page.reload()
    await signedIn(page, 'spare@example.com').waitFor()
    expect(await signedIn(page, 'spare@example.com').locator('.pl-when').innerText()).toMatch(/^resets in 5d\n\w{3} 14:42$/)
    expect(await signedIn(page, 'busy@example.com').locator('.pl-when').innerText()).toMatch(/^resets in 5d\nruns out about /)
    const computers = (who: string) => signedIn(page, who).locator('.pl-row-name').allInnerTexts()
    await expect.poll(() => computers('spare@example.com')).toEqual(['Yard', 'Workshop', 'Attic'])
    // Where it is in use comes first.
    expect(await computers('busy@example.com')).toEqual(['Yard', 'Attic', 'Workshop'])
  } finally { await page.context().close() }
}, 60_000)
