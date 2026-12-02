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
  page.setDefaultTimeout(10_000)
  // An iPhone's status bar and home indicator, as the app's web view reports them.
  if (insets) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { ...insets, topMax: insets.top, bottomMax: insets.bottom } })
  await visit(page, `${origin}/#/c/${channel}`)
  await page.locator('.messages .message').last().waitFor()
  return { page, cdp: await context.newCDPSession(page) }
}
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
  for (const start of ['.grab', '.sheet-head']) {
    await hold(page, cdp)
    const at = (await page.locator(`.sheet-layer.phone ${start}`).boundingBox())!
    await drag(page, cdp, at.x + at.width / 2, at.y + at.height / 2, at.y + 260)
    await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  }
  await page.context().close()
}, 60_000)

// Each frame of a closing sheet, from the page's own clock: where its top stands and how dark
// the backdrop still is, until the layer is gone.
const closing = (page: Page, start: string) => page.evaluate((start) => new Promise<Array<{ t: number; top: number; dim: number }>>((done) => {
  const out: Array<{ t: number; top: number; dim: number }> = []
  const t0 = performance.now()
  const tick = () => {
    const layer = document.querySelector('.sheet-layer')
    if (!layer) return done(out)
    out.push({ t: performance.now() - t0, top: layer.querySelector('.sheet')!.getBoundingClientRect().top, dim: Number(getComputedStyle(layer).backgroundColor.match(/[\d.]+(?=\))/)?.[0] ?? 1) })
    requestAnimationFrame(tick)
  }
  if (start === 'back') history.back()
  else document.querySelector('.sheet-layer')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
  requestAnimationFrame(tick)
}), start)

test.skipIf(!ready)('a phone: a sheet slides back down as the backdrop clears, closed by a tap outside or by Back', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 }, 'no-preference')
  for (const start of ['tap', 'back']) {
    await hold(page, cdp)
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    const open = await page.locator('.sheet-layer .sheet').evaluate((el) => el.getBoundingClientRect().top)
    const frames = await closing(page, start)
    // Still on screen for about 240 ms, moving down all the way, the backdrop lighter as it goes.
    expect(frames.at(-1)!.t, start).toBeGreaterThanOrEqual(200)
    expect(frames.at(-1)!.top, start).toBeGreaterThan(open + (844 - open) * 0.8)
    const mid = frames.find((f) => f.t > 80)!
    expect(mid.top, start).toBeGreaterThan(open)
    expect(mid.dim, start).toBeLessThan(0.72)
    for (let i = 1; i < frames.length; i++) expect(frames[i]!.top, start).toBeGreaterThanOrEqual(frames[i - 1]!.top)
  }
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone with reduced motion: a sheet closes at once', async () => {
  const { page, cdp } = await phone({ width: 390, height: 844 })
  await hold(page, cdp)
  const frames = await closing(page, 'tap')
  expect(frames.length).toBeLessThanOrEqual(2)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the image viewer keeps its bar below the status bar and its arrows above the home indicator, all 44pt', async () => {
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const sent = await demo.website.send({ content: 'Two pictures', files: [new AttachmentBuilder(dot, { name: 'one.png' }), new AttachmentBuilder(dot, { name: 'two.png' })] })
  const { page } = await phone({ width: 390, height: 844 }, 'reduce', { channel: demo.website.id, insets: { top: 59, bottom: 34 } })
  await page.locator(`#m-${sent.id} img`).first().tap()
  const viewer = page.locator('.lightbox')
  await viewer.waitFor()
  const boxes = await viewer.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.lightbox-bar :is(button, a), .lightbox-nav')].map((b) => { const r = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label') ?? b.innerText.trim(), top: r.top, bottom: r.bottom, w: r.width, h: r.height } }))
  expect(boxes.length).toBeGreaterThanOrEqual(5)
  for (const b of boxes) {
    expect(b.top, b.name).toBeGreaterThanOrEqual(59)
    expect(b.bottom, b.name).toBeLessThanOrEqual(844 - 34)
    expect(Math.min(b.w, b.h), b.name).toBeGreaterThanOrEqual(44)
  }
  // The picture stays between the bar and the arrows.
  const stage = (await page.locator('.lightbox-stage').boundingBox())!
  expect(stage.y).toBeGreaterThanOrEqual(59 + 56)
  expect(stage.y + stage.height).toBeLessThanOrEqual(844 - 34 - 72 + 0.5)
  await page.context().close()
}, 60_000)

// Rows of the menu a long press opens, by height, on a touch screen wider than a phone.
async function menuRows(viewport: { width: number; height: number }, touch: boolean) {
  const context = await browser.newContext({ viewport, ...(touch && { deviceScaleFactor: 2, hasTouch: true, isMobile: true }), serviceWorkers: 'block', reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const message = page.locator('.messages .message').last()
  await message.waitFor()
  if (touch) await hold(page, await context.newCDPSession(page), '.sheet-layer .sheet')
  else await message.click({ button: 'right' })
  await page.locator('.sheet-layer:not(.phone) .sheet-item').first().waitFor()
  const rows = await page.locator('.sheet-layer .sheet-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
  await context.close()
  return rows
}

test.skipIf(!ready)('an iPad, upright and on its side: the message menu at the finger has 44pt rows; a mouse keeps the desktop rows', async () => {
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
  await page.locator('.sheet-item', { hasText: 'Add reaction' }).tap()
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
  const b = (await pill.boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await page.locator('.sheet.reactions-sheet').waitFor()
  await page.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(300)
  expect(await state()).toMatchObject({ sheet: true, outline: 'none' })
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
    await page.locator('.menu-item', { hasText: 'User settings' }).tap()
    await page.locator('.settings-phone-row', { hasText: 'Accessibility' }).tap()
    await page.locator('.settings-slider').first().waitFor()
    const rows = await page.locator('.settings-slider').evaluateAll((sliders) => sliders.map((s) => [...s.querySelectorAll('.settings-slider-mark > span')].map((m) => { const r = m.getBoundingClientRect(); return { text: (m as HTMLElement).innerText, left: r.left, right: r.right } })))
    for (const marks of rows) for (let i = 1; i < marks.length; i++) expect(marks[i]!.left - marks[i - 1]!.right, `${viewport.width}: ${marks[i - 1]!.text} to ${marks[i]!.text}`).toBeGreaterThanOrEqual(3)
    // The value read out keeps its unit.
    expect(await page.getByRole('slider', { name: 'Text size in chat' }).getAttribute('aria-valuetext')).toMatch(/px$/)
    await page.context().close()
  }
}, 60_000)

test.skipIf(!ready)('a phone: a settings switch answers a finger within 44pt of it and looks the same', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.menu-item', { hasText: 'User settings' }).tap()
  await page.locator('.settings-phone-row', { hasText: 'Appearance' }).first().tap()
  const sw = page.getByRole('switch').first()
  await sw.waitFor()
  const b = (await sw.boundingBox())!
  expect([b.width, b.height]).toEqual([40, 24])
  const before = await sw.getAttribute('aria-checked')
  // 9pt above the switch: still the switch.
  await sw.scrollIntoViewIfNeeded()
  const c = (await sw.boundingBox())!
  await page.touchscreen.tap(c.x + c.width / 2, c.y - 9)
  await expect.poll(() => sw.getAttribute('aria-checked')).not.toBe(before)
  for (const [x, y] of [[c.x - 7, c.y + 12], [c.x + c.width + 7, c.y + 12], [c.x + 20, c.y + c.height + 9]]) expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.getAttribute('role'), [x, y])).toBe('switch')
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
  await page.locator('.sheet-item', { hasText: 'Add reaction' }).tap()
  await page.locator('.emoji-picker .emoji-cell').first().waitFor()
  const cell = await pressed(page, cdp, '.emoji-picker .emoji-cell')
  expect(cell.down).not.toBe(cell.idle)
  await page.evaluate(() => history.back())
  await page.locator('.emoji-picker').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.menu-item', { hasText: 'User settings' }).tap()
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
  const meta = () => viewer.locator('.lightbox-meta').innerText()
  expect(await meta()).toMatch(/^1 of 3/)
  const b = (await img.boundingBox())!
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(500)
  expect(await viewer.locator('.lightbox-stage.zoomed').count()).toBe(0)
  await page.touchscreen.tap(x, y)
  await page.touchscreen.tap(x, y)
  await viewer.locator('.lightbox-stage.zoomed').waitFor()
  await viewer.getByRole('button', { name: 'Fit' }).tap()
  await expect.poll(() => viewer.locator('.lightbox-stage.zoomed').count()).toBe(0)
  // Left: the next picture; right: back; a short nudge: stays.
  await gesture(page, [[300, 420], [260, 422], [200, 424], [120, 426]])
  await expect.poll(meta).toMatch(/^2 of 3/)
  await gesture(page, [[100, 420], [160, 422], [220, 424], [280, 426]])
  await expect.poll(meta).toMatch(/^1 of 3/)
  await gesture(page, [[200, 420], [185, 421], [170, 422]])
  await page.waitForTimeout(200)
  expect(await meta()).toMatch(/^1 of 3/)
  expect(await viewer.count()).toBe(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone with a status bar and home indicator: the emoji picker opens clear of both, at 320 to 440pt', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 440, height: 956 }]) {
    const { page, cdp } = await phone(viewport, 'reduce', { insets: { top: 59, bottom: 34 } })
    await hold(page, cdp)
    await page.locator('.sheet-item', { hasText: 'Add reaction' }).tap()
    const picker = page.locator('.emoji-picker')
    await picker.locator('.emoji-cell').first().waitFor()
    const r = (await picker.boundingBox())!
    expect(r.y, `${viewport.width}`).toBeGreaterThanOrEqual(59)
    expect(r.y + r.height, `${viewport.width}`).toBeLessThanOrEqual(viewport.height - 34)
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
    return { opacity: Number(getComputedStyle(layer).opacity), dim: Number(getComputedStyle(layer).backgroundColor.match(/[\d.]+(?=\))/)?.[0] ?? 1), top: layer.querySelector('.sheet')!.getBoundingClientRect().top }
  }, t)
  const early = await at(40), late = await at(200), end = await at(280)
  expect(early.opacity).toBe(1)
  expect(early.dim).toBeGreaterThan(0)
  expect(early.dim).toBeLessThan(late.dim)
  expect(late.dim).toBeLessThan(0.72)
  expect(end.dim).toBeCloseTo(0.72, 2)
  expect(early.top).toBeGreaterThan(end.top)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the channel list in settings has 44pt up, down and edit buttons that do not overlap', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.menu-item', { hasText: 'User settings' }).tap()
  await page.locator('.settings-phone-row', { hasText: /^Channels$/ }).first().tap()
  const tools = page.locator('.settings-row-tools').first()
  await tools.waitFor()
  const boxes = await tools.locator('.icon-button').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(), d = -parseFloat(getComputedStyle(el, '::before').top || '0') || 0; return { w: r.width + 2 * d, h: r.height + 2 * d, left: r.left - d, right: r.right + d, look: r.width } }))
  expect(boxes.length).toBe(3)
  for (const b of boxes) expect([b.w, b.h, b.look]).toEqual([44, 44, 40])
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.left).toBeGreaterThanOrEqual(boxes[i - 1]!.right - 0.5)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the name colour swatch takes a finger\'s 44pt and looks the same', async () => {
  const { page } = await phone({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Channels' }).first().tap()
  await page.locator('.user-panel-me').tap()
  await page.locator('.menu-item', { hasText: 'User settings' }).tap()
  await page.locator('.settings-phone-row', { hasText: 'My account' }).first().tap()
  const swatch = page.getByLabel('Name colour')
  await swatch.waitFor()
  const b = (await swatch.boundingBox())!
  expect([b.width, b.height]).toEqual([44, 44])
  // In the same place: the 6pt of clear edge lies outside where the 32pt swatch was.
  expect(await swatch.evaluate((el) => getComputedStyle(el).margin)).toBe('-6px')
  await page.context().close()
}, 60_000)
