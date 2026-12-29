// Settings > Updates: a single action across the owner’s hub and the signed desktop app.
// The test hub supplies the session. The update endpoints and native bridge below only record
// requests, so nothing on the machine can be installed by these cases.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { atRest, IOS_USER_AGENT, iosApp } from './fold-kit.ts'
import { inTurn, rewriteState, startTestHub, visit } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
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
  // Mocked update responses must not be replaced by the test hub’s scheduled check.
  hub.updates.stop()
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

const latest = { seq: 12, commit: 'abcdef1234'.repeat(4) }
const reach = { pages: true, apps: 'bundles', ui: latest }
const device = (name: string, ui: object | null, current = false, platform = 'windows') => ({ id: name, name, created_at: NOW, last_seen_at: NOW, current, online: true, push: true, kind: 'app', app: { version: '0.2.68', build: null, platform, ui, at: NOW } })
const devices = [
  device('Phone', { commit: CURRENT.commit.slice(0, 12), source: 'bundle', seq: 11 }, false, 'ios'),
  device('Desktop', { ...latest, source: 'bundle' }, true),
  device('Tablet', null, false, 'ios'),
  device('Laptop', { commit: latest.commit.slice(0, 7), source: 'built-in', seq: null }),
  { id: 'old', name: 'Office', current: false, kind: 'app' },
  { id: 'browser', name: 'Browser', current: false, kind: 'web' },
]
const APP = { version: '0.2.20', ready: '0.2.24' }
type Options = {
  devices?: object[]; app?: { version: string; ready: string | null; build?: string; platform?: string; auto?: boolean; pending?: number; slow?: boolean; ui?: { running: number | null; ready: number | null; builtin: number } }
  phone?: boolean; owner?: boolean; theme?: string; install?: { status: number; json: object }; check?: { status: number; json: object }
  // The page's clock runs from NOW, timers and performance.now with it (clock.install), instead of a Date
  // fixed at NOW: for the cases that move time on and the ones that step only the wall clock.
  ticking?: boolean
  // The page moves as it does for most people. Only for the cases that look at that: each press on the way to this page
  // waits for a glide.
  motion?: boolean
}
async function open(update: object | (() => object), options: Options = {}) {
  const { app, phone, install } = options
  const ios = app?.platform === 'ios'
  const context = await browser.newContext({ locale: 'en-GB', timezoneId: 'Europe/London', serviceWorkers: 'block', reducedMotion: options.motion ? 'no-preference' : 'reduce', ...(phone ? PHONE : { viewport: { width: 1480, height: 992 } }), ...(ios && { userAgent: IOS_USER_AGENT.phone }) })
  if (ios) await iosApp(context, origin, 'phone')
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  if (options.ticking) await page.clock.install({ time: NOW })
  else await page.clock.setFixedTime(NOW)
  if (options.theme) await page.addInitScript(theme => localStorage.setItem('theme', theme), options.theme)
  if (options.owner === false) await rewriteState(page, state => ({ ...state, hub_owner: false }))
  if (app) {
    if (!ios) await page.addInitScript(`window.calls = []; ${app.slow ? 'window.asked = new Promise(done => { window.answer = done });' : ''} window.offer = ${JSON.stringify(app.ready)}; window.auto = ${!!app.auto}; window.heard = []; window.__TAURI_INTERNALS__ = { transformCallback: cb => window.heard.push(cb) - 1, invoke: async (cmd, args) => {
      window.calls.push(cmd)
      // Its live events, as the app hands them on: without them the page says that the hub is away.
      if (cmd === 'events_subscribe') {
        let index = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = m => window.heard[args.channel.id]?.({ index: index++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'ui_pending') return ${app.pending ?? 'null'}
      if (cmd === 'check_app_update') {
        if (window.failCheck) throw 'Cannot check the app.'
        return window.offer ? { version: window.offer, notes: '- Links open in your browser again.' } : null
      }
      // It answers only where it did not install: else the app ends.
      if (cmd === 'install_app_update') { if (window.failInstall) throw 'App install failed.'; return new Promise(() => {}) }
      if (cmd === 'auto_update') { await window.asked; return window.auto = args?.enabled ?? window.auto }
      if (cmd === 'take_update_check') return Boolean(window.askCheck)
      return false
    } }`)
    await page.route('**/app/info', r => r.fulfill({ json: { version: app.version, build: app.build, platform: app.platform ?? 'windows', paired: true, signedOut: false, origin, device: 'Laptop', pendingLink: null, update: app.ready, ui: app.ui, ...(ios && {features: ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport']}) } }))
  }
  await page.route('**/client/devices', r => r.fulfill({ json: { devices: options.devices ?? [] } }))
  const settings: Record<string, unknown> = {}
  const answer = () => ({ mode: 'notify', checked: null, run: null, ...(typeof update === 'function' ? update() : update), ...settings })
  await page.route('**/client/hub/update/check', r => r.fulfill(options.check ?? { json: answer() }))
  await page.route('**/client/hub/update', r => {
    if (r.request().method() === 'POST') return r.fulfill(install ?? { json: { started: true } })
    if (r.request().method() === 'PUT') Object.assign(settings, r.request().postDataJSON())
    return r.fulfill({ json: answer() })
  })
  await page.addInitScript(`window.sockets = []; window.WebSocket = class extends WebSocket { constructor(...a) { super(...a); window.sockets.push(this) } }`)
  // The You bar is under the list, which a phone leaves for the one chat of a new hub.
  await visit(page, `${origin}/#/channels`)
  await page.locator('.user-panel-me').click()
  await page.locator('.profile-dock button').or(page.getByRole('button', { name: 'User settings' })).first().click()
  await page.getByRole('button', { name: 'Updates', exact: true }).first().click()
  await page.locator('.settings-stack').waitFor()
  return page
}

// Which of the shared status words' colours each device state is drawn in, its mark with it.
const tones = (p: Page) => p.locator('.update-state').evaluateAll((els) => {
  const names = ['ok', 'warn', 'danger', 'info', 'muted']
  const probe = document.createElement('i')
  document.body.append(probe)
  const of = names.map((n) => { probe.style.color = n === 'muted' ? 'var(--text-muted)' : `var(--${n}-text)`; return getComputedStyle(probe).color })
  probe.remove()
  if (new Set(of).size !== names.length) return [`the status colours are not all different: ${of.join(', ')}`]
  return els.map((el) => {
    const svg = el.querySelector('svg')
    const at = names[of.indexOf(getComputedStyle(el).color)] ?? getComputedStyle(el).color
    return svg && getComputedStyle(svg).color !== getComputedStyle(el).color ? `${at}, its mark not` : at
  })
})
const pill = (p: Page, words?: string) => p.locator(`.error-pill:not([data-gone]):has([data-words${words ? `*="${words}"` : ''}])`)
const status = (p: Page) => p.locator('.updates-page .settings-item-text').first().innerText()
const button = (p: Page) => p.locator('.updates-page .settings-group').first().locator('button.button')
const actions = (p: Page) => button(p).allInnerTexts()
// The status group's buttons become `want`; if they never do, the message says what the group showed
// instead (still loading, installing, or a state with no button), not only that the list stayed short.
async function actionsAre(p: Page, want: string[], { timeout }: { timeout?: number } = {}) {
  try {
    await expect.poll(() => actions(p), { timeout }).toEqual(want)
  } catch (error) {
    const shown = await p.locator('.updates-page .settings-group').first().innerText({ timeout: 1000 }).catch(() => 'no status group')
    const progress = await p.locator('.update-progress').count()
    throw new Error(`${(error as Error).message}; the status group showed: ${JSON.stringify(shown)}${progress ? ' (with the progress bar)' : ''}`, { cause: error })
  }
}
/** A phone's row for a device, and the page behind a row. */
const lines = (p: Page) => p.locator('.updates-page .settings-item:has(.update-state)')
const behind = (p: Page) => p.locator('.settings-behind > .behind')
const calls = (p: Page, name: string) => p.evaluate(name => (window as any).calls.filter((c: string) => c === name).length, name)
const check = test.skipIf(!ready)

const said = (n: number, date: string, ...news: Array<{ text: string; top?: true }>) => ({ ...release(n, date, `Inner work ${n}`), news })
const SAID = [
  said(1, '2026-11-30T12:00:00Z', { text: 'The clock shows seconds.' }), said(2, '2026-11-30T11:00:00Z'),
  said(3, '2026-11-29T12:00:00Z', { text: 'You can search in pictures', top: true }, { text: 'A chat opens at once.' }), said(4, '2026-11-28T12:00:00Z'), said(5, '2026-11-27T12:00:00Z', { text: 'Pins keep their place' }),
]
check('the news of a version, what matters most on top, and only that is counted', async () => {
  const p = await open({ checked: checked(SAID) })
  const lines = p.locator('.changelog-lines li')
  await expect.poll(() => lines.allInnerTexts()).toEqual(['You can search in pictures', 'The clock shows seconds', 'A chat opens at once'])
  await p.getByRole('button', { name: 'Show all 4 changes' }).click()
  expect(await lines.allInnerTexts()).toEqual(['The clock shows seconds', 'You can search in pictures', 'A chat opens at once', 'Pins keep their place'])
  expect(await p.locator('.changelog-date').allInnerTexts()).toEqual(['30 November 2026', '29 November 2026', '27 November 2026'])
  await p.context().close()
  // Work with nothing in it to see is still an update, with no list.
  const q = await open({ checked: checked([said(1, '2026-11-30T12:00:00Z')]) })
  await actionsAre(q, ['Update now'])
  expect(await q.locator('.changelog').count()).toBe(0)
  await q.context().close()
})

check('on a phone all that is new is on a page of its own, a card for each day, and stays there until he leaves it', async () => {
  let answer: object = { checked: checked(SAID) }
  const p = await open(() => answer, { phone: true })
  try {
    const card = p.locator('.updates-page .changelog'), row = card.locator('.settings-item')
    await expect.poll(() => card.locator('li').allInnerTexts()).toEqual(['You can search in pictures', 'The clock shows seconds', 'A chat opens at once'])
    expect([await row.innerText(), await p.locator('.updates-page details, .updates-page .link-button').count()]).toEqual(['Show all 4 changes', 0])
    // A row as the ones under it: as high, from edge to edge, its arrow over theirs, and its words where those of the card begin.
    const at = await p.locator('.updates-page').evaluate((el) => {
      const box = (s: string) => el.querySelector(s)!.getBoundingClientRect(), row = box('.changelog > .settings-item'), card = box('.changelog')
      return { high: row.height, edges: [row.left - card.left, card.right - row.right, card.bottom - row.bottom], words: box('.changelog .settings-name').left - box('.changelog-date').left, arrow: box('.changelog > .settings-item > svg').left - box('.settings-group > .settings-item.opens > svg:last-child').left }
    })
    expect(at).toEqual({ high: 56, edges: [0, 0, 0], words: 0, arrow: 0 })
    await row.tap()
    await expect.poll(() => behind(p).locator('.settings-heading').allInnerTexts()).toEqual(['30 November 2026', '29 November 2026', '27 November 2026'])
    expect(await p.locator('.settings-behind h1').innerText()).toBe("What's New")
    const cards = () => behind(p).locator('.changelog-lines').evaluateAll((all) => all.map((ul) => [...ul.children].map((li) => li.textContent)))
    const days = [['The clock shows seconds'], ['You can search in pictures', 'A chat opens at once'], ['Pins keep their place']]
    expect(await cards()).toEqual(days)
    // The update is in: he reads on, and finds the page before without the list.
    answer = { checked: checked([]), run: run('done', 'restart') }
    await p.evaluate((detail) => { window.dispatchEvent(new CustomEvent('vocorum-hub-update', { detail })) }, { mode: 'notify', ...answer })
    await card.waitFor({ state: 'detached' })
    expect(await cards()).toEqual(days)
    await behind(p).getByRole('button', { name: 'Back' }).tap()
    await behind(p).waitFor({ state: 'detached' })
    await expect.poll(() => status(p)).toBe('Vocorum is up to date\nUpdated 1 min ago.')
  } finally { await p.context().close() }
  // What fits the card has no page.
  const q = await open({ checked: checked(SAID.slice(0, 3)) }, { phone: true })
  await expect.poll(() => q.locator('.changelog li').count()).toBe(3)
  expect(await q.locator('.changelog .settings-item').count()).toBe(0)
  await q.context().close()
})

check('one status for current, offered, running, failed, blocked and manually updated hubs', async () => {
  let p = await open({ checked: checked([]) })
  await expect.poll(() => status(p)).toBe('Vocorum is up to date\nChecked 4 min ago.')
  expect(await actions(p)).toEqual(['Check now'])
  expect(await p.locator('.updates-page').innerText()).not.toContain('9999999')
  await p.context().close()
  p = await open({ checked: checked() })
  await actionsAre(p, ['Update now'])
  expect(await p.locator('.changelog-lines li').count()).toBe(3)
  await p.locator('.changelog-more').click()
  expect(await p.locator('.changelog-date').allInnerTexts()).toEqual(['30 November 2026', '29 November 2026', '28 November 2026'])
  expect(await p.locator('.changelog-lines li').count()).toBe(6)
  await p.context().close()
  p = await open({ checked: checked(), run: run('running', 'build') })
  const bar = p.getByRole('progressbar', { name: 'Updating Vocorum' })
  expect([await bar.getAttribute('aria-valuenow'), await bar.getAttribute('aria-valuetext')]).toEqual(['25', 'Installing.'])
  expect(await status(p)).toBe('Updating Vocorum\nInstalling.')
  // The button stands where it stood, and waits.
  expect([await actions(p), await button(p).isEnabled()]).toEqual([['Update now'], false])
  expect(await p.locator('.changelog-lines li').count()).toBe(3)
  await p.context().close()
  p = await open({ checked: checked(MIXED, { target: 'b'.repeat(40) }), run: run('failed', 'restart', 'Build failed') })
  await actionsAre(p, ['Try again'])
  // What lasts is no red note: the label says it, the line under it says why.
  await expect.poll(() => status(p)).toBe('Update unsuccessful\nThe hub kept its previous version. Build failed')
  expect(await p.locator('.error-row, .error-pill').count()).toBe(0)
  // The status and the cards share both edges.
  const [words, news, auto] = await p.locator('.updates-page').evaluate((el) => ['.settings-item', '.changelog', '.update-auto'].map((s) => { const r = el.querySelector(s)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }))
  for (const part of [words!, news!]) expect([part.left, part.right]).toEqual([auto!.left, auto!.right])
  await p.context().close()
  p = await open({ checked: checked([]), run: run('done', 'restart') })
  await expect.poll(() => status(p)).toContain('Updated 1 min ago.')
  await p.context().close()
  for (const [agent, says, button] of [
    [{ state: 'waiting' }, 'Getting its new version.', null],
    [{ state: 'waiting', since: NOW - 3 * 86_400_000 }, 'for the agent to finish. Update now ends its work.', 'Update now'],
    [{ state: 'working' }, 'It is away for a moment', null],
    [{ state: 'failed' }, 'could not be updated and runs the version it had', 'Try again'],
  ] as const) {
    p = await open({ checked: checked([]), agent: { machine: 'studio-pc', ...agent } })
    await p.getByText(says).waitFor()
    const row = p.locator('.settings-item', { hasText: 'Agent on studio-pc' })
    expect(await row.getByRole('button').allInnerTexts()).toEqual(button ? [button] : [])
    if (button) {
      const pressed = p.waitForRequest((r) => r.url().endsWith('/client/hub/update/agent') && r.method() === 'POST')
      await row.getByRole('button').click()
      await pressed
    }
    await p.context().close()
  }
  p = await open({ checked: checked(MIXED, { blocked: 'Local edits' }) })
  await expect.poll(() => status(p)).toContain('Update blocked')
  expect(await actions(p)).toEqual(['Check now'])
  expect(await status(p)).toBe('Update blocked\nLocal edits')
  expect(await p.locator('.error-row, .error-pill').count()).toBe(0)
  await p.context().close()
  p = await open({ checked: { supported: false, reason: 'Updated with git.' } })
  await expect.poll(() => status(p)).toContain('Updated by hand')
  expect(await actions(p)).toEqual([])
  expect(await p.locator('.update-auto').count()).toBe(0)
  await p.context().close()
}, 90_000)

check('Check now checks both, and what is new in the app alone goes in at once; one that failed can be tried again', async () => {
  const p = await open({ checked: checked([]) }, { app: { ...APP, ready: null } })
  await actionsAre(p, ['Check now'])
  await p.evaluate(() => { (window as any).offer = '0.2.25'; (window as any).failInstall = true })
  const hubCheck = p.waitForRequest(r => r.url().endsWith('/client/hub/update/check') && r.method() === 'POST')
  await button(p).click()
  await hubCheck
  await pill(p, 'App install failed').waitFor()
  expect([await calls(p, 'check_app_update'), await calls(p, 'install_app_update')]).toEqual([1, 1])
  // The page says what there is, and the pill tries it again.
  await actionsAre(p, ['Update now'])
  expect(await status(p)).toBe('Update available\nVersion 0.2.25.')
  expect(await p.locator('.changelog').innerText()).toContain('Links open in your browser again')
  await p.evaluate(() => { (window as any).failInstall = false })
  await pill(p).getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => calls(p, 'install_app_update')).toBe(2)
  await expect.poll(() => status(p)).toBe('Updating Vocorum\nInstalling on this computer.')
  await p.context().close()
})

// The hub puts off one that it began by itself when somebody takes the app in hand again, and tells the run before it then.
check('an update that is put off at the last moment is no update that is done: it is offered as before, and the app is not asked again for its own', async () => {
  let last: object = run('running', 'restart')
  const p = await open(() => ({ mode: 'auto', checked: checked(), run: last }), { app: APP })
  await expect.poll(() => status(p)).toBe('Updating Vocorum\nRestarting.')
  const asked = await calls(p, 'check_app_update')
  last = { ...run('done', 'restart'), started_at: NOW - 7_200_000, finished_at: NOW - 7_140_000 }
  await expect.poll(() => status(p), { timeout: 8000 }).toBe('Update available\nChecked 4 min ago.')
  expect(await calls(p, 'check_app_update')).toBe(asked)
  await p.context().close()
})

for (const next of inTurn([null, '0.2.25'], 1)) check(`one press with both new: the hub first, then ${next ? 'the app the hub that came back has' : 'nothing, where the hub that came back has no app'}`, async () => {
  let answer: object = { checked: checked() }
  const p = await open(() => answer, { app: APP })
  await actionsAre(p, ['Update now'])
  expect(await p.locator('.hub-update-badge, .titlebar-update').count()).toBe(1)
  expect(await p.locator('.changelog').count()).toBe(1)
  const before = await calls(p, 'check_app_update')
  const posted = p.waitForRequest(r => r.url().endsWith('/client/hub/update') && r.method() === 'POST')
  await button(p).click()
  await posted
  expect(await button(p).isEnabled()).toBe(false)
  await p.evaluate(next => { (window as any).offer = next }, next)
  answer = { checked: checked([]), run: run('done', 'restart') }
  await expect.poll(() => calls(p, 'check_app_update'), { timeout: 8000 }).toBeGreaterThan(before)
  await expect.poll(() => status(p)).toBe(next ? 'Updating Vocorum\nInstalling on this computer.' : 'Vocorum is up to date\nUpdated just now.')
  await actionsAre(p, [next ? 'Update now' : 'Check now'])
  expect(await calls(p, 'install_app_update')).toBe(next ? 1 : 0)
  await p.context().close()
})

check('the arrow is there only when a press does something he needs', async () => {
  const arrow = '.hub-update-badge, .titlebar-update'
  const target = 'b'.repeat(40)
  for (const [answer, options, shown, says = 'Update available'] of [
    [{ checked: checked() }, {}, 1],
    [{ mode: 'auto', kept_until: NOW + 3_600_000, checked: checked(MIXED, { target }) }, {}, 0],
    [{ mode: 'auto', checked: checked(MIXED, { target }), run: run('failed', 'check', 'It did not start') }, {}, 1, 'Update unsuccessful'],
    [{ mode: 'auto', checked: checked(MIXED, { target: 'c'.repeat(40) }), run: run('failed', 'check', 'It did not start') }, {}, 0],
    // Put in by hand since, or taken back by its publisher: nothing waits, and nothing is said to have failed.
    [{ checked: checked([], { target: null }), run: run('failed', 'check', 'It did not start') }, {}, 0, 'Vocorum is up to date'],
    [{ mode: 'auto', checked: checked() }, { app: APP }, 1],
  ] as const) {
    const p = await open(answer, options)
    // The page itself offers the version all the same.
    await expect.poll(() => status(p)).toContain(says)
    expect(await p.locator(arrow).count()).toBe(shown)
    await p.context().close()
  }
}, 60_000)

// A hub on automatic updates installs its own pending versions; an app that updates itself waits only while the
// hub is actually restarting. On a busy hub something is nearly always pending, and holding the app for
// it kept an open desktop app on an old version for hours. His own press is for both.
check('a hub that updates itself does not hold an app that does; one press installs both', async () => {
  const hubInstall: string[] = []
  const counts = (p: Page) => p.on('request', r => { if (r.url().endsWith('/client/hub/update') && r.method() === 'POST') hubInstall.push(r.url()) })
  let p = await open({ mode: 'auto', checked: checked() }, { app: { ...APP, auto: true }, ticking: true })
  counts(p)
  await actionsAre(p, ['Update now'])
  await p.clock.fastForward(5 * 60_000)
  await p.clock.fastForward(61_000)
  await expect.poll(() => calls(p, 'install_app_update')).toBe(1)
  expect(hubInstall).toEqual([])
  await expect.poll(() => status(p)).toBe('Updating Vocorum\nInstalling on this computer.')
  await p.context().close()

  let answer: object = { mode: 'auto', checked: checked() }
  p = await open(() => answer, { app: APP })
  counts(p)
  await actionsAre(p, ['Update now'])
  await button(p).click()
  await expect.poll(() => hubInstall.length).toBe(1)
  answer = { mode: 'auto', checked: checked([]), run: run('done', 'restart') }
  await expect.poll(() => calls(p, 'install_app_update')).toBe(1)
  await p.context().close()
})

check('a hub on automatic updates says when it installs the waiting version, and Update now is still there', async () => {
  const p = await open({ mode: 'auto', whileBusy: true, kept_until: NOW + 100 * 60_000, checked: checked() })
  await actionsAre(p, ['Update now'])
  expect(await status(p)).toContain('Installs by itself after 18:00, with everything new by then.')
  await p.context().close()
  // The time is over, or the hub does not say.
  for (const kept_until of [NOW - 1000, null, undefined]) {
    const q = await open({ mode: 'auto', whileBusy: true, kept_until, checked: checked() })
    await actionsAre(q, ['Update now'])
    expect(await status(q)).toBe('Update available\nChecked 4 min ago.')
    await q.context().close()
  }
})

check('an app update still waits while the hub is restarting', async () => {
  const p = await open({ mode: 'auto', checked: checked([]), run: run('running', 'restart') }, { app: APP })
  await expect.poll(() => p.locator('.update-progress').count()).toBe(1)
  expect(await button(p).isEnabled()).toBe(false)
  await p.context().close()
})

// A run the page stops hearing about (its updater died with the hub unreachable) holds a person's own
// press only for a short grace, not for the half hour a record says running (batch370 U1).
check('a run the hub stops confirming lets Update now through after a grace', async () => {
  const p = await open({ mode: 'auto', checked: checked([]), run: run('running', 'build') }, { app: APP, ticking: true })
  await expect.poll(() => p.locator('.update-progress').count()).toBe(1)
  expect(await button(p).isEnabled()).toBe(false)
  await p.route('**/client/hub/update', r => r.abort())
  await p.clock.fastForward(60_000)
  await new Promise(r => setTimeout(r, 4500))
  expect(await button(p).isEnabled()).toBe(false)
  await p.clock.fastForward(60_000)
  await expect.poll(() => button(p).isEnabled(), { timeout: 8000 }).toBe(true)
  await actionsAre(p, ['Update now'])
  await button(p).click()
  await expect.poll(() => calls(p, 'install_app_update')).toBe(1)
  await p.context().close()
})

// Each button the page draws past the grace does what it says: the silent run holds none of them.
for (const [name, more, press, asks] of inTurn([
  ['Update now', { checked: checked() }, 'Update now', '/client/hub/update'],
  ['Check now', { checked: checked([]) }, 'Check now', '/client/hub/update/check'],
] as const, 1)) check(`past the grace of a run the hub stops confirming, ${name} asks the hub`, async () => {
  const p = await open({ ...more, run: run('running', 'build') }, { ticking: true })
  await p.getByRole('progressbar').waitFor()
  await p.route('**/client/hub/update', (r) => (r.request().method() === 'GET' ? r.abort() : r.fallback()))
  await p.clock.fastForward(60_000)
  await p.clock.fastForward(60_000)
  await expect.poll(() => button(p).isEnabled()).toBe(true)
  await actionsAre(p, [press])
  const asked = p.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === asks, { timeout: 5000 })
  await button(p).click()
  await asked
  await p.context().close()
})

// The title bar's dialog (Check for updates) gives the same grace as the page (batch400 U2).
check("past the grace, Check for Updates in the app's menu goes through too", async () => {
  const p = await open({ mode: 'auto', checked: checked([]), run: run('running', 'build') }, { app: APP, ticking: true })
  await expect.poll(() => p.locator('.update-progress').count()).toBe(1)
  await p.route('**/client/hub/update', r => r.abort())
  await p.clock.fastForward(120_000)
  await expect.poll(() => button(p).isEnabled(), { timeout: 8000 }).toBe(true)
  // With Settings closed.
  await p.keyboard.press('Escape')
  await expect.poll(() => p.locator('.settings-stack').count()).toBe(0)
  await p.evaluate(() => { (window as any).askCheck = true; window.dispatchEvent(new Event('vocorum-update-check')) })
  await p.locator('.update-check').getByText('Installing on this computer.').waitFor()
  await expect.poll(() => calls(p, 'install_app_update')).toBe(1)
  await p.context().close()
})

// The grace and the "did not start" wait are counted on the page's monotonic clock, not on
// Date.now: his wall clock stepping (a time sync) neither ends them early nor stretches them.
check('a wall clock step does not end the grace of a run the hub stops confirming', async () => {
  const p = await open({ mode: 'auto', checked: checked([]), run: run('running', 'build') }, { app: APP })
  await expect.poll(() => p.locator('.update-progress').count()).toBe(1)
  await p.route('**/client/hub/update', r => r.abort())
  await p.clock.setFixedTime(NOW + 120_000)
  await new Promise(r => setTimeout(r, 6000))
  expect(await button(p).isEnabled()).toBe(false)
  await p.context().close()
})

check('a wall clock step does not say an update did not start before a minute has passed', async () => {
  const p = await open({ checked: checked(), run: run('done', 'restart') }, { ticking: true })
  await actionsAre(p, ['Update now'])
  await button(p).click()
  const said = () => pill(p).locator('[data-words]').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset['words']!))
  // The hub answers with the run from before the request: the updater has not started yet.
  const hear = () => p.evaluate(async () => {
    const summary = await (await fetch('/client/hub/update')).json()
    window.dispatchEvent(new CustomEvent('vocorum-hub-update', { detail: summary }))
  })
  await p.clock.setSystemTime(NOW + 120_000)
  await hear()
  await new Promise(r => setTimeout(r, 3000))
  expect((await said()).join(' ')).not.toContain('did not start')
  // A minute on it is said, and the answer that was on its way meanwhile does not wipe it out.
  await p.clock.fastForward(61_000)
  await expect.poll(async () => (await said()).join(' ')).toContain('The update did not start')
  await p.context().close()
})

check('refreshed hub answers replace withdrawn offers after refusal and reconnect', async () => {
  const upToDate = { mode: 'notify', checked: checked([]), run: null }
  let p = await open({ checked: checked() }, { install: { status: 409, json: { error: 'No update', summary: upToDate } } })
  await button(p).click()
  await actionsAre(p, ['Check now'])
  // What was new folds away.
  await expect.poll(() => p.locator('.changelog, .error-pill').count()).toBe(0)
  await p.context().close()
  let answer: object = { checked: checked() }
  p = await open(() => answer)
  await actionsAre(p, ['Update now'])
  answer = upToDate
  await p.evaluate(() => (window as any).sockets.at(-1).close())
  await actionsAre(p, ['Check now'])
  await expect.poll(() => p.locator('.changelog').count()).toBe(0)
  await p.context().close()
}, 60_000)

check('failed hub and app checks both surface; a failed hub install can be retried', async () => {
  let p = await open({ checked: checked([]) }, { app: { ...APP, ready: null }, check: { status: 502, json: { error: 'Cannot check the hub.' } } })
  await p.evaluate(() => { (window as any).failCheck = true })
  await button(p).click()
  await pill(p, "Couldn't check for updates").waitFor()
  // One pill for both, and what the page last knew stands.
  expect(await pill(p).count()).toBe(1)
  expect(await status(p)).toMatch(/^Vocorum is up to date\n/)
  await actionsAre(p, ['Check now'])
  // Put away by a tap, it comes back when a check has failed again, not at the press.
  await pill(p).click({ position: { x: 40, y: 12 } })
  await pill(p).waitFor({ state: 'detached' })
  await button(p).click()
  await pill(p).waitFor()
  await p.context().close()
  p = await open({ checked: checked() }, { install: { status: 409, json: { error: 'Backup in progress' } } })
  await button(p).click()
  await pill(p, 'Backup in progress').waitFor()
  // It stays to be read. Every two seconds the hub was asked how the update goes on, and it is not once more.
  await p.waitForTimeout(2600)
  expect(await pill(p, 'Backup in progress').count()).toBe(1)
  expect(await actions(p)).toEqual(['Update now'])
  await p.context().close()
})

check('mixed automatic updates: expose both actual values, write each independently and preserve idle safeguards', async () => {
  const p = await open({ mode: 'auto', whileBusy: false, checked: checked([]) }, { app: { ...APP, ready: null } })
  const auto = p.locator('.update-auto')
  await expect.poll(() => auto.locator('summary').innerText()).toContain('Hub: when idle · This app: off')
  expect(await auto.getByRole('switch').count()).toBe(0)
  await auto.locator('summary').click()
  const values = () => auto.getByRole('switch').evaluateAll(all => all.map(el => el.getAttribute('aria-checked')))
  await expect.poll(values).toEqual(['true', 'true', 'false'])
  await auto.getByRole('switch', { name: /^Wait/ }).click()
  await expect.poll(values).toEqual(['true', 'false', 'false'])
  await auto.getByRole('switch', { name: /this app/ }).click()
  await expect.poll(values).toEqual(['true', 'false', 'true'])
  await auto.getByRole('switch', { name: /the hub/ }).click()
  await expect.poll(values).toEqual(['false', 'true'])
  expect(await auto.innerText()).toContain('five minutes')
  await p.context().close()
})

// Wide, as a narrower window with its value on a line of its own, and as a phone's row.
check('until this app has said how it updates nothing stands for it, and then no row grows and no word moves', async () => {
  const p = await open({ mode: 'auto', whileBusy: false, checked: checked([]) }, { app: { ...APP, ready: null, slow: true } })
  try {
    const read = async (says: string) => {
      const places = []
      for (const width of [1480, 700, 420]) {
        await p.setViewportSize({ width, height: 900 })
        const row = width < 560 ? p.locator('.updates-page .settings-item.opens', { hasText: 'Automatic updates' }) : p.locator('.update-auto summary')
        await expect.poll(async () => (await row.innerText()).replace(/\s+/g, ' ').trim()).toBe(`Automatic updates${says}`)
        await atRest(p)
        places.push(await row.evaluate((el) => [el, [...el.querySelectorAll('span, .settings-label')].find((e) => e.textContent === 'Automatic updates')!, ...el.querySelectorAll('svg')].map((e) => { const { x, y, height } = e.getBoundingClientRect(); return [x, y, height].map(Math.round) })))
      }
      return places
    }
    const before = await read('')
    await p.evaluate(() => (window as any).answer())
    expect(await read(' Hub: when idle · This app: off')).toEqual(before)
  } finally { await p.context().close() }
})

check('a non-owner can manage only the local desktop installation', async () => {
  const p = await open({ checked: checked() }, { app: APP, owner: false, devices })
  await actionsAre(p, ['Update now'])
  await p.locator('.update-auto summary').click()
  await expect.poll(() => p.getByRole('switch').count()).toBe(1)
  expect(await p.locator('.update-devices').count()).toBe(0)
  expect(await p.evaluate(() => performance.getEntriesByType('resource').filter(r => r.name.endsWith('/client/hub/update')).length)).toBe(0)
  await p.context().close()
})

check('devices use the published UI, never the running hub commit; technical detail opens on demand', async () => {
  const p = await open({ checked: checked([]), reach }, { devices })
  const rows = p.locator('.update-devices summary')
  await expect.poll(() => rows.count()).toBe(5)
  expect(await rows.first().innerText()).toContain('This device')
  // A shell that would serve the published UI is not a page that drew it.
  expect(await p.locator('.update-state').allInnerTexts()).toEqual(['Updates when it opens', 'Updates when it opens', 'Version 0.2.68', 'Updates when it opens', 'Not opened yet'])
  expect(await p.locator('.updates-page').innerText()).not.toContain(latest.commit)
  await rows.first().click()
  await expect.poll(() => p.locator('.update-detail').first().locator('dt, dd').allInnerTexts()).toEqual(['App build', 'Vocorum 0.2.68', 'Loaded UI', 'Not reported', 'Served UI', `Bundle ${latest.seq}`, 'Reported', 'just now'])
  await p.context().close()
  const old = await open({ checked: checked([]) }, { devices, app: APP })
  await expect.poll(() => old.locator('.update-state').allInnerTexts()).toEqual(['App update ready', 'Version 0.2.68', 'Version 0.2.68', 'Version 0.2.68', 'Not opened yet'])
  expect(await tones(old)).toEqual(['warn', 'muted', 'muted', 'muted', 'muted'])
  // Its own update going in takes nothing from what is known of it.
  await button(old).click()
  await expect.poll(() => status(old)).toContain('Updating Vocorum')
  expect(await old.locator('.update-state').first().innerText()).toBe('App update ready')
  await old.context().close()
  const local = await open({ checked: checked([]), reach }, { devices: [device('Desktop', { source: 'bundle', seq: 11, commit: 'fedcba987654' }, true)], app: { ...APP, ready: null, pending: latest.seq } })
  await expect.poll(() => local.locator('.update-state').allInnerTexts()).toEqual(['Updates when it opens'])
  await local.context().close()
})

check('a device shows the UI a page loaded and when, apart from what its shell would serve', async () => {
  const served = { ...latest, commit: latest.commit.slice(0, 12), source: 'bundle' }
  const list = [
    { ...device('Sample tablet', served), online: false, last_seen_at: NOW - 4 * 86_400_000 },
    { ...device('Sample laptop', served), loaded: { seq: 11, commit: CURRENT.commit, at: NOW - 3 * 86_400_000 } },
    { ...device('Sample phone', served, false, 'ios'), online: false, loaded: { seq: latest.seq, commit: latest.commit, at: Date.parse('2026-11-20T09:00:00Z') } },
  ]
  const p = await open({ checked: checked([]), reach }, { devices: list })
  try {
    await expect.poll(() => p.locator('.update-state').allInnerTexts()).toEqual(['Updates when it opens', 'Updates when it opens', 'Current'])
    // Current is done, the others are on their way.
    expect(await tones(p)).toEqual(['info', 'info', 'ok'])
    // One that has been away for days says since when; one that is open does not.
    expect(await p.locator('.update-devices summary small').allInnerTexts()).toEqual(['Last open 4 days ago'])
    // It stands under the name, however much room there is beside it.
    const [name, last] = await p.locator('.update-name').first().evaluate((el) => { const r = document.createRange(); r.selectNode(el.firstChild!); return [r, el.querySelector('small')!].map((x) => x.getBoundingClientRect()).map((b) => ({ left: b.left, top: b.top, bottom: b.bottom })) })
    expect([last!.left, last!.top >= name!.bottom]).toEqual([name!.left, true])
    const detail = async (i: number) => {
      const row = p.locator('.update-devices details').nth(i)
      await row.locator('summary').click()
      await expect.poll(() => row.locator('dd').first().innerText()).not.toBe('')
      return row.locator('dt, dd').allInnerTexts()
    }
    expect(await detail(0)).toEqual(['App build', 'Vocorum 0.2.68', 'Loaded UI', 'Not reported', 'Served UI', 'Bundle 12', 'Reported', 'just now'])
    expect(await detail(1)).toEqual(['App build', 'Vocorum 0.2.68', 'Loaded UI', 'Bundle 11', 'Last loaded', '3 days ago', 'Served UI', 'Bundle 12', 'Reported', 'just now'])
    expect(await detail(2)).toEqual(['App build', 'Vocorum 0.2.68', 'Loaded UI', 'Bundle 12', 'Last loaded', '10 days ago', 'Reported', 'just now'])
  } finally { await p.context().close() }
})

check('on a phone a device is one line with how it stands at its right, and what it told of its app is on the page behind it', async () => {
  const older = { seq: 11, commit: CURRENT.commit.slice(0, 12) }, served = { ...latest, commit: latest.commit.slice(0, 12), source: 'bundle' }, current = { seq: latest.seq, commit: latest.commit, at: NOW - 3 * 86_400_000 }
  const p = await open({ checked: checked([]), reach: { ...reach, ui: { ...latest, least: '0.2.60' } } }, { phone: true, devices: [
    { ...device('Sample laptop with a long name', served), online: false, last_seen_at: NOW - 4 * 86_400_000 },
    { ...device('Phone', served, true, 'ios'), loaded: current },
    { ...device('Attic', served), app: { version: '0.2.50', build: null, platform: 'windows', ui: { ...older, source: 'bundle' }, at: NOW } },
    { ...device('Second-best laptop', served), online: true },
    { id: 'old', name: 'Office', current: false, kind: 'app' },
  ] })
  try {
    await expect.poll(() => lines(p).count()).toBe(5)
    expect(await p.locator('.updates-page').locator('details, .button:not(.settings-group:first-child .button)').count()).toBe(0)
    expect(await p.locator('.updates-page .settings-heading').allInnerTexts()).toEqual(['Current Device', 'Other Devices'])
    const read = await lines(p).evaluateAll((rows) => rows.map((row) => {
      const words = row.querySelector('.settings-name')!, state = row.querySelector('.update-state')!, sign = state.querySelector('svg'), says = state.querySelector('span')!
      const all = document.createRange()
      all.selectNodeContents(words)
      return { name: words.textContent, cut: all.getBoundingClientRect().width > words.getBoundingClientRect().width, state: state.textContent, high: row.getBoundingClientRect().height, begins: Math.round(words.getBoundingClientRect().left), sign: Math.round(row.querySelector('.device-sign')!.getBoundingClientRect().left), wide: Math.round(says.getBoundingClientRect().width) > 30, alike: !sign || getComputedStyle(sign).color === getComputedStyle(state).color }
    }))
    expect(read.map((r) => [r.name, r.state])).toEqual([['Phone', 'Current'], ['Sample laptop with a long name', 'Updates when it opens'], ['Attic', 'App update ready'], ['Second-best laptop', 'Updates when it opens'], ['Office', 'Not opened yet']])
    // What it is set to is cut before what it is called, and even beside a long name there is something left of it.
    expect(read.map((r) => ({ high: r.high, begins: r.begins, sign: r.sign, wide: r.wide, alike: r.alike }))).toEqual(Array(5).fill({ high: 56, begins: 72, sign: 33, wide: true, alike: true }))
    expect(read.filter((r) => r.cut).map((r) => r.name)).toEqual(['Sample laptop with a long name'])
    const page = async (name: string) => {
      await lines(p).filter({ hasText: name }).tap()
      await expect.poll(() => behind(p).locator('.settings-thing h3').innerText()).toBe(name)
      const facts = await behind(p).locator('.settings-item').evaluateAll((rows) => rows.map((row) => [row.querySelector('.settings-label')!.textContent, row.querySelector('.settings-value')!.textContent]))
      const says = await behind(p).locator('.settings-thing p').innerText()
      await behind(p).getByRole('button', { name: 'Back' }).tap()
      await behind(p).waitFor({ state: 'detached' })
      return [says.trim(), ...facts]
    }
    expect(await page('Sample laptop with a long name')).toEqual(['Updates when it opens', ['Last open', '4 days ago'], ['App build', 'Vocorum 0.2.68'], ['Loaded UI', 'Not reported'], ['Served UI', 'Bundle 12'], ['Reported', 'just now']])
    expect(await page('Phone')).toEqual(['Current', ['App build', 'Vocorum 0.2.68'], ['Loaded UI', 'Bundle 12'], ['Last loaded', '3 days ago'], ['Reported', 'just now']])
    expect(await page('Office')).toEqual(['Not opened yet', ['App build', 'Not reported']])
  } finally { await p.context().close() }
})

check('on a phone the switches of automatic updates are on the page behind their row, which says how they stand', async () => {
  const p = await open({ mode: 'auto', whileBusy: false, checked: checked([]) }, { phone: true })
  try {
    const row = p.locator('.updates-page .settings-item.opens', { hasText: 'Automatic updates' }), switches = behind(p).getByRole('switch')
    const values = () => switches.evaluateAll((all) => all.map((el) => el.getAttribute('aria-checked')))
    await expect.poll(() => row.locator('.settings-value').innerText()).toBe('When idle')
    expect(await p.getByRole('switch').count()).toBe(0)
    await row.tap()
    await expect.poll(values).toEqual(['true', 'true'])
    // One line under each name.
    expect(await behind(p).locator('.settings-item-note').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))).toEqual([18, 18])
    await switches.nth(1).tap()
    await expect.poll(values).toEqual(['true', 'false'])
    await expect.poll(() => row.locator('.settings-value').textContent()).toBe('On')
    // Refused, it is said on the page that is open.
    await p.route('**/client/hub/update', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { error: 'Not saved' } }) : r.fallback()))
    await switches.first().tap()
    await pill(p, 'Not saved').waitFor()
    await expect.poll(values).toEqual(['true', 'false'])
    await p.unroute('**/client/hub/update')
    await behind(p).getByRole('button', { name: 'Back' }).tap()
    await behind(p).waitFor({ state: 'detached' })
    expect(await row.locator('.settings-value').innerText()).toBe('On')
  } finally { await p.context().close() }
})

check('native build and active UI are independent; a downloaded pack is not active', async () => {
  for (const [running, ready, shown, state] of [[11, 12, 'Bundle 11', 'Updates when it opens'], [null, 12, 'Built-in (8)', 'Updates when it opens'], [12, null, 'Bundle 12', 'Current']] as const) {
    const p = await open({ checked: checked([]), reach }, { devices, app: { ...APP, ready: null, build: '104', ui: { running, ready, builtin: 8 } } })
    try {
      const here = p.locator('.update-devices details').first()
      await expect.poll(() => here.locator('.update-state').innerText()).toBe(state)
      await here.locator('summary').click()
      await expect.poll(() => here.locator('dd').allInnerTexts()).toEqual(['Vocorum 0.2.20 (104)', shown, ...(ready ? ['Bundle 12'] : [])])
    } finally { await p.context().close() }
  }
})

// Every row starts at one left edge, every control beside its text ends at one right edge, unclipped and on
// one line, and the gaps between rows (and between days) are all the same.
async function layout(page: Page) {
  return page.evaluate(() => {
    // The switches of automatic updates: unfolded, or on a phone on the page behind their row.
    const CARD = '.update-auto, .behind .settings-group'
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
      const tops = new Set<number>(), texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange()
      while (texts.nextNode()) { range.selectNodeContents(texts.currentNode); for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top)) }
      const fits = el.getAttribute('role') === 'switch' ? Math.round(box(el).right) <= Math.round(box(el.closest('.settings-item')!).right) : el.scrollWidth <= el.clientWidth
      return fits && tops.size <= 1
    }
    return {
      items: lefts('.settings-group .settings-item'),
      dates: lefts('.changelog-date'),
      lines: lefts('.changelog-lines > li'),
      controls: controls.length,
      // Inside a card; the page's own button stands at the cards' edge.
      rights: beside.filter((el) => el.closest(CARD)).map((el) => Math.round(box(el).right)),
      // From the card's edge to a row's words, and from its switch to the other edge.
      pads: [...document.querySelectorAll(`:is(${CARD}) .settings-item`)].flatMap((el) => {
        const card = box(el.closest(CARD)!)
        return [box(el.querySelector('.settings-item-text')!).left - card.left, card.right - box(el.querySelector('.settings-item-control')!).right].map(Math.round)
      }),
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

for (const [name, phone, ios] of inTurn([['desktop', false, false], ['phone browser', true, false], ['phone app', true, true]] as const, 1))
  check(`one list of short and long changes with unclipped controls on ${name}`, async () => {
    const page = await open({ checked: checked(), reach }, { devices, phone, app: ios ? { ...APP, ready: null, platform: 'ios' } : phone ? undefined : APP })
    await actionsAre(page, ['Update now'])
    if (phone) {
      await page.getByRole('button', { name: /^Show all 6 / }).tap()
      const lines = behind(page).locator('.changelog-lines')
      await expect.poll(() => lines.count()).toBe(3)
      // A card a day: in each the words begin on one line, as far apart as in the others, and none goes past its edge.
      const cards = await lines.evaluateAll((all) => all.map((ul) => {
        const card = ul.getBoundingClientRect(), rows = [...ul.children].map((li) => li.getBoundingClientRect())
        return { edges: [card.left, innerWidth - card.right], begins: [...new Set(rows.map((r) => r.left - card.left))], over: [rows[0]!.top - card.top, card.bottom - rows.at(-1)!.bottom], gaps: rows.slice(1).map((r, i) => r.top - rows[i]!.bottom), wide: ul.scrollWidth - ul.clientWidth }
      }))
      expect(cards).toEqual([2, 0, 1].map((gaps) => ({ edges: [16, 16], begins: [36], over: [16, 16], gaps: Array(gaps).fill(6), wide: 0 })))
      await behind(page).getByRole('button', { name: 'Back' }).tap()
      await behind(page).waitFor({ state: 'detached' })
      await page.getByRole('button', { name: /^Automatic updates/ }).tap()
      await behind(page).getByRole('switch').waitFor()
    } else {
      await page.locator('.changelog-more').click()
      await page.locator('.update-auto summary').click()
    }
    const l = await layout(page)
    expect(l.lines).toHaveLength(phone ? 3 : 7)
    expect(l.controls).toBe(phone ? 2 : 3)
    expect(l.under).toEqual([])
    expect(l.pads.length).toBeGreaterThan(0)
    expect(l.pads.every((v) => v >= 12 && v === l.pads[0]), JSON.stringify(l.pads)).toBe(true)
    expect(l.buttons).toBe(1)
    for (const edges of [l.dates, l.lines, l.rights]) expect(new Set(edges).size, JSON.stringify(edges)).toBe(1)
    expect(l.unclipped.every(Boolean), JSON.stringify(l.unclipped)).toBe(true)
    for (const gaps of [l.lineGaps, l.dayGaps, l.headGaps]) expect(same(gaps), JSON.stringify(gaps)).toBe(true)
    expect(await page.locator('.updates-page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.context().close()
  }, 60_000)

test.skipIf(!ready)('in the app on a very wide window status and devices stay one under the other, in one centred column', async () => {
  const page = await open({ checked: checked() }, { app: APP, devices })
  await page.locator('.update-devices').waitFor()
  // How wide the column is there: tests/settings-wide.browser.test.ts.
  for (const size of [{ width: 2560, height: 1300, column: 875 }, { width: 3840, height: 2160, column: 1200 }]) {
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
    await expect.poll(async () => (await measure()).width, { message: `${size.width}`, timeout: 5_000 }).toBeCloseTo(size.column, -1)
    const at = await measure()
    expect(at, `${size.width}`).toEqual({ cols: 'auto', width: expect.toSatisfy((n: number) => Math.abs(n - size.column) <= 5), off: expect.toSatisfy((n: number) => Math.abs(n) <= 16), sameLeft: true, below: true })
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

// Pressed again and again: the line with the time keeps its place while the hub looks, and what the answer adds or takes
// away glides (tests/leaps-kit.ts).
for (const phone of inTurn([false, true], 1)) check(`a check moves nothing on the page by a leap on ${phone ? 'a phone' : 'a computer'}`, async () => {
  const page = await open({ checked: checked([]) }, { devices, phone, motion: true })
  await (phone ? lines(page).first() : page.locator('.update-devices')).waitFor()
  await actionsAre(page, ['Check now'])
  let go: () => void = () => {}
  let answer: object = {}, code = 200
  await page.route('**/client/hub/update/check', async (r) => {
    await new Promise<void>((done) => { go = done })
    await r.fulfill({ status: code, json: answer })
  })
  const places = () => page.evaluate(() => [...document.querySelectorAll('.updates-page :is(.settings-item, .settings-label, .settings-item-note, .button), .update-auto, .update-devices')].map((el) => {
    const r = el.getBoundingClientRect()
    return [el.className.split(' ')[0], Math.round(r.top), Math.round(r.height), el.matches('.button') && Math.round(r.width)].join(' ')
  }))
  const press = async (then: object, says = 200) => {
    answer = then
    code = says
    const before = await places()
    await watchLeaps(page, '.updates-page')
    await button(page).click()
    await expect.poll(() => status(page)).toContain('Checking for updates')
    await page.waitForTimeout(400)
    expect(await places(), 'while it checks').toEqual(before)
    go()
    await expect.poll(() => status(page)).not.toContain('Checking for updates')
    await page.waitForTimeout(600)
    const { found, frames } = await leaps(page)
    expect(found, JSON.stringify(then).slice(0, 80)).toEqual([])
    expect(frames).toBeGreaterThan(5)
  }
  const hub = (extra: object) => ({ mode: 'notify', run: null, ...extra })
  await press(hub({ checked: checked([], { checked_at: NOW }) }))
  expect(await status(page)).toBe('Vocorum is up to date\nChecked just now.')
  await press({ error: 'The release server did not answer.' }, 502)
  // It could not check: the pill floats over the page, which stays as it was.
  await pill(page, "Couldn't check for updates").waitFor()
  await actionsAre(page, ['Check now'])
  await press({ error: 'The release server did not answer.' }, 502)
  await press(hub({ checked: checked([], { checked_at: NOW }) }))
  await actionsAre(page, ['Check now'])
  // What it finds goes in at once, and the button keeps its words.
  await press(hub({ checked: checked(MIXED) }))
  expect(await status(page)).toMatch(/^Updating Vocorum\n/)
  await actionsAre(page, ['Check now'])
  await page.context().close()
}, 60_000)

// Whatever the card says, its button stands in one place: beside the heading and the first line under it. The heading is one
// line down to the narrowest window; the words under it wrap.
const LONG = 'The hub has changes of its own that an update would lose. Keep them or take them back there, then check again.'
for (const [name, width] of inTurn([['a computer', 0], ['a phone', 393], ['a window 320 wide', 320]] as const, 1)) check(`the button of the card stands in one place in every state on ${name}`, async () => {
  const page = await open({ checked: checked([]) }, { devices, phone: width > 0, motion: true })
  if (width) await page.setViewportSize({ width, height: 852 })
  await actionsAre(page, ['Check now'])
  const say = (update: object) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent('vocorum-hub-update', { detail })) }, { mode: 'notify', run: null, ...update })
  const card = () => page.locator('.updates-page .settings-item').first().evaluate((row) => {
    const button = row.querySelector('.button')!, words = row.querySelector('.settings-item-text')!, heading = row.querySelector('.settings-label [role=status]')!, note = row.querySelector('.settings-item-note')!
    const lines = (el: Element) => {
      const text = document.createRange(), found = new Set<number>()
      for (const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); all.nextNode(); ) {
        text.selectNodeContents(all.currentNode)
        for (const r of text.getClientRects()) if (r.width > 1) found.add(Math.round(r.top))
      }
      return found.size
    }
    const at = button.getBoundingClientRect(), of = row.getBoundingClientRect(), first = heading.getBoundingClientRect(), under = note.getBoundingClientRect(), style = getComputedStyle(button)
    return {
      place: [at.top - of.top, of.right - at.right, at.height, at.left - words.getBoundingClientRect().right].map((n) => Math.round(n * 2) / 2), width: at.width, type: [style.fontSize, style.borderRadius],
      heading: [lines(heading), heading.scrollWidth <= heading.parentElement!.clientWidth], lines: lines(note),
      // The middle of the heading and the line under it.
      off: lines(note) ? Math.round((at.top + at.bottom) / 2 - (first.top + under.top + 18) / 2) : 0,
    }
  })
  const seen: Record<string, Awaited<ReturnType<typeof card>>> = {}
  for (const [state, update, says] of [
    ['up to date', { checked: checked([]) }, 'Vocorum is up to date'],
    ['offered', { checked: checked() }, 'Update available'],
    ['installs by itself', { mode: 'auto', kept_until: NOW + 100 * 60_000, checked: checked() }, 'Update available'],
    ['failed', { checked: checked(MIXED, { target: 'b'.repeat(40) }), run: run('failed', 'restart', 'The new version did not start: a file it needs is held open by another program.') }, 'Update unsuccessful'],
    ['blocked', { checked: checked(MIXED, { blocked: LONG }) }, 'Update blocked'],
    ['not known yet', { checked: null }, 'Not checked yet'],
    ['under way', { checked: checked(), run: run('running', 'build') }, 'Updating Vocorum'],
  ] as const) {
    await say(update)
    await expect.poll(() => status(page), { message: state }).toContain(says)
    await page.waitForTimeout(700)
    seen[state] = await card()
  }
  // It keeps its width while its ring turns.
  await say({ checked: checked([]) })
  await actionsAre(page, ['Check now'])
  await page.waitForTimeout(1100)
  const before = await card()
  await page.route('**/client/hub/update/check', () => {})
  await button(page).click()
  await expect.poll(() => status(page)).toContain('Checking for updates')
  await page.waitForTimeout(400)
  seen['checking'] = await card()
  expect(seen['checking'].width).toBe(before.width)
  const one = seen['up to date']!
  expect(one.place).toEqual([width ? 16 : 19, width ? 16 : 0, 32, 12])
  for (const [state, now] of Object.entries(seen)) expect([state, now.place, now.type, now.heading, now.off]).toEqual([state, one.place, ['14px', '8px'], [1, true], 0])
  expect(Math.max(...Object.values(seen).map((s) => s.lines))).toBeGreaterThanOrEqual(width ? 3 : 1)
  await page.context().close()
}, 60_000)
