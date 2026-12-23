// The app is an app, not a document: on a phone no page of it is wider than the screen, and none
// can be pinched larger or smaller. Seen on an iPhone: an edition's page shrunk to two thirds of
// the screen under two fingers, its header up in the status bar and empty ground right and below.
// Every page is walked at two phone sizes, as a browser and as the iPhone app, and on each: the document is as wide as the screen and
// no wider; nothing that is drawn crosses a side of the screen; a screen-wide strip must scroll
// independently of the page; wherever two fingers could land, the page's zoom is refused (touch-action, up
// to the root); and a real spread of two fingers leaves the scale at 1. What zooms does it itself
// (pinch.ts: the picture viewer), and what scrolls sideways on purpose still does.
// Needs `pnpm build:web` and a Playwright Chromium (fold-kit.ts).

import { openDashboardTab } from './dashboard-tab.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, ready, startFold, webDir, type Fold, engine } from './fold-kit.ts'
import { waitFor, NO_CHAT } from './helpers.ts'
import { measure } from './page-fit.ts'

const kit = fs.existsSync(path.join(webDir, 'workspace-kit/manifest.json')) && fs.existsSync(path.join(webDir, 'workspace-kit/v2/briefing.js'))
const PHONES = [{ width: 390, height: 844 }, { width: 440, height: 956 }]
// A window on a phone is a browser's, or the iPhone app's (fold-kit.ts: there the keyboard lies over
// the page, html[data-kb-overlay], and the message box carries a transform even at rest).
const MODES = ['a browser', 'the app'] as const
type Mode = (typeof MODES)[number]
let f: Fold
let work: ThreadChannel
let wide: ThreadChannel

const NOW = new Date().toISOString()
const unit = (name: string, threads: string[]) => ({ unit: `${name}.service`, kind: 'service', description: `${name}: a service with a description long enough to be cut on a phone`, status: 'running', sub: 'running', pid: 41, since: NOW, restarts: 0, enabled: true, transient: false, version: null, next: null, threads, timer: null, runs: null })
const routine = (id: string, prompt: string, thread: string) => ({ id, prompt, schedule: '30 6 * * * (UTC)', channel_id: f.demo.kimaki.id, thread_id: thread, agent: 'build', model: 'model-large', next_run: new Date(Date.now() + 3_600_000).toISOString(), status: 'planned' })
const sample = () => fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/sample.html'), 'utf8')
const briefing = {
  id: 'briefing',
  title: 'Where things stand',
  subtitle: 'Answer, change or skip each item, then send once.',
  stats: [{ value: '52', label: 'changes since the last release' }, { value: '13 / 13', label: 'messages handed over' }],
  sections: [{ title: 'Needs you', items: [{ id: 'pick', title: '1. Tonight or at the next restart?', badge: 'your pick', text: ['An agent out of credit stops at once and shows Resume.'], choices: [{ label: 'Add it tonight', primary: true }, { label: 'Keep tonight as picked' }] }] }],
}
const put = (id: string, body: string, headers: Record<string, string>) =>
  fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, ...headers }, body }).then(async (r) => {
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  })

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  // A chat with what runs wide on purpose: a line of code longer than any phone, and a table.
  wide = await f.demo.kimaki.threads.create({ name: 'A thread with a very long name that has to be cut short in a phone header somewhere' })
  await wide.send(['The command, on one line:', '```sh', `rsync --archive --compress --partial --progress --exclude node_modules --exclude dist ${'./a/very/long/path/'.repeat(6)} backup:/srv/copies/`, '```', '| Step | When | Who | Where | Why |', '| --- | --- | --- | --- | --- |', '| canary | Monday morning | the release agent | the first machine | to see it start |', '', `An address nobody breaks: https://example.com/${'segment-'.repeat(24)}end`, `<@${f.owner}> shall I run it tonight, or wait for the weekend when nothing else is going on?`].join('\n'))
  for (let i = 0; i < 14; i++) await wide.send(`Line ${i + 1} of the run, so that the chat is longer than a screen.`)
  if (kit) {
    work = await f.demo.kimaki.threads.create({ name: 'Ship the importer' })
    await work.send('Building the deploy dashboard.')
    await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
    await put('rollout-notes', ['# Rollout notes', '', '| Step | When |', '| --- | --- |', '| canary | Monday |'].join('\n'), { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Rollout notes') })
    await put('deploy-dash', sample(), { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploy dashboard'), 'x-ws-show': '1' })
    await work.send('The dashboard is in the Workspace.')
    await put('status', JSON.stringify(briefing), { 'content-type': 'application/json', 'x-ws-kind': 'briefing', 'x-ws-show': '1' })
    await work.send('Your Briefing is in the Workspace.')
    await f.hub.sessions.recompute(work.id)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })


const sessions = new WeakMap<Page, CDPSession>()
async function touch(p: Page, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Array<[number, number]>) {
  if (!sessions.has(p)) sessions.set(p, await p.context().newCDPSession(p))
  await sessions.get(p)!.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })) })
}
// The page as a browser sees it that does not take its word on zooming (a phone's browser tab
// keeps its pinch whatever the viewport line says): what refuses the zoom then is the root alone.
const zoomable = (p: Page) => p.evaluate(() => {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!
  meta.content = meta.content.split(',').map((s) => s.trim()).filter((s) => !/^(maximum-scale|user-scalable)=/.test(s)).join(', ')
})
// A sheet can be visible during its entry delay. Wait for finite motion
// (including new animations) and two stable frames, ignoring looping spinners.
const painted = (p: Page) => p.evaluate(async () => {
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const viewport = visualViewport!
  for (let last = '', still = 0; still < 2;) {
    await frame()
    await document.fonts.ready
    const moving = document.getAnimations().some(a => (a.pending || a.playState === 'running') &&
      a.playbackRate !== 0 && Number.isFinite(a.effect?.getComputedTiming().endTime as number))
    const layers = document.querySelectorAll('.sheet, [role="dialog"], .side-panel, .workspace-pop, .inbox-panel')
    const at = JSON.stringify([viewport.scale, viewport.width, document.documentElement.scrollWidth,
      document.body.scrollWidth, ...Array.from(layers, el => el.getBoundingClientRect())])
    still = !moving && at === last ? still + 1 : 0
    last = at
  }
  return viewport.scale
})
// Two fingers come down in the middle of the screen and move apart: the scale the page is at after.
async function spread(p: Page) {
  const { width, height } = p.viewportSize()!
  const cx = width / 2, cy = height / 2
  await touch(p, 'touchStart', [[cx - 30, cy], [cx + 30, cy]])
  await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  for (let i = 1; i <= 6; i++) await touch(p, 'touchMove', [[cx - 30 - i * 15, cy], [cx + 30 + i * 15, cy]])
  await touch(p, 'touchEnd', [])
  // Allow the compositor to apply the gesture. The unprotected root below
  // must actually magnify with this exact sequence in both app and browser.
  const scale = await painted(p)
  // A page that did zoom is put back, so the next page is measured as it is.
  if (scale !== 1) await sessions.get(p)!.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
  return scale
}

const search = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  const field = p.getByRole('textbox', { name: 'Search messages' })
  await field.waitFor()
  await field.fill('run')
  await field.press('Enter')
  await p.locator('.result').first().waitFor()
}

// Messages and its count make the search tabs wider than either phone. Swipe the actual row both
// ways: the field and results stay put even with the finger down, and every tab comes within reach.
async function checkSearchTabs(p: Page, width: number) {
  const row = p.getByRole('tablist', { name: 'Search in' })
  const { y, end } = await row.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { y: r.top + r.height / 2, end: el.scrollWidth - el.clientWidth }
  })
  expect(end).toBeGreaterThan(0)
  const left = () => row.evaluate((el) => el.scrollLeft)
  expect(await left()).toBe(0)
  const page = () => p.evaluate(() => {
    const v = visualViewport!
    return {
      widths: [innerWidth, v.width, document.documentElement.scrollWidth, document.body.scrollWidth],
      offsets: [scrollX, v.offsetLeft, document.documentElement.scrollLeft, document.body.scrollLeft],
      scale: v.scale,
      panel: ['.search-panel', '.search-page-field', '.search-line', '.search-body'].map((selector) => {
        const el = document.querySelector(selector)!
        return [el.getBoundingClientRect().left, el.scrollLeft]
      }),
    }
  })
  const fixed = await page()
  expect(fixed).toMatchObject({ widths: [width, width, width, width], offsets: [0, 0, 0, 0], scale: 1 })
  const reachable = () => row.getByRole('tab').evaluateAll((tabs) => tabs.flatMap((tab, i) => {
    const r = tab.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return r.left >= 0 && r.right <= innerWidth && tab.contains(hit) ? [i] : []
  }))
  const seen = new Set(await reachable())
  for (const [direction, target, name] of [[-1, end, 'Members'], [1, 0, /^Messages \(\d+\)$/]] as const) {
    const x = direction < 0 ? width - 48 : 48
    await touch(p, 'touchStart', [[x, y]])
    for (let i = 1; i <= 8; i++) await touch(p, 'touchMove', [[x + direction * i * 24, y]])
    await expect.poll(left).toBe(target)
    expect(await page()).toEqual(fixed)
    await touch(p, 'touchEnd', [])
    expect(await left()).toBe(target)
    expect(await page()).toEqual(fixed)
    for (const i of await reachable()) seen.add(i)
    // A locator tap can scroll the target into view itself. Tap where the finger actually sees it.
    const tab = row.getByRole('tab', { name })
    const box = (await tab.boundingBox())!
    await p.touchscreen.tap(box.x + box.width / 2, y)
    await expect.poll(() => tab.getAttribute('aria-selected')).toBe('true')
  }
  expect(seen.size).toBe(await row.getByRole('tab').count())
}

const list = async (p: Page) => {
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar.open').waitFor()
}
const settings = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .chat-title').waitFor()
  await list(p)
  await p.locator('.user-panel-me').tap()
  await p.locator('.profile-dock button').tap()
  await p.locator('.settings-phone-list').waitFor()
}
const section = (label: string | RegExp) => async (p: Page) => {
  await settings(p)
  await p.locator('.settings-phone-row', { hasText: label }).first().tap()
  await p.getByRole('button', { name: 'Back', exact: true }).waitFor()
}
const drawer = (button: string, title: string) => async (p: Page) => {
  await f.go(p, `#/c/${wide.id}`)
  await p.locator('.chat-header .chat-title').waitFor()
  await list(p)
  await p.locator(`.user-panel ${button}`).tap()
  await p.locator('.side-panel .panel-title', { hasText: title }).waitFor()
}
const dashboard = (tab: 'Services' | 'Scheduled') => async (p: Page) => {
  await f.go(p, `#/c/${wide.id}`)
  await list(p)
  await openDashboardTab(p, tab, true)
}
const inFrame = (p: Page) => p.frameLocator('.wsp-frame')
// A page an agent published, full screen, in a browser and as the app (the kit stands in for the app's
// own scheme for pages).
const published = (card: string, ready: (p: Page) => Promise<unknown>) => async (p: Page) => {
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.message', { hasText: 'Your Briefing is in the Workspace' }).waitFor()
  await p.locator('.message .ws-card', { hasText: card }).last().getByRole('button', { name: 'Open', exact: true }).tap()
  await ready(p)
  await p.locator('.workspace-pop').getByRole('button', { name: 'Full screen' }).click()
}

// Every page of the app on a phone, each from its own address or its own way in.
const PAGES: Array<[name: string, open: (p: Page, mode: Mode) => Promise<unknown>, needsKit?: boolean]> = [
  ['a chat', async (p) => { await f.go(p, `#/c/${wide.id}`); await p.locator('.message pre').first().waitFor() }],
  ['a channel', async (p) => { await f.go(p, `#/c/${f.demo.kimaki.id}`); await p.locator('.app > .chat .composer textarea').waitFor() }],
  ['the channel list', async (p) => { await f.go(p, `#/c/${f.demo.kimaki.id}`); await p.locator('.chat-header .chat-title').waitFor(); await list(p) }],
  ['the Terminal', async (p) => { await f.go(p, NO_CHAT); await p.locator('.chat.terminal-page .chat-title').waitFor() }],
  // A phone's Inbox is Discord's Notifications page (19 Dec): the Mentions address opens it too.
  ['Mentions', async (p) => { await f.go(p, '#/inbox'); await p.locator('.inbox-panel .notif').first().waitFor() }],
  ['the inbox', drawer('.inbox-button', 'Notifications')],
  ['Services', dashboard('Services')],
  ['Scheduled', dashboard('Scheduled')],
  ["a thread's Workspace", async (p) => {
    await f.go(p, `#/c/${work.id}`)
    await p.locator('.message', { hasText: 'Your Briefing is in the Workspace' }).waitFor()
    await p.locator('.app > .chat .chat-header .chat-title').click()
    await p.getByRole('button', { name: 'More options' }).click()
    await p.locator('.sheet-item', { hasText: /^Workspace/ }).click()
    await p.locator('.workspace-pop').waitFor()
  }, true],
  ['a Workspace page', published('Deploy dashboard', (p) => inFrame(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()), true],
  ['a Briefing', published('Where things stand', (p) => inFrame(p).locator('.vk-brief-item[data-item="pick"]').waitFor()), true],
  ['Settings', settings],
  ['Settings: Appearance', section('Appearance')],
  ['Settings: Notifications', section('Notifications')],
  ['Settings: My Account', section('My Account')],
  ["a channel's page", async (p) => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.sheet.panel-sheet > .channel-panel').waitFor()
  }],
  ['search', search],
]

async function phone(size: { width: number; height: number }, mode: Mode) {
  const p = await f.page(size, {}, { touch: true, ios: mode === 'the app' })
  await p.route('**/kit/**', (r) => r.continue())
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [unit('web-api', [wide.id]), unit('price-feed', [])] } }))
  await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [routine('r1', 'Daily price check: read tasks/price-check.md and follow it. Post only what changed since the last run.', wide.id)] }] } }))
  return p
}

// A page as the app runs it only once the app has said what it can do.
const settled = (p: Page, mode: Mode) => (mode === 'the app' ? p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset) : null)

for (const size of PHONES) for (const mode of MODES) {
  test.skipIf(!behaviour)(`${size.width}pt, ${mode}: no page is wider than the screen, and none zooms under two fingers`, async () => {
    const p = await phone(size, mode)
    // Every page is walked before any is judged, so one run names all that fail.
    const wrong: string[] = []
    let walked = 0
    for (const [name, open, needsKit] of PAGES) {
      if (needsKit && !kit) continue
      // Each page from a fresh start: the stack of chats gone through (kept for the tab) would make Back mean another page.
      await p.evaluate(() => { try { sessionStorage.clear() } catch { /* no page yet */ } })
      await p.goto('about:blank')
      await open(p, mode)
      await settled(p, mode)
      await zoomable(p)
      await painted(p)
      const seen = await measure(p)
      if (seen.html !== size.width || seen.body !== size.width) wrong.push(`${name}: the document is ${seen.html} wide (its body ${seen.body}) on a ${seen.screen}pt screen`)
      for (const el of seen.out) wrong.push(`${name}: crosses a side of the screen: ${el}`)
      for (const el of seen.sideways) wrong.push(`${name}: slides sideways: ${el}`)
      if (seen.pinchable.length) wrong.push(`${name}: two fingers would zoom the page from: ${seen.pinchable.join(', ')}`)
      // Two real fingers are a CDP touch, which only Chromium has; WebKit still checks every width and the pinch-zoom rules above.
      const scale = engine === 'chromium' ? await spread(p) : 1
      if (scale !== 1) wrong.push(`${name}: two fingers zoomed the page to ${scale.toFixed(2)}`)
      walked++
    }
    expect(wrong).toEqual([])
    expect(walked).toBe(kit ? PAGES.length : PAGES.filter(([, , needsKit]) => !needsKit).length)
    await p.context().close()
  }, 240_000)

  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!behaviour || engine !== 'chromium')(`${size.width}pt, ${mode}: one finger reaches every search tab without moving or zooming the page`, async () => {
    const p = await phone(size, mode)
    try {
      await search(p)
      await settled(p, mode)
      await zoomable(p)
      // Search has come to rest: it is a page that slides in.
      await painted(p)
      await checkSearchTabs(p, size.width)
    } finally { await p.context().close() }
  }, 60_000)
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
for (const mode of MODES) test.skipIf(!behaviour || engine !== 'chromium')(`${mode}: the root refuses the zoom by itself, and one finger still scrolls: a chat up and down, a strip sideways`, async () => {
  const p = await phone(PHONES[0]!, mode)
  await f.go(p, `#/c/${wide.id}`)
  await p.locator('.message pre').first().waitFor()
  await settled(p, mode)
  // The page says it is not one to zoom, for the shells that ask the page (an app's web view).
  const viewport = () => p.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content.split(',').map((s) => s.trim()))
  expect(await viewport()).toEqual(expect.arrayContaining(['width=device-width', 'initial-scale=1', 'maximum-scale=1', 'user-scalable=no', 'viewport-fit=cover']))
  // A browser that does not take the page's word (a phone's browser tab) is refused by the root's
  // touch-action alone: with the page declared zoomable again, two fingers still change nothing.
  expect(await p.evaluate(() => getComputedStyle(document.documentElement).touchAction.split(' ').sort())).toEqual(['pan-x', 'pan-y'])
  await zoomable(p)
  await painted(p)
  expect(await spread(p)).toBe(1)
  // One finger up the chat scrolls it.
  const top = () => p.locator('.app > .chat .messages').evaluate((el) => el.scrollTop)
  const from = await top()
  await touch(p, 'touchStart', [[195, 300]])
  for (let i = 1; i <= 8; i++) await touch(p, 'touchMove', [[195, 300 + i * 25]])
  await touch(p, 'touchEnd', [])
  await expect.poll(top).toBeLessThan(from - 50)
  // One finger along a strip that scrolls sideways (as a wide table or a row of tabs does) scrolls
  // the strip, not the page.
  await f.go(p, NO_CHAT)
  const page = p.locator('.chat.terminal-page')
  await page.waitFor()
  await settled(p, mode)
  await zoomable(p)
  await page.evaluate((el) => {
    const strip = document.createElement('div')
    strip.className = 'strip'
    strip.style.cssText = 'overflow-x:auto;height:60px'
    strip.innerHTML = '<div style="width:300vw;height:60px"></div>'
    el.prepend(strip)
  })
  await painted(p)
  const strip = page.locator('> .strip')
  const box = (await strip.boundingBox())!
  const y = box.y + box.height / 2
  await touch(p, 'touchStart', [[box.x + box.width - 30, y]])
  for (let i = 1; i <= 8; i++) await touch(p, 'touchMove', [[box.x + box.width - 30 - i * 20, y]])
  await touch(p, 'touchEnd', [])
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(50)
  expect(await p.evaluate(() => [document.documentElement.scrollLeft, document.body.scrollLeft, visualViewport!.scale])).toEqual([0, 0, 1])
  // The check itself: with the root's refusal taken away, the same two fingers do zoom the page.
  await p.evaluate(() => { document.documentElement.style.touchAction = 'auto' })
  await painted(p)
  expect(await spread(p)).toBeGreaterThan(1.5)
  await p.context().close()
}, 90_000)

for (const mode of MODES) test.skipIf(!behaviour)(`${mode}: what is put past the side of the screen never widens the document: there is no smaller scale to shrink to`, async () => {
  const p = await phone(PHONES[1]!, mode)
  await f.go(p, `#/c/${wide.id}`)
  await p.locator('.message pre').first().waitFor()
  await settled(p, mode)
  // As a popover placed before it is measured, or a mark hung off a row: boxes laid outside the
  // screen, in the app and beside it (where the layers go), and a wide one in the chat itself.
  await p.evaluate(() => {
    for (const [host, css] of [['.app', 'position:absolute;left:150vw;top:40px;width:240px;height:40px'], ['body', 'position:absolute;left:120vw;top:80px;width:240px;height:40px'], ['.app > .chat .messages', 'width:300vw;height:8px']] as const) {
      const stray = document.createElement('div')
      stray.className = 'stray'
      stray.style.cssText = css
      document.querySelector(host)!.append(stray)
    }
  })
  await painted(p)
  expect(await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight, visualViewport!.scale, visualViewport!.width])).toEqual([440, 956, 1, 440])
  await p.context().close()
}, 60_000)
