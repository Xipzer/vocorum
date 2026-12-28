// Phone sheets under a finger, in headless Chromium with touch: a sheet taller than the screen
// scrolls to its last row, and a pull down from its top still closes it.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { startTestHub, visit } from './helpers.ts'
import { initHub } from '../src/config.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone(viewport: { width: number; height: number }, reducedMotion: 'reduce' | 'no-preference' = 'reduce', { channel = demo.thread.id, insets }: { channel?: string; insets?: { top: number; bottom: number } } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 3, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion })
  const page = await context.newPage()
  if (process.env['ART_DARK']) await page.addInitScript(() => localStorage.setItem('theme', 'dark'))
  page.setDefaultTimeout(10_000)
  // An iPhone's status bar and home indicator, as the app's web view reports them.
  if (insets) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { ...insets, topMax: insets.top, bottomMax: insets.bottom } })
  await visit(page, `${origin}/#/c/${channel}`)
  await page.locator('.messages .message').last().waitFor()
  return { page, cdp: await context.newCDPSession(page) }
}
test.skipIf(!ready)('X080: the first hold shows all six reactions even while their images are in flight', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'no-preference')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    await page.route('**/emoji/twemoji-17/**', async route => { await gate; await route.continue() })
    await hold(page, cdp)
    const tiles = page.locator('.sheet-lead .sheet-quick:not(.add)')
    const positions = () => tiles.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))
    const before = await positions()
    expect(before).toHaveLength(6)
    if (process.env['ART_SHOTS']) await page.screenshot({ path: `${process.env['ART_SHOTS']}/hold.png` })
    expect(await tiles.evaluateAll(els => els.filter(el => !(el as HTMLElement).innerText && !el.querySelector('img')?.naturalWidth).length)).toBe(0)
    release()
    await expect.poll(() => tiles.evaluateAll(els => els.every(el => el.querySelector('img')?.naturalWidth && !(el as HTMLElement).innerText))).toBe(true)
    expect(await positions()).toEqual(before)
  } finally { release(); await page.context().close() }
}, 30_000)

// A finger held on the last message until its sheet opens.
async function hold(page: Page, cdp: CDPSession, opens = '.sheet-layer.phone .sheet') {
  const b = (await page.locator('.messages .message').last().boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 16 }] })
  await page.locator(opens).waitFor()
  await page.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(500)
}
async function drag(page: Page, cdp: CDPSession, x: number, from: number, to: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + ((to - from) * i) / 12 }] })
    await page.waitForTimeout(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(400)
}

test.skipIf(!ready)('a phone: a finger that moves while it is held on a message opens no sheet, however slowly it moves', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'no-preference')
  const b = (await page.locator('.messages .message').last().boundingBox())!
  const y = b.y + 16
  // A slow swipe back, a real finger (pointer events and touch events both): 0.9 s from the left
  // edge to the middle, far longer than the hold.
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 24, y }] })
  for (let i = 1; i <= 30; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 24 + i * 6, y }] })
    await page.waitForTimeout(30)
  }
  expect(await page.locator('.sheet-layer').count()).toBe(0)
  // The chat has followed the finger instead.
  expect((await page.locator('.app > .chat').boundingBox())!.x).toBeGreaterThan(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(700)
  expect(await page.locator('.sheet-layer').count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: a message sheet taller than the screen scrolls to Delete under a finger', async () => {
  const { page, cdp } = await phone({ width: 320, height: 568 })
  await hold(page, cdp)
  const sheet = page.locator('.sheet-layer.phone .sheet')
  const size = await sheet.evaluate((el) => ({ client: el.clientHeight, content: el.scrollHeight }))
  expect(size.content).toBeGreaterThan(size.client + 100)
  // Up over the rows: the sheet scrolls, and stays open.
  for (let i = 0; i < 3; i++) await drag(page, cdp, 160, 500, 150)
  expect(await sheet.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  const del = (await page.locator('.sheet-item', { hasText: 'Delete' }).boundingBox())!
  expect(del.y + del.height).toBeLessThanOrEqual(568)
  expect(await page.locator('.sheet-layer').count()).toBe(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: a pull down from the sheet\'s handle and from its top closes it', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  for (const start of ['.grab', '.sheet-double-tap']) {
    await hold(page, cdp)
    const at = (await page.locator(`.sheet-layer.phone ${start}`).boundingBox())!
    await drag(page, cdp, at.x + at.width / 2, at.y + at.height / 2, at.y + 260)
    await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  }
  await page.context().close()
}, 60_000)

// Each frame of a closing sheet, from the page's own clock: where its top stands and how dark
// the backdrop still is (the layer's ::before: its black at 80%, times how far it has faded),
// until the layer is gone. `frames` are all of them; `leaving` those from the moment the sheet
// set off (Back takes a moment to arrive), timed from then, as is `gone`, the first frame without it.
const closing = (page: Page, start: string) => page.evaluate((start) => new Promise<{ frames: Array<{ t: number; top: number; dim: number }>; leaving: Array<{ t: number; top: number; dim: number }>; gone: number }>((done) => {
  const frames: Array<{ t: number; top: number; dim: number }> = []
  const leaving: Array<{ t: number; top: number; dim: number }> = []
  const t0 = performance.now()
  const first = document.querySelector<HTMLElement>('.sheet-layer')!
  let began = 0
  new MutationObserver(() => { if (!began && first.dataset['leaving'] !== undefined) began = performance.now() }).observe(first, { attributes: true, attributeFilter: ['data-leaving'] })
  const tick = () => {
    const layer = document.querySelector('.sheet-layer')
    const now = performance.now()
    if (!layer) return done({ frames, leaving, gone: now - (began || t0) })
    const dim = getComputedStyle(layer, '::before')
    const at = { top: layer.querySelector('.sheet')!.getBoundingClientRect().top, dim: Number(dim.opacity) * Number(dim.backgroundColor.match(/[\d.]+(?=\))/)?.[0] ?? 1) }
    frames.push({ t: now - t0, ...at })
    if (began) leaving.push({ t: now - began, ...at })
    requestAnimationFrame(tick)
  }
  if (start === 'back') history.back()
  else {
    // A finger on the dim: the sheet goes as it lifts.
    document.querySelector('.sheet-layer')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }))
  }
  requestAnimationFrame(tick)
}), start)

test.skipIf(!ready)('a phone: a sheet slides back down as the backdrop clears, closed by a tap outside or by Back', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'no-preference')
  for (const start of ['tap', 'back']) {
    await hold(page, cdp)
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    const open = await page.locator('.sheet-layer .sheet').evaluate((el) => el.getBoundingClientRect().top)
    const { leaving: frames, gone } = await closing(page, start)
    // Still on screen for its 160 ms (--popsheet-out), moving down all the way, the backdrop
    // lighter as it goes. The close is timed by the first frame without the sheet: the last frame
    // with it can come well before that on a busy machine (a frame or two not drawn).
    expect(gone, start).toBeGreaterThanOrEqual(155)
    expect(frames.length, start).toBeGreaterThan(2)
    const last = frames.at(-1)!
    expect(last.top, start).toBeGreaterThan(open)
    expect(last.dim, start).toBeLessThan(frames[0]!.dim)
    expect(last.dim, start).toBeLessThan(0.8)
    // By 200 ms it is most of the way down.
    if (last.t >= 200) expect(last.top, start).toBeGreaterThan(open + (844 - open) * 0.8)
    // Down only while it is on the screen: at its end the curve passes the foot and comes back
    // to it, as Discord's does, below the screen.
    for (let i = 1; i < frames.length; i++) {
      if (frames[i - 1]!.top < 844) expect(Math.min(frames[i]!.top, 844), start).toBeGreaterThanOrEqual(frames[i - 1]!.top)
      expect(frames[i]!.dim, start).toBeLessThanOrEqual(frames[i - 1]!.dim)
    }
  }
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone with reduced motion: a sheet closes at once', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  await hold(page, cdp)
  const { frames } = await closing(page, 'tap')
  expect(frames.length).toBeLessThanOrEqual(2)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the image viewer keeps its bar below the status bar and has no arrows for a finger, all 44pt', async () => {
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const sent = await demo.website.send({ content: 'Two pictures', files: [new AttachmentBuilder(dot, { name: 'one.png' }), new AttachmentBuilder(dot, { name: 'two.png' })] })
  const { page } = await phone({ width: 390, height: 844 }, 'reduce', { channel: demo.website.id, insets: { top: 59, bottom: 34 } })
  await page.locator(`#m-${sent.id} img`).first().tap()
  const viewer = page.locator('.lightbox')
  await viewer.waitFor()
  const boxes = await viewer.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.lightbox-bar :is(button, a), .lightbox-nav')].filter((b) => b.getClientRects().length > 0).map((b) => { const r = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label') ?? b.innerText.trim(), top: r.top, bottom: r.bottom, w: r.width, h: r.height } }))
  expect(boxes.map((b) => b.name)).toEqual(['Close', 'Download', 'Image actions'])
  for (const b of boxes) {
    expect(b.top, b.name).toBeGreaterThanOrEqual(59)
    expect(b.bottom, b.name).toBeLessThanOrEqual(844 - 34)
    expect(Math.min(b.w, b.h), b.name).toBeGreaterThanOrEqual(44)
  }
  // The picture stays between the bar and its author.
  const stage = (await page.locator('.lightbox-stage').boundingBox())!
  expect(stage.y).toBeGreaterThanOrEqual(59 + 56)
  expect(stage.y + stage.height).toBeLessThanOrEqual(844 - 34 - 84 + 0.5)
  await page.context().close()
}, 60_000)

// Rows of what a long press opens, by height, on a touch screen wider than a phone: there it is
// the phone's sheet as a centred card (tests/ipad-press-sheet.browser.test.ts); a mouse has its menu.
async function menuRows(viewport: { width: number; height: number }, touch: boolean) {
  const context = await browser.newContext({ viewport, ...(touch && { deviceScaleFactor: 2, hasTouch: true, isMobile: true }), serviceWorkers: 'block', reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const message = page.locator('.messages .message').last()
  await message.waitFor()
  if (touch) await hold(page, await context.newCDPSession(page), '.sheet-layer .sheet')
  else await message.click({ button: 'right' })
  await page.locator(touch ? '.sheet-layer.phone.tablet .sheet-item' : '.sheet-layer:not(.phone) .sheet-item').first().waitFor()
  const rows = await page.locator('.sheet-layer .sheet-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
  await context.close()
  return rows
}

test.skipIf(!ready)('an iPad, upright and on its side: the message sheet a long press opens has 44pt rows; a mouse keeps the desktop rows', async () => {
  for (const viewport of [{ width: 820, height: 1180 }, { width: 1180, height: 820 }]) {
    const rows = await menuRows(viewport, true)
    expect(rows.length).toBeGreaterThan(5)
    expect(Math.min(...rows), `${viewport.width}`).toBeGreaterThanOrEqual(44)
  }
  const desk = await menuRows({ width: 1180, height: 820 }, false)
  expect(Math.max(...desk)).toBeLessThan(40)
}, 90_000)

test.skipIf(!ready)('a phone: the emoji picker opens on its grid without raising the keyboard, and no sheet is ringed as a whole', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  await hold(page, cdp)
  await page.locator('.sheet-layer.phone .sheet-quick.add').tap()
  const picker = page.locator('.emoji-picker')
  await picker.locator('.emoji-cell').first().waitFor()
  const state = () => page.evaluate(() => { const a = document.activeElement as HTMLElement; return { tag: a.tagName, sheet: a.classList.contains('sheet'), outline: getComputedStyle(a).outlineStyle } })
  expect(await state()).toEqual({ tag: 'DIV', sheet: true, outline: 'none' })
  // A tap on the search field is what raises the keyboard.
  await picker.getByLabel('Search emoji').tap()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search emoji')
  await picker.locator('.emoji-cell').first().tap()
  await picker.waitFor({ state: 'detached' })
  // The reaction it added, held: its list opens with no ring round the sheet.
  const pill = page.locator('.messages .message').last().locator('.reaction:not(.add)').first()
  await pill.waitFor()
  // The rows make its room in one move: taken hold of where it comes to stand.
  await page.locator('.messages').first().evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  const b = (await pill.boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await page.locator('.sheet.reactions-sheet').waitFor()
  await page.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(300)
  expect(await state()).toMatchObject({ sheet: true, outline: 'none' })
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: a reaction just put on, held before the hub has answered, opens its list, and the name comes with the answer', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  const last = page.locator('.messages .message').last()
  let answer = () => {}
  const said = new Promise<void>((done) => { answer = done })
  await page.route('**/reactions/**', async (route) => { if (route.request().method() === 'PUT') await said; await route.continue() })
  const had = await last.locator('.reaction:not(.add)').count()
  await hold(page, cdp)
  await page.locator('.sheet-layer.phone .sheet-quick:not(.add)').nth(1).tap()
  await expect.poll(() => last.locator('.reaction:not(.add)').count()).toBe(had + 1)
  await page.locator('.messages').first().evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  const b = (await last.locator('.reaction:not(.add)').last().boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  const sheet = page.locator('.sheet.reactions-sheet')
  await sheet.waitFor()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  expect(await sheet.locator('.reactions-tab').count()).toBe(had + 1)
  expect(await sheet.locator('.reactions-tab.on .num').innerText()).toBe('1')
  answer()
  await sheet.locator('.reactions-name').first().waitFor()
  expect(await sheet.locator('.reactions-tab').count()).toBe(had + 1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the reactions sheet\'s emoji tabs take a finger\'s 44pt, edge to edge, and look as before', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  const last = page.locator('.messages .message').last()
  const id = (await last.getAttribute('id'))!.slice(2)
  for (const e of ['👍', '🎉', '👀']) await page.evaluate(([c, m, e]) => fetch(`/client/channels/${c}/messages/${m}/reactions/${encodeURIComponent(e!)}`, { method: 'PUT' }), [demo.thread.id, id, e])
  const pill = last.locator('.reaction:not(.add)').first()
  await expect.poll(() => last.locator('.reaction:not(.add)').count()).toBeGreaterThanOrEqual(3)
  const b = (await pill.boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await page.locator('.sheet.reactions-sheet').waitFor()
  await page.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(300)
  const tabs = await page.locator('.reactions-tab').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(), a = getComputedStyle(el, '::after'); return { h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right, x: r.left + r.width / 2, hitH: r.height - 2 * parseFloat(getComputedStyle(el).borderTopWidth) - 2 * parseFloat(a.top) } }))
  for (const t of tabs) {
    expect(t.h).toBe(32)
    expect(t.hitH).toBeGreaterThanOrEqual(44)
    // Above and below the pill, a tap still picks that tab (the row's overlay scrollbar lies along its foot).
    for (const y of [t.top - 6, t.bottom + 4]) expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.reactions-tab') ? 'tab' : document.elementFromPoint(x!, y!)?.className, [t.x, y]), `${t.x},${y}`).toBe('tab')
  }
  // Between two pills, the tap goes to one of them.
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.reactions-tab') !== null, [tabs[0]!.right + 2, tabs[0]!.top + 16])).toBe(true)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the settings sliders\' marks never run into each other, from 320 to 440pt wide', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 440, height: 956 }]) {
    const { page } = await phone(viewport)
    await page.getByRole('button', { name: 'Channels' }).first().tap()
    await page.locator('.user-panel-me').tap()
    await page.locator('.profile-dock button').tap()
    await page.locator('.settings-phone-row', { hasText: 'Accessibility' }).tap()
    await page.locator('.settings-slider').first().waitFor()
    const rows = await page.locator('.settings-slider').evaluateAll((sliders) => sliders.map((s) => [...s.querySelectorAll('.settings-slider-mark > span')].map((m) => { const r = m.getBoundingClientRect(); return { text: (m as HTMLElement).innerText, left: r.left, right: r.right } })))
    for (const marks of rows) for (let i = 1; i < marks.length; i++) expect(marks[i]!.left - marks[i - 1]!.right, `${viewport.width}: ${marks[i - 1]!.text} to ${marks[i]!.text}`).toBeGreaterThanOrEqual(3)
    // The value read out keeps its unit.
    expect(await page.getByRole('slider', { name: 'Text size in chat' }).getAttribute('aria-valuetext')).toMatch(/px$/)
    await page.context().close()
  }
}, 60_000)

// An iPad's own profile is Discord's form card over the dimmed app (ipad-forms holds its place): a tap
// outside it puts it away, and his name opens it again.
test.skipIf(!ready)('an iPad: his own profile goes away on a tap outside it, and his name opens it again', async () => {
  const { page } = await phone({ width: 820, height: 1180 })
  const card = page.locator('.sheet-layer.form-card .self-sheet')
  await page.locator('.user-panel-me').tap()
  await card.waitFor()
  expect(await page.locator('.user-panel .menu-pop').count()).toBe(0)
  await page.touchscreen.tap(10, 300)
  await card.waitFor({ state: 'detached' })
  await page.locator('.user-panel-me').tap()
  await card.waitFor()
  await page.context().close()
})

test.skipIf(!ready)('a phone: tapping himself opens his profile as a sheet, as Discord does: status, custom status, settings', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  const sheet = page.locator('.sheet.self-sheet')
  await sheet.waitFor()
  expect(await page.locator('.user-panel .menu-pop').count()).toBe(0)
  // The whole height but the status bar's room, with the X on the banner.
  const box = (await sheet.boundingBox())!
  expect(Math.round(box.height)).toBeGreaterThan(844 - 60)
  // His status opens over it from its own word, and it says the new one after.
  const status = sheet.locator('button.profile-presence'), choices = page.locator('.sheet-layer .sheet', { hasText: 'Change Online Status' })
  for (const [now, next] of [['Online', 'Idle'], ['Idle', 'Online']] as const) {
    await expect.poll(() => status.innerText()).toBe(now)
    await status.tap()
    await choices.getByRole('menuitemradio', { name: next }).tap()
    await choices.waitFor({ state: 'detached' })
    await expect.poll(() => status.innerText()).toBe(next)
  }
  // What is his to set elsewhere is in Settings alone.
  for (const name of ['Add a Device', 'Log Out', 'Blurple']) expect(await sheet.getByText(name, { exact: true }).count()).toBe(0)
  await sheet.getByRole('button', { name: 'Close' }).tap()
  await sheet.waitFor({ state: 'detached' })
  // The custom status bubble opens its dialog; Settings in the bar opens settings.
  await page.locator('.user-panel-me').tap()
  await sheet.locator('.profile-bubble').tap()
  const words = page.getByRole('dialog', { name: 'Set Custom Status' })
  await words.waitFor()
  await page.keyboard.press('Escape')
  await words.waitFor({ state: 'detached' })
  // The dialog lay over his card and leads back to it.
  await sheet.locator('.profile-dock button').tap()
  await page.locator('.settings-phone-list').waitFor()
  await page.context().close()
})

test.skipIf(!ready)('a phone: a settings switch answers a finger within 44pt of it and looks the same', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.profile-dock button').tap()
  // Privacy's first switch: Appearance has none since the Workspace stopped being a column.
  await page.locator('.settings-phone-row', { hasText: 'Privacy' }).first().tap()
  const sw = page.getByRole('switch').first()
  await sw.waitFor()
  const b = (await sw.boundingBox())!
  expect([b.width, b.height]).toEqual([56, 28])
  const before = await sw.getAttribute('aria-checked')
  // 7pt above the switch: still the switch.
  await sw.scrollIntoViewIfNeeded()
  const c = (await sw.boundingBox())!
  await page.touchscreen.tap(c.x + c.width / 2, c.y - 7)
  await expect.poll(() => sw.getAttribute('aria-checked')).not.toBe(before)
  for (const [x, y] of [[c.x - 7, c.y + 14], [c.x + c.width + 7, c.y + 14], [c.x + 20, c.y + c.height + 7]]) expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.getAttribute('role'), [x, y])).toBe('switch')
  await page.context().close()
}, 60_000)

// A control's background at rest and pressed. Chromium marks a synthetic touch :active only
// some of the time, so the pressed state is forced through DevTools.
async function pressed(page: Page, cdp: CDPSession, sel: string) {
  const el = page.locator(sel).first()
  await el.scrollIntoViewIfNeeded()
  const bg = () => el.evaluate((e) => getComputedStyle(e).backgroundColor)
  const idle = await bg()
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  await el.evaluate((e) => e.setAttribute('data-press-probe', ''))
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-press-probe]' })
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] })
  const down = await bg()
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
  await el.evaluate((e) => e.removeAttribute('data-press-probe'))
  return { idle, down }
}

test.skipIf(!ready)('a phone: an emoji, a reaction and a settings choice show they are pressed under a finger', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  const last = page.locator('.messages .message').last()
  const id = (await last.getAttribute('id'))!.slice(2)
  await page.evaluate(([c, m]) => fetch(`/client/channels/${c}/messages/${m}/reactions/${encodeURIComponent('🚀')}`, { method: 'PUT' }), [demo.thread.id, id])
  await expect.poll(() => last.locator('.reaction:not(.add)').count()).toBeGreaterThan(0)
  const pill = await pressed(page, cdp, '.messages .message:last-child .reaction:not(.add)')
  expect(pill.down).not.toBe(pill.idle)
  await hold(page, cdp)
  await page.locator('.sheet-layer.phone .sheet-quick.add').tap()
  await page.locator('.emoji-picker .emoji-cell').first().waitFor()
  const cell = await pressed(page, cdp, '.emoji-picker .emoji-cell')
  expect(cell.down).not.toBe(cell.idle)
  await page.evaluate(() => history.back())
  await page.locator('.emoji-picker').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.profile-dock button').tap()
  await page.locator('.settings-phone-row', { hasText: 'Notifications' }).first().tap()
  const radio = await pressed(page, cdp, '.settings-layer.phone .settings-radio:not(.on):not(.disabled)')
  expect(radio.down).not.toBe(radio.idle)
  await page.context().close()
}, 60_000)

// A one-finger gesture sent from inside the page, as a phone's touch events.
const gesture = (page: Page, points: Array<[number, number]>) => page.evaluate(async (points) => {
  const target = document.elementFromPoint(points[0]![0], points[0]![1])!
  const send = (type: string, [x, y]: [number, number]) => {
    const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
    const down = type === 'touchend' ? [] : [touch]
    target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
  }
  send('touchstart', points[0]!)
  for (const p of points.slice(1)) { send('touchmove', p); await new Promise((r) => setTimeout(r, 16)) }
  send('touchend', points.at(-1)!)
}, points)

test.skipIf(!ready)('a phone: in the viewer one tap leaves the picture be, a double tap zooms, and a sideways swipe moves to the next picture', async () => {
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const sent = await demo.website.send({ content: 'Three to swipe', files: ['a', 'b', 'c'].map((n) => new AttachmentBuilder(dot, { name: `${n}.png` })) })
  const { page } = await phone({ width: 390, height: 844 }, 'reduce', { channel: demo.website.id })
  await page.locator(`#m-${sent.id} img`).first().tap()
  const viewer = page.locator('.lightbox')
  const img = viewer.locator('.lightbox-stage img')
  await img.waitFor()
  const meta = () => viewer.locator('.lightbox-count').innerText()
  expect(await meta()).toMatch(/^1 of 3/)
  const b = (await img.boundingBox())!
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(500)
  expect(await page.locator('.lightbox[data-pinched]').count()).toBe(0)
  await page.touchscreen.tap(x, y)
  await page.touchscreen.tap(x, y)
  await page.locator('.lightbox[data-pinched]').waitFor()
  await page.waitForTimeout(350)
  for (let i = 0; i < 2; i++) await page.touchscreen.tap(x, y)
  await expect.poll(() => page.locator('.lightbox[data-pinched]').count()).toBe(0)
  // Left: the next picture; right: back; a short nudge that comes to rest: stays.
  await gesture(page, [[300, 420], [260, 422], [200, 424], [120, 426]])
  await expect.poll(meta).toMatch(/^2 of 3/)
  await gesture(page, [[100, 420], [160, 422], [220, 424], [280, 426]])
  await expect.poll(meta).toMatch(/^1 of 3/)
  await gesture(page, [[200, 420], [185, 421], [176, 422], [172, 422], [170, 422], [170, 422], [170, 422], [170, 422]])
  await page.waitForTimeout(200)
  expect(await meta()).toMatch(/^1 of 3/)
  expect(await viewer.count()).toBe(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone with a status bar and home indicator: the emoji picker opens clear of both, at 320 to 440pt', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 440, height: 956 }]) {
    const { page, cdp } = await phone(viewport, 'reduce', { insets: { top: 59, bottom: 34 } })
    await hold(page, cdp)
    await page.locator('.sheet-layer.phone .sheet-quick.add').tap()
    const picker = page.locator('.emoji-picker')
    await picker.locator('.emoji-cell').first().waitFor()
    const r = (await picker.boundingBox())!
    expect(r.y, `${viewport.width}`).toBeGreaterThanOrEqual(59)
    // A bottom sheet now: it reaches the foot, and its categories stop above the home indicator: the round 32 behind the
    // open one. Only the finger's 44 round it reaches 4 further, as Discord's foot is 40 high.
    const stops = (await picker.locator('.emoji-rail-item').first().boundingBox())!
    expect(stops.y + 4 + 32, `${viewport.width}`).toBeLessThanOrEqual(viewport.height - 34)
    expect(stops.y + stops.height, `${viewport.width}`).toBeLessThanOrEqual(viewport.height - 30)
    await page.context().close()
  }
}, 90_000)

test.skipIf(!ready)('a phone: a sheet rises opaque while only the dim behind it fades in, over the same time', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'no-preference')
  await page.evaluate(() => new MutationObserver(() => { for (const a of document.getAnimations()) a.pause() }).observe(document.body, { childList: true, subtree: true }))
  const b = (await page.locator('.messages .message').last().boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 16 }] })
  await page.locator('.sheet-layer.phone .sheet').waitFor()
  const at = (t: number) => page.evaluate((t) => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = t }
    const layer = document.querySelector('.sheet-layer')!
    // The message sheet leaves 41% of the chat visible after its backdrop settles.
    const dim = getComputedStyle(layer, '::before')
    return { opacity: Number(getComputedStyle(layer).opacity), dim: Number(dim.opacity) * Number(dim.backgroundColor.match(/[\d.]+(?=\))/)?.[0] ?? 1), top: layer.querySelector('.sheet')!.getBoundingClientRect().top }
  }, t)
  // Nothing on the layer or in the sheet animates a property that is painted or laid out on each
  // frame: the rise and the fade are transform and opacity, which the compositor runs.
  expect(await page.evaluate(() => [...new Set(document.querySelector('.sheet-layer')!.getAnimations({ subtree: true }).flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort())).toEqual(['opacity', 'transform'])
  // Over its 360 ms (--popsheet-in), most of the way by 80.
  const early = await at(20), late = await at(80), end = await at(360)
  expect(early.opacity).toBe(1)
  expect(early.dim).toBeGreaterThan(0)
  expect(early.dim).toBeLessThan(late.dim)
  expect(late.dim).toBeLessThan(end.dim)
  // Discord's iPhone and iPad leave a fifth of the chat behind every sheet (251 to 50, 26 to 5).
  expect(end.dim).toBeCloseTo(0.8, 2)
  expect(early.top).toBeGreaterThan(end.top)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the channel list in settings has 44pt up, down and edit buttons that do not overlap', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.profile-dock button').tap()
  await page.locator('.settings-phone-row', { hasText: /^Channels$/ }).first().tap()
  const tools = page.locator('.settings-row-tools').first()
  await tools.waitFor()
  const boxes = await tools.locator('.icon-button').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(), d = -parseFloat(getComputedStyle(el, '::before').top || '0') || 0; return { w: r.width + 2 * d, h: r.height + 2 * d, left: r.left - d, right: r.right + d, look: r.width } }))
  expect(boxes.length).toBe(3)
  for (const b of boxes) expect([b.w, b.h, b.look]).toEqual([44, 44, 32])
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.left).toBeGreaterThanOrEqual(boxes[i - 1]!.right - 0.5)
  await page.context().close()
}, 60_000)

// Upright it is a row, with the colours on the page behind it (settings-behind.browser.test.ts).
test.skipIf(!ready)('a phone on its side: the name colour swatch takes a finger\'s 44pt and looks the same', async () => {
  const { page } = await phone({ width: 844, height: 390 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.profile-dock button').tap()
  await page.locator('.settings-phone-row', { hasText: 'My Account' }).first().tap()
  const swatch = page.getByLabel('Name colour')
  await swatch.waitFor()
  const b = (await swatch.boundingBox())!
  expect([b.width, b.height]).toEqual([44, 44])
  // In the same place: the 6pt of clear edge lies outside where the 32pt swatch was.
  expect(await swatch.evaluate((el) => getComputedStyle(el).margin)).toBe('-6px')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the message sheet is Discord\'s iPhone sheet: the quick reactions with Add reaction at the end, the double tap line, and its cards in its order', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 440, height: 956 }]) {
    const { page, cdp } = await phone(viewport)
    // The owner's own message, as in the capture's place for Edit Message.
    const sent = await page.evaluate((c) => fetch(`/client/channels/${c}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-sheet-mine' }) }).then((r) => r.json()), demo.thread.id) as { id: string }
    const row = page.locator(`#m-${sent.id}`)
    await row.waitFor()
    // Once the chat has come to rest on it: a finger put down while the list is still on its way
    // to the new message lands on the one that was there before.
    let b = (await row.boundingBox())!
    await expect.poll(async () => { const was = b; await page.waitForTimeout(100); b = (await row.boundingBox())!; return b.y === was.y && b.y + b.height <= viewport.height }).toBe(true)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
    const sheet = page.locator('.sheet-layer.phone .sheet')
    await sheet.waitFor()
    await page.waitForTimeout(100)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(400)
    // No title: the message is in view.
    expect(await sheet.locator('.sheet-head').isVisible()).toBe(false)
    // Six reactions and Add share one line, equally spaced inside the two 16pt gutters.
    const tiles = await sheet.locator('.sheet-lead .sheet-quick').evaluateAll((bs) => bs.map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label'), x: r.x, right: r.right, w: r.width, h: r.height } }))
    expect(tiles.map((t) => t.label)).toEqual(['React 👍', 'React ✅', 'React 👀', 'React ❤️', 'React 🎉', 'React 😂', 'Add Reaction'])
    for (const t of tiles) expect(t.h).toBe(48)
    expect(tiles[0]!.x).toBe(16)
    const gaps = tiles.slice(1).map((t,i) => t.x - tiles[i]!.right)
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1)
    expect(Math.round(tiles.at(-1)!.right)).toBe(viewport.width - 16)
    expect(await sheet.locator('.sheet-double-tap').innerText()).toMatch(/^Double tap a message to\s*Edit$/)
    // The cards, in Discord's order, with what Vocorum adds after Discord's own; Delete Message red.
    const cards = await sheet.locator('.sheet-group').evaluateAll((gs) => gs.map((g) => [...g.querySelectorAll('.sheet-item')].map((i) => (i as HTMLElement).innerText.trim())))
    expect(cards).toEqual([
      // In a thread, as in the capture: no Create Thread.
      ['Edit Message', 'Reply', 'Forward'],
      // Copy Message ID only in Developer Mode, as Discord's; no Reactions row (a long press on a
      // reaction lists who reacted, as on Discord).
      ['Copy Text', 'Mark Unread', 'Pin Message', 'Bookmark Message', 'Create Reminder', 'Mention', 'Copy Message Link', 'Select Messages'],
      ['Delete Message'],
    ])
    expect(await sheet.locator('.sheet-item', { hasText: 'Delete Message' }).evaluate((el) => el.classList.contains('red'))).toBe(true)
    expect(await sheet.locator('.sheet-item', { hasText: 'Create Reminder' }).locator('.sheet-more').count()).toBe(1)
    // Lines for Reply, Forward and Bookmark, solid shapes for the rest, as in capture 007.
    const solid = (name: string) => sheet.locator('.sheet-item', { hasText: name }).locator('svg').first().evaluate((el) => el.getAttribute('fill') === 'currentColor')
    for (const [name, is] of [['Reply', false], ['Forward', false], ['Bookmark Message', false], ['Copy Text', true], ['Mark Unread', true], ['Create Reminder', true], ['Delete Message', true]] as const) expect(await solid(name), name).toBe(is)
    if (process.env['SHEET_SHOTS']) for (const theme of ['vocorum', 'dark']) {
      await page.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
      await page.waitForTimeout(200)
      await page.screenshot({ path: `${process.env['SHEET_SHOTS']}/sheet-${viewport.width}-${theme}.png`, animations: 'disabled' })
    }
    await page.context().close()
  }
}, 90_000)

test.skipIf(!ready)('a phone: Developer Mode in Settings, Advanced, adds Copy Message ID to the message sheet', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  const thread = page.url()
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.profile-dock button').tap()
  await page.locator('.settings-phone-row', { hasText: 'Advanced' }).first().tap()
  const toggle = page.getByRole('switch', { name: 'Developer Mode' })
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  await toggle.tap()
  expect(await toggle.getAttribute('aria-checked')).toBe('true')
  expect(await page.evaluate(() => localStorage.getItem('developer-mode'))).toBe('1')
  await page.reload()
  await page.locator('.composer textarea').waitFor()
  expect(page.url()).toBe(thread)
  const sent = await page.evaluate((c) => fetch(`/client/channels/${c}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-developer' }) }).then((r) => r.json()), demo.thread.id) as { id: string }
  const row = page.locator(`#m-${sent.id}`)
  await row.waitFor()
  // Once the chat has come to rest on it.
  let b = (await row.locator('.markdown').first().boundingBox())!
  await expect.poll(async () => { const was = b; await page.waitForTimeout(100); b = (await row.locator('.markdown').first().boundingBox())!; return b.y === was.y && b.y + b.height <= 844 }).toBe(true)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 20, y: b.y + b.height / 2 }] })
  const sheet = page.locator('.sheet-layer.phone .sheet')
  await sheet.waitFor()
  await page.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(400)
  const second = await sheet.locator('.sheet-group').nth(1).locator('.sheet-item').allInnerTexts()
  expect(second.map((t) => t.trim()).slice(-3)).toEqual(['Copy Message Link', 'Copy Message ID', 'Select Messages'])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: a quick reaction reacts, Add reaction opens the picker, Mention fills the box, and a double tap on a message reacts with the chosen emoji', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  const sent = await page.evaluate((c) => fetch(`/client/channels/${c}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-double-tap' }) }).then((r) => r.json()), demo.thread.id) as { id: string }
  const row = page.locator(`#m-${sent.id}`)
  await row.waitFor()
  const open = async () => {
    const b = (await row.locator('.markdown').first().boundingBox())!
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 20, y: b.y + b.height / 2 }] })
    await page.locator('.sheet-layer.phone .sheet').waitFor()
    await page.waitForTimeout(100)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(400)
  }
  const mine = (emoji: string) => row.locator('.reaction.me', { has: page.locator(`img[alt="${emoji}"]`) })
  await open()
  await page.locator('.sheet-lead .sheet-quick', { has: page.locator('img[alt="✅"]') }).tap()
  await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  await expect.poll(() => mine('✅').count()).toBe(1)
  await open()
  await page.locator('.sheet-quick.add').tap()
  await page.locator('.emoji-picker .emoji-cell').first().waitFor()
  await page.evaluate(() => history.back())
  await page.locator('.emoji-picker').waitFor({ state: 'detached' })
  await open()
  // Mention is below the half sheet's edge: the sheet is drawn up for it, as a finger does. Scrolled there by the test it
  // lay on the screen's last line, and with a busy machine the tap ended beside it.
  await drag(page, cdp, 195, 440, 140)
  await page.locator('.sheet-item', { hasText: 'Mention' }).tap()
  await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  await expect.poll(() => page.locator('.composer textarea').first().inputValue()).toMatch(/^@\S.* $/)
  await page.locator('.composer textarea').first().fill('')
  // Edit sets the double tap's emoji; a double tap on the text gives it, and a single tap does not.
  await open()
  await page.locator('.sheet-double-tap-edit').tap()
  const picker = page.locator('.emoji-picker')
  // One not given yet: the first smiley (the recent ones come first, ✅ among them).
  const cell = picker.locator('section', { has: page.locator('h4', { hasText: 'Smileys & Emotion' }) }).locator('.emoji-cell').first()
  await cell.locator('img').waitFor()
  const chosen = (await cell.locator('img').getAttribute('alt'))!
  await cell.tap()
  await picker.waitFor({ state: 'detached' })
  expect(await page.evaluate(() => localStorage.getItem('emoji:double-tap'))).toBe(chosen)
  await page.locator('.composer textarea').first().evaluate((el) => (el as HTMLElement).blur())
  const t = (await row.locator('.markdown').first().boundingBox())!
  await page.touchscreen.tap(t.x + 20, t.y + t.height / 2)
  await page.waitForTimeout(500)
  expect(await mine(chosen).count()).toBe(0)
  await page.touchscreen.tap(t.x + 20, t.y + t.height / 2)
  await page.touchscreen.tap(t.x + 20, t.y + t.height / 2)
  await expect.poll(() => mine(chosen).count()).toBe(1)
  expect(await page.locator('.sheet-layer').count()).toBe(0)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('a phone: the emoji picker is a bottom sheet: about 62% tall with the categories along its foot, drawn up or searching it is full height, and pulled down it goes', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'reduce', { insets: { top: 59, bottom: 34 } })
  await hold(page, cdp)
  await page.locator('.sheet-quick.add').tap()
  const picker = page.locator('.sheet-layer.phone .sheet.emoji-picker')
  await picker.locator('.emoji-cell').first().waitFor()
  // What of the sheet is on the screen: it is always its full height, laid out once, and at 62%
  // stands lower with its foot below the screen's bottom edge.
  const shown = async () => { const b = (await picker.boundingBox())!; return { ...b, height: Math.min(b.y + b.height, 844) - b.y } }
  const laid = () => picker.evaluate((el) => [(el as HTMLElement).offsetHeight, el.querySelector('.emoji-scroll')!.clientHeight].join(' '))
  const laidOut = await laid()
  expect(laidOut.split(' ')[0]).toBe(String(844 - 59 - 8))
  let box = await shown()
  expect(box.x).toBe(0)
  expect(box.width).toBe(390)
  expect(box.y + box.height).toBeCloseTo(844, 0)
  expect(box.height).toBeCloseTo(844 * 0.62, 0)
  const rail = (await picker.locator('.emoji-rail').boundingBox())!
  expect(rail.y + rail.height).toBeCloseTo(844, 0)
  expect(await picker.locator('.emoji-rail-item').first().evaluate((el) => el.getBoundingClientRect().height)).toBe(44)
  expect(await picker.locator('.emoji-foot').isVisible()).toBe(false)
  // The grid scrolls under a finger and the sheet stays where it is.
  const grid = picker.locator('.emoji-scroll')
  await drag(page, cdp, 200, box.y + 300, box.y + 100)
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await picker.boundingBox())!.y).toBeCloseTo(box.y, 0)
  // At this height too the last emoji scrolls clear of the categories.
  await grid.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await expect.poll(async () => { const last = (await picker.locator('.emoji-cell').last().boundingBox())!; return last.y + last.height <= (await picker.locator('.emoji-rail').boundingBox())!.y }).toBe(true)
  await grid.evaluate((el) => el.scrollTo({ top: 0 }))
  // Held 40pt up by its handle, the categories stay at the foot of the screen and nothing is sized again.
  const handle = (await picker.locator('.grab').boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: handle.y + 2 }] })
  for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: handle.y + 2 - i * 10 }] })
  await expect.poll(async () => (await picker.boundingBox())!.y).toBeCloseTo(box.y - 40, 0)
  const held = (await picker.locator('.emoji-rail').boundingBox())!
  expect(held.y + held.height).toBeCloseTo(844, 0)
  expect(await laid()).toBe(laidOut)
  // Held still a moment before it lifts: let go so, it is not thrown (a flick is read from the
  // finger's speed as it lifts, and the four moves above came at once).
  await page.waitForTimeout(150)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(async () => (await picker.boundingBox())!.y).toBeCloseTo(box.y, 0)
  // Drawn up by its handle: full height, under the status bar.
  const grab = (await picker.locator('.grab').boundingBox())!
  await drag(page, cdp, 195, grab.y + 2, grab.y - 200)
  await expect.poll(async () => (await picker.boundingBox())!.y).toBeCloseTo(59 + 8, 0)
  // It was slid there: its own box is the size it was, and the categories are still at the foot.
  expect((await laid()).split(' ')[0]).toBe(laidOut.split(' ')[0])
  const foot = (await picker.locator('.emoji-rail').boundingBox())!
  expect(foot.y + foot.height).toBeCloseTo(844, 0)
  // Down a little: back to its first height; down from there: gone.
  const top = (await picker.locator('.grab').boundingBox())!
  await drag(page, cdp, 195, top.y + 2, top.y + 150)
  await expect.poll(async () => (await picker.boundingBox())!.y).toBeCloseTo(box.y, 0)
  const back = (await picker.locator('.grab').boundingBox())!
  await drag(page, cdp, 195, back.y + 2, back.y + 260)
  await picker.waitFor({ state: 'detached' })
  await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  // A tap in the search draws it up, so the keyboard leaves the grid in view.
  await hold(page, cdp)
  await page.locator('.sheet-quick.add').tap()
  await picker.locator('.emoji-cell').first().waitFor()
  await picker.getByLabel('Search emoji').tap()
  await expect.poll(async () => (await picker.boundingBox())!.y).toBeCloseTo(59 + 8, 0)
  box = await shown()
  expect(box.y + box.height).toBeCloseTo(844, 0)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('a phone: a finger held on the emoji picker\'s handle does not open the message\'s menu behind it', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  await hold(page, cdp)
  await page.locator('.sheet-quick.add').tap()
  const picker = page.locator('.sheet-layer.phone .sheet.emoji-picker')
  await picker.locator('.emoji-cell').first().waitFor()
  const g = (await picker.locator('.grab').boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: g.x + g.width / 2, y: g.y + 2 }] })
  await page.waitForTimeout(800)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(300)
  expect(await page.locator('.sheet-layer .sheet:not(.emoji-picker)').count()).toBe(0)
  expect(await picker.count()).toBe(1)
  await page.context().close()
}, 60_000)
