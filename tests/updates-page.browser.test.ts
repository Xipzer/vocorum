// Settings > Updates in the built UI, against a real hub whose update answers are played in
// front of it: each state of "Your hub", "This app" only in the desktop app, and a change log
// whose rows line up whatever their length, at the settings dialog's size and on a phone.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { startTestHub, visit } from './helpers.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let browser: Browser
let origin: string

// Open access on this computer: every page is the hub's owner.
beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const NOW = Date.parse('2026-11-30T16:20:00Z')
const release = (n: number, date: string, title: string, notes: string[] = []) => ({ commit: String(n).repeat(40).slice(0, 40), date, title, notes })
const CURRENT = release(9, '2026-11-29T10:00:00Z', 'Sessions: queued messages wait their turn')
// One word, one line, three lines, a very long unbroken word, and curated notes.
const MIXED = [
  release(1, '2026-11-30T12:00:00Z', 'Voice'),
  release(2, '2026-11-30T11:00:00Z', 'Messages: a message with link previews turned off shows none'),
  release(3, '2026-11-30T10:00:00Z', `Sessions: ${'a message sent to fork, or queued and not yet delivered, does not make its thread busy, '.repeat(3)}`),
  release(4, '2026-11-29T18:00:00Z', `Links: https://example.invalid/${'very'.repeat(40)}`),
  release(5, '2026-11-28T10:00:00Z', 'Tray', ['Right click opens the menu.', 'The icon follows the system theme.']),
]
const checked = (available: unknown[] = MIXED, extra = {}) => ({ supported: true, current: CURRENT, checked_at: NOW - 4 * 60_000, available, blocked: null, ...extra })
const run = (status: 'running' | 'done' | 'failed', step: string, error: string | null = null) => ({ from: 'a'.repeat(40), to: 'b'.repeat(40), started_at: NOW - 90_000, finished_at: status === 'running' ? null : NOW - 60_000, status, step, error })
const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }

// The Updates page with the hub saying `update`; `app` plays the desktop app's side.
// `update` is what GET answers (a function: asked on each request); `install` what POST answers.
async function open(update: object | (() => object), { app, phone, install, devices }: { devices?: object[]; app?: { version: string; ready: string | null; build?: string; platform?: string }; phone?: boolean; install?: { status: number; json: object } } = {}) {
  const context = await browser.newContext({ locale: 'en-GB', timezoneId: 'Europe/London', serviceWorkers: 'block', ...(phone ? PHONE : { viewport: { width: 1480, height: 992 } }) })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.clock.setFixedTime(NOW)
  if (app) {
    await page.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async (cmd, args) => {
      window.calls.push(cmd)
      if (cmd === 'check_app_update') return ${JSON.stringify(app.ready ? { version: app.ready, notes: '- Links open in your browser again.' } : null)}
      return cmd === 'auto_update' ? false : null
    } }`)
    await page.route('**/app/info', (r) => r.fulfill({ json: { version: app.version, build: app.build, platform: app.platform ?? 'linux', paired: true, signedOut: false, origin, device: 'Laptop', pendingLink: null, update: app.ready } }))
  }
  if (devices) await page.route('**/client/devices', (r) => r.fulfill({ json: { devices } }))
  await page.route('**/client/hub/update', (r) =>
    r.request().method() === 'POST' && install ? r.fulfill(install) : r.fulfill({ json: { mode: 'notify', checked: null, run: null, ...(typeof update === 'function' ? update() : update) } }))
  // Every events socket the page opens, so a test can drop one.
  await page.addInitScript(`window.sockets = []; window.WebSocket = class extends WebSocket { constructor(...a) { super(...a); window.sockets.push(this) } }`)
  await visit(page, `${origin}/`)
  await page.locator('.user-panel-me').click()
  // A phone opens his profile sheet, with Settings in its bar; elsewhere the menu.
  await page.locator('.profile-dock button').or(page.getByRole('button', { name: 'User settings' })).first().click()
  await page.getByRole('button', { name: 'Updates', exact: true }).first().click()
  await page.getByRole('heading', { name: 'Your hub' }).waitFor()
  return page
}

const group = (page: Page, name: string) => page.locator('.settings-group', { has: page.getByRole('heading', { name, exact: true }) })
const row = (page: Page, name: string) => group(page, name).locator('.settings-item').first()
const status = (page: Page, name = 'Your hub') => row(page, name).locator('.settings-item-text')
const buttons = (page: Page, name = 'Your hub') => row(page, name).getByRole('button').allInnerTexts()

test.skipIf(!ready)('Your hub: up to date, an update with its changes, updating with its step, failed, and updated by hand', async () => {
  let page = await open({ checked: checked([]) })
  await expect.poll(() => status(page).innerText()).toBe('Up to date\nVersion 9999999, from 29 Nov 2026. Checked 4 min ago.')
  expect(await buttons(page)).toEqual(['Check now'])
  // In a browser the app's section is not there.
  expect(await group(page, 'This app').count()).toBe(0)
  await page.context().close()

  page = await open({ checked: checked() })
  await expect.poll(() => status(page).innerText()).toBe('Update available\nVersion 9999999, from 29 Nov 2026. 5 changes since.')
  expect(await buttons(page)).toEqual(['Update now'])
  expect(await page.locator('.changelog-date').allInnerTexts()).toEqual(['30 NOVEMBER 2026', '29 NOVEMBER 2026', '28 NOVEMBER 2026'])
  expect(await page.locator('.changelog-lines > li').count()).toBe(6)
  await page.context().close()

  page = await open({ checked: checked(), run: run('running', 'build') })
  await expect.poll(() => status(page).innerText()).toBe('Updating…\nInstalling and building. This app reconnects by itself when the hub is back.')
  // While it runs nothing is offered, and the bar says how far the steps have got.
  expect(await buttons(page)).toEqual([])
  expect(await page.getByRole('progressbar', { name: 'Installing and building' }).getAttribute('aria-valuenow')).toBe('3')
  await page.context().close()

  page = await open({ checked: checked(), run: run('failed', 'restart', 'pnpm build failed') })
  await expect.poll(() => buttons(page)).toEqual(['Try again'])
  expect(await group(page, 'Your hub').getByRole('alert').innerText()).toBe("The last update didn't install, so the hub went back to the version it had. pnpm build failed")
  await page.context().close()

  page = await open({ checked: checked([]), run: run('done', 'restart') })
  await expect.poll(() => status(page).innerText()).toBe('Up to date\nVersion 9999999, from 29 Nov 2026. Updated 1 min ago.')
  await page.context().close()

  page = await open({ checked: { supported: false, reason: 'This checkout has commits of its own, so it is updated by hand with git.' } })
  await expect.poll(() => status(page).innerText()).toBe('Updated by hand\nThis checkout has commits of its own, so it is updated by hand with git.')
  expect(await buttons(page)).toEqual([])
  await page.context().close()
}, 120_000)

test.skipIf(!ready)('This app, in the desktop app: its version, the update that waits with its notes, one button', async () => {
  let page = await open({ checked: checked([]) }, { app: { version: '0.2.20', ready: '0.2.24' } })
  await expect.poll(() => status(page, 'This app').innerText()).toBe('Update available\nVersion 0.2.20. 0.2.24 is ready to install.')
  expect(await buttons(page, 'This app')).toEqual(['Restart to update'])
  await expect.poll(() => group(page, 'This app').locator('.changelog').innerText()).toBe('VERSION 0.2.24\nLinks open in your browser again.')
  await page.context().close()

  page = await open({ checked: checked([]) }, { app: { version: '0.2.24', ready: null } })
  await expect.poll(() => status(page, 'This app').innerText()).toBe('No update waiting\nVersion 0.2.24. The app checks your hub every hour.')
  await row(page, 'This app').getByRole('button', { name: 'Check now' }).click()
  await expect.poll(() => status(page, 'This app').innerText()).toBe('Up to date\nVersion 0.2.24.')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('an offer the hub no longer has goes: on a refused Update now, and when the page reconnects', async () => {
  // Update now on a version the hub already runs: the refusal carries the hub's answer, and the page shows it.
  const upToDate = { mode: 'notify', checked: checked([]), run: null }
  let page = await open({ checked: checked() }, { install: { status: 409, json: { error: 'There is no update to install: this hub already runs the newest version', summary: upToDate } } })
  await row(page, 'Your hub').getByRole('button', { name: 'Update now' }).click()
  await expect.poll(() => status(page).innerText()).toBe('Up to date\nVersion 9999999, from 29 Nov 2026. Checked 4 min ago.')
  expect(await buttons(page)).toEqual(['Check now'])
  expect(await page.locator('.changelog').count()).toBe(0)
  expect(await group(page, 'Your hub').getByRole('alert').count()).toBe(0)
  await page.context().close()

  // The hub restarted on the new version and could tell nobody: the reconnect asks again.
  let answer: object = { checked: checked() }
  page = await open(() => answer)
  await expect.poll(() => buttons(page)).toEqual(['Update now'])
  answer = { checked: checked([]) }
  await page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.at(-1)!.close())
  await expect.poll(() => buttons(page)).toEqual(['Check now'])
  expect(await page.locator('.changelog').count()).toBe(0)
  await page.context().close()
}, 60_000)

// Every row starts at one left edge, every control beside its text ends at one right edge (on a
// phone a row's buttons take a row of their own under its text, at its start), unclipped and on
// one line, and the gaps between rows (and between days) are all the same.
async function layout(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element) => el.getBoundingClientRect()
    const lefts = (sel: string) => [...document.querySelectorAll(sel)].map((el) => Math.round(box(el).left))
    const days = [...document.querySelectorAll('.changelog-day')]
    const logs = [...document.querySelectorAll('.changelog')]
    const gaps = (items: Element[]) => items.slice(1).map((el, i) => box(el).top - box(items[i]!).bottom)
    const controls = [...document.querySelectorAll('.settings-item-control')]
    const beside = controls.filter((el) => box(el).top < box(el.previousElementSibling!).bottom)
    const under = controls.filter((el) => !beside.includes(el))
    // Not clipped, and its text (if any) on one line. A switch's 44pt touch area reaches past
    // it unseen under a finger, so a switch counts as unclipped when its own box fits its row.
    const oneLine = (el: Element) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))
      const fits = el.getAttribute('role') === 'switch' ? Math.round(box(el).right) <= Math.round(box(el.closest('.settings-item')!).right) : el.scrollWidth <= el.clientWidth
      return fits && tops.size <= 1
    }
    return {
      items: lefts('.settings-group .settings-item'),
      dates: lefts('.changelog-date'),
      lines: lefts('.changelog-lines > li'),
      controls: controls.length,
      rights: beside.map((el) => Math.round(box(el).right)),
      buttons: controls.filter((el) => el.querySelector('.button')).length,
      under: under.map((el) => ({ button: Boolean(el.querySelector('.button')), left: Math.round(box(el).left - box(el.closest('.settings-item')!).left) })),
      unclipped: [...controls.flatMap((el) => [...el.children]), ...document.querySelectorAll('.changelog-date')].map(oneLine),
      lineGaps: days.flatMap((d) => gaps([...d.querySelectorAll('.changelog-lines > li')])),
      dayGaps: logs.flatMap((log) => gaps([...log.querySelectorAll('.changelog-day')])),
      headGaps: days.map((d) => box(d.querySelector('.changelog-lines')!).top - box(d.querySelector('.changelog-date')!).bottom),
    }
  })
}
const same = (values: number[]) => values.every((v) => Math.abs(v - values[0]!) <= 1)

for (const [name, phone] of [['the dialog', false], ['a phone', true]] as const)
  test.skipIf(!ready)(`short and long changes line up on ${name}`, async () => {
    const page = await open({ checked: checked() }, { phone, app: phone ? undefined : { version: '0.2.20', ready: '0.2.24' } })
    await page.locator('.changelog-lines > li').nth(phone ? 5 : 6).waitFor()
    const l = await layout(page)
    expect(l.lines).toHaveLength(phone ? 6 : 7)
    expect([l.items.length, l.controls, l.unclipped.length, l.dayGaps.length]).toEqual(phone ? [2, 2, 5, 2] : [4, 4, 8, 2])
    expect(l.under, 'buttons under their text on a phone only').toEqual(phone ? Array(l.buttons).fill({ button: true, left: 0 }) : [])
    expect(l.buttons).toBeGreaterThan(0)
    for (const edges of [l.items, l.dates, l.lines, l.rights]) expect(new Set(edges).size, JSON.stringify(edges)).toBe(1)
    expect(l.unclipped.every(Boolean), JSON.stringify(l.unclipped)).toBe(true)
    for (const gaps of [l.lineGaps, l.dayGaps, l.headGaps]) expect(same(gaps), JSON.stringify(gaps)).toBe(true)
    await page.context().close()
  }, 60_000)

test.skipIf(!ready)('in the app on a very wide window Your hub and This app stay one under the other, in one centred column', async () => {
  const page = await open({ checked: checked() }, { app: { version: '0.2.20', ready: '0.2.24' } })
  await group(page, 'This app').waitFor()
  for (const size of [{ width: 2560, height: 1300 }, { width: 3840, height: 2160 }]) {
    await page.setViewportSize(size)
    // After a resize the dialog takes its new size over a frame or two (and its width may ease): read once it has.
    const measure = () => page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect()
      const [hub, app] = [...document.querySelectorAll('.settings-group')].map(box)
      const content = document.querySelector('.settings-content')!
      const body = box(document.querySelector('.settings-body')!)
      const c = box(content)
      return { cols: getComputedStyle(content).columnCount, width: Math.round(c.width), off: Math.round(c.left - body.left - (body.right - c.right)), sameLeft: Math.round(hub!.left) === Math.round(app!.left), below: app!.top >= hub!.bottom }
    })
    await expect.poll(async () => (await measure()).width, { message: `${size.width}`, timeout: 5_000 }).toBe(776)
    const at = await measure()
    expect(at, `${size.width}`).toEqual({ cols: 'auto', width: 776, off: expect.toSatisfy((n: number) => Math.abs(n) <= 16), sameLeft: true, below: true })
  }
  await page.context().close()
}, 60_000)

test.skipIf(!ready)("Settings ends with the app's version and build, inside the app only", async () => {
  let page = await open({ checked: checked([]) }, { app: { version: '0.2.24', ready: null } })
  await expect.poll(() => page.locator('.settings-nav .settings-version').innerText()).toBe('Vocorum 0.2.24')
  await page.context().close()

  page = await open({ checked: checked([]) }, { app: { version: '0.2.46', ready: null, build: '2612021546', platform: 'ios' }, phone: true })
  await page.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).click()
  await expect.poll(() => page.locator('.settings-phone-list .settings-version').innerText()).toBe('Vocorum 0.2.46 (2612021546)')
  await page.context().close()

  page = await open({ checked: checked([]) })
  expect(await page.locator('.settings-version').count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('Update now says what it reaches, and each app shows the screens it draws beside the hub’s', async () => {
  const note = (page: Page) => group(page, 'Your hub').locator('> .settings-note, .settings-note').first().innerText()
  const device = (name: string, ui: object | null, version = '0.2.68') => ({ id: name, name, created_at: NOW, last_seen_at: NOW, current: false, online: true, push: true, kind: 'app', app: { version, build: null, platform: 'windows', ui, at: NOW } })
  const devices = [
    device('Desktop', { commit: CURRENT.commit.slice(0, 12), source: 'built-in', seq: null }),
    device('iPhone', { commit: 'abcdef123456', source: 'built-in', seq: null }),
    device('Old laptop', null, '0.2.66'),
    { id: 'browser', name: 'This browser', created_at: NOW, last_seen_at: NOW, current: true, online: true, push: false, kind: 'web' },
  ]
  let page = await open({ checked: checked(), reach: { pages: true, apps: 'next-app-update' } }, { devices })
  await expect.poll(() => note(page)).toBe('This updates the hub and browser pages now. The desktop and phone apps get these changes with their next update.')
  const screens = group(page, 'Screens in your apps')
  await expect.poll(() => screens.locator('.settings-note').first().innerText()).toBe('The hub’s screens are version 9999999.')
  expect(await screens.locator('.settings-item-text').allInnerTexts()).toEqual([
    'Desktop\nScreens version 9999999, the same as the hub.',
    'iPhone\nScreens version abcdef1, not the hub’s. It gets the hub’s with its next update.',
    'Old laptop\nVersion 0.2.66. It doesn’t say which screens it has (apps from 0.2.68 do).',
  ])
  await page.context().close()

  // A hub that serves signed UI bundles: the apps take the new screens when they next open.
  page = await open({ checked: checked(), reach: { pages: true, apps: 'bundles' } }, { devices })
  await expect.poll(() => note(page)).toBe('This updates the hub and browser pages now. The apps take the changes too, the next time they open.')
  await expect.poll(() => group(page, 'Screens in your apps').locator('.settings-item-text').nth(1).innerText()).toBe('iPhone\nScreens version abcdef1, not the hub’s. It takes the hub’s the next time it opens.')
  await page.context().close()

  // Up to date, and no apps: neither is shown.
  page = await open({ checked: checked([]) }, { devices: devices.slice(3) })
  await expect.poll(() => status(page).innerText()).toContain('Up to date')
  expect(await group(page, 'Your hub').locator('.settings-note').count()).toBe(0)
  expect(await group(page, 'Screens in your apps').count()).toBe(0)
  await page.context().close()
})
