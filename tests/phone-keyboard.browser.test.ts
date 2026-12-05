// A phone's keyboard, the + sheet and the chat above the message box, in headless Chromium at
// iPhone sizes. The keyboard is played both ways an iPhone can show one to the page:
//   overlay  the window keeps its height and only the visual viewport loses 336pt (a browser, a
//            home-screen app, the iPhone app today); web/src/keyboard.ts sizes the app
//   resize   the window itself ends at the keyboard's top (the iPhone app once its web view is
//            resized); keyboard.ts leaves it alone
// WebKit has no scroll anchoring, so the chat's list here has none either.
// KBD_SHOTS=<folder> keeps stills of each moment there, for a before and after pair.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
const shots = process.env['KBD_SHOTS']
const phones = [{ width: 390, height: 844 }, { width: 402, height: 874 }]
const KEYBOARD = 336
type Way = 'overlay' | 'resize'
type Viewport = { width: number; height: number }

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let long: Awaited<ReturnType<typeof demo.kimaki.threads.create>>

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'iphone')
  long = await demo.kimaki.threads.create({ name: 'A long thread to read on a phone' })
  for (let i = 0; i < 40; i++) await long.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the thread runs several screens.`)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// strip: the thread's agent takes the send choice, idle or asleep (busy-contract.ts), as the hub reports it.
async function open(viewport: Viewport, { strip }: { strip?: 'idle' | 'asleep' } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 3, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  if (strip) {
    const edit = (body: Record<string, unknown>) => ({ ...body, sendChoice: true, ...(strip === 'asleep' && { sleep: { until: Date.now() + 5 * 3600_000, reason: 'Waiting for the nightly build' } }) })
    await ctx.route('**/client/state', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...(await response.json()), features: ['delivery'] } }) })
    await ctx.route('**/client/overview', async route => {
      const response = await route.fetch(), body = await response.json()
      await route.fulfill({ response, json: { ...body, sessions: body.sessions.map((s: Record<string, unknown>) => (s['id'] === long.id ? edit(s) : s)) } })
    })
    await ctx.route(/\/client\/threads\/\d+\/queue$/, route => route.fulfill({ json: { channel_id: long.id, machine: 'workstation', items: [], total: 0, sleep: null, reportedAt: Date.now(), vouched: true } }))
  }
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  // The visual viewport, as WebKit reports it under a keyboard that lies over the page.
  await page.addInitScript(() => {
    const vv = new EventTarget()
    let keyboard = 0
    Object.defineProperties(vv, {
      height: { get: () => innerHeight - keyboard }, width: { get: () => innerWidth },
      offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 },
    })
    Object.defineProperty(window, 'visualViewport', { get: () => vv })
    addEventListener('resize', () => vv.dispatchEvent(new Event('resize')))
    Object.assign(window, { __keyboard: (height: number) => { keyboard = height; vv.dispatchEvent(new Event('resize')) } })
  })
  await visit(page, `${owner.origin}/#/c/${long.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  await page.addStyleTag({ content: '.chat-history { overflow-anchor: none !important }' })
  return page
}
const still = async (page: Page, name: string) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
const fromEnd = (page: Page) => page.locator('.messages').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
const atBottom = (page: Page) => page.waitForFunction(() => { const el = document.querySelector('.messages'); return !!el && el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
const frames = (page: Page, n = 4) => page.evaluate(async count => { for (let i = 0; i < count; i++) await new Promise(r => requestAnimationFrame(r)) }, n)
// The keyboard goes away or comes up under the focused message box, one way or the other.
async function keyboard(page: Page, viewport: Viewport, way: Way, up: boolean) {
  if (way === 'resize') await page.setViewportSize({ width: viewport.width, height: viewport.height - (up ? KEYBOARD : 0) })
  else await page.evaluate(height => (window as unknown as { __keyboard: (h: number) => void }).__keyboard(height), up ? KEYBOARD : 0)
  // Overlaid, keyboard.ts docks the app to what is left; resized, the window already is that.
  await page.waitForFunction(open => (document.documentElement.dataset['keyboard'] === 'open') === open, up && way === 'overlay', { polling: 'raf' })
  await frames(page)
}
// The message whose foot is nearest above the message box, and how far above it that is.
const nearBox = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.composer-box')!.getBoundingClientRect().top
  const rows = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].filter(m => m.getBoundingClientRect().bottom <= box)
  const row = rows.at(-1)!
  return { text: row.innerText.split('\n').find(l => l.startsWith('Entry')) ?? row.innerText.slice(0, 20), gap: Math.round(box - row.getBoundingClientRect().bottom) }
})
const gapOf = (page: Page, text: string) => page.evaluate(text => {
  const row = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].find(m => m.innerText.split('\n').includes(text))!
  return Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().top - row.getBoundingClientRect().bottom)
}, text)

test.skipIf(!ready)('phone: the chat keeps its place when the keyboard opens and closes, at the end and scrolled up', async () => {
  for (const viewport of phones) for (const way of ['overlay', 'resize'] as const) {
    const page = await open(viewport)
    await atBottom(page)
    await page.locator('.composer textarea').tap()
    // At the end: pinned there, the newest message as far above the box as before.
    const end = await nearBox(page)
    await keyboard(page, viewport, way, true)
    await still(page, `keep-end-${way}-${viewport.width}`)
    expect(await fromEnd(page)).toBeLessThan(2)
    expect(await gapOf(page, end.text)).toBe(end.gap)
    expect(await page.locator('.present-button').count()).toBe(0)
    await keyboard(page, viewport, way, false)
    expect(await fromEnd(page)).toBeLessThan(2)
    expect(await gapOf(page, end.text)).toBe(end.gap)

    // Scrolled up: the message just above the box stays just above it.
    await page.locator('.messages').evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 700; el.dispatchEvent(new Event('scroll')) })
    await frames(page)
    const read = await nearBox(page)
    await keyboard(page, viewport, way, true)
    await still(page, `keep-up-${way}-${viewport.width}`)
    expect(Math.abs((await gapOf(page, read.text)) - read.gap)).toBeLessThanOrEqual(1)
    await keyboard(page, viewport, way, false)
    expect(Math.abs((await gapOf(page, read.text)) - read.gap)).toBeLessThanOrEqual(1)
    await page.context().close()
  }
}, 240_000)

// The iPhone app moves its web view with the keyboard and marks the page first (data-kb, with the
// move's duration and curve): keyboard.ts leaves the page to it, whatever the viewports say.
test.skipIf(!ready)('phone: in the app that resizes its web view, keyboard.ts sets nothing', async () => {
  for (const viewport of phones) {
    const page = await open(viewport)
    await atBottom(page)
    await page.locator('.composer textarea').tap()
    const set = () => page.evaluate(() => { const r = document.documentElement; return { keyboard: r.dataset['keyboard'] ?? null, app: r.style.getPropertyValue('--app-height'), kb: r.style.getPropertyValue('--kb-height') } })
    const none = { keyboard: null, app: '', kb: '' }
    const mark = (open: boolean) => page.evaluate(open => { const r = document.documentElement; r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', 'cubic-bezier(0.38, 0.7, 0.125, 1)'); r.dataset['kb'] = open ? 'open' : 'closed' }, open)
    const end = await nearBox(page)
    // The window ends at the keyboard.
    await mark(true)
    await page.setViewportSize({ width: viewport.width, height: viewport.height - KEYBOARD })
    await frames(page, 8)
    const resized = { set: await set(), fromEnd: await fromEnd(page), gap: await gapOf(page, end.text) }
    // Even a visual viewport that reads as an overlaid keyboard is left to the app.
    await page.evaluate(() => (window as unknown as { __keyboard: (h: number) => void }).__keyboard(120))
    await frames(page, 8)
    await still(page, `shell-${viewport.width}`)
    expect(resized).toEqual({ set: none, fromEnd: resized.fromEnd, gap: end.gap })
    expect(resized.fromEnd).toBeLessThan(2)
    expect(await set()).toEqual(none)
    await page.evaluate(() => (window as unknown as { __keyboard: (h: number) => void }).__keyboard(0))
    await mark(false)
    await page.setViewportSize(viewport)
    await frames(page, 8)
    expect(await set()).toEqual(none)
    expect(await fromEnd(page)).toBeLessThan(2)
    expect(await gapOf(page, end.text)).toBe(end.gap)
    await page.context().close()
  }
}, 120_000)

test.skipIf(!ready)('phone: the chat keeps its place when the + sheet takes the keyboard\'s place and gives it back', async () => {
  for (const viewport of phones) for (const way of ['overlay', 'resize'] as const) {
    const page = await open(viewport)
    await atBottom(page)
    await page.locator('.composer textarea').tap()
    await keyboard(page, viewport, way, true)
    const end = await nearBox(page)
    // + sends the keyboard away and the sheet comes up in its place.
    await page.getByRole('button', { name: 'Add to message' }).tap()
    await keyboard(page, viewport, way, false)
    await page.locator('.attach-sheet').waitFor()
    await frames(page)
    expect(await fromEnd(page)).toBeLessThan(2)
    expect(await gapOf(page, end.text)).toBe(end.gap)
    // Scrolled up, with the sheet open: the X brings the keyboard back, the place stays.
    await page.locator('.messages').evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 500; el.dispatchEvent(new Event('scroll')) })
    await frames(page)
    const read = await nearBox(page)
    await page.getByRole('button', { name: 'Add to message' }).tap()
    await keyboard(page, viewport, way, true)
    await page.locator('.attach-sheet').waitFor({ state: 'detached' })
    await frames(page)
    expect(Math.abs((await gapOf(page, read.text)) - read.gap)).toBeLessThanOrEqual(1)
    await page.context().close()
  }
}, 240_000)

// The line above the box, and the fade that runs behind it down to the box.
const row = (page: Page) => page.evaluate(() => {
  const line = document.querySelector<HTMLElement>('.footer > .status-line')!, s = getComputedStyle(line), b = getComputedStyle(line, '::before')
  const r = line.getBoundingClientRect(), box = document.querySelector('.composer-box')!.getBoundingClientRect()
  return {
    fill: s.backgroundColor, image: s.backgroundImage, height: r.height,
    fadeTop: r.top + parseFloat(b.top), fadeBottom: r.bottom - parseFloat(b.bottom), fadeBehind: b.zIndex, image2: b.backgroundImage, box: box.top, lineTop: r.top
  }
})

test.skipIf(!ready)('phone: the line above the box has no fill; the fade carries on behind it to the box, in every state', async () => {
  const colour = (page: Page, mix: number) => page.evaluate(mix => { const d = document.createElement('i'); d.style.color = `color-mix(in srgb, var(--backdrop, var(--bg-2)) ${mix}%, transparent)`; document.querySelector('.chat')!.append(d); const v = getComputedStyle(d).color; d.remove(); return v }, mix)
  const check = async (page: Page, state: string, width: number) => {
    await frames(page)
    const r = await row(page)
    expect(r.fill, state).toBe('rgba(0, 0, 0, 0)')
    expect(r.image, state).toBe('none')
    // Clear 22pt above the line, then down to the box: 42% at the line's top, the full colour 10pt into it.
    expect(r.fadeTop, state).toBe(r.lineTop - 22)
    expect(r.fadeBottom, state).toBe(r.box)
    expect(r.fadeBehind, state).toBe('-1')
    expect(r.image2, state).toBe(`linear-gradient(rgba(0, 0, 0, 0), ${await colour(page, 42)} 22px, ${await colour(page, 100)} 32px)`)
    await still(page, `row-${state}-${width}`)
    return r
  }
  for (const viewport of phones) {
    // No one works: no line, the fade ends on the box.
    let page = await open(viewport)
    await atBottom(page)
    expect((await check(page, 'absent', viewport.width)).height).toBe(0)
    // The agent works.
    await long.sendTyping()
    await page.locator('.footer .footer-line', { hasText: 'is working' }).waitFor()
    expect((await check(page, 'working', viewport.width)).height).toBe(24)
    // Keyboard up, the same.
    await page.locator('.composer textarea').tap()
    await keyboard(page, viewport, 'overlay', true)
    await check(page, 'working-keyboard', viewport.width)
    await long.send('Done.')
    await page.locator('.footer .footer-line', { hasText: 'is working' }).waitFor({ state: 'detached', timeout: 15_000 })
    await page.context().close()
    // A thread that takes the send choice: idle, nothing to say and no line (the ways are on the
    // send button); asleep, the line says so.
    for (const strip of ['idle', 'asleep'] as const) {
      page = await open(viewport, { strip })
      await page.locator('.composer textarea').fill('Next')
      // The summary has come: the send button offers the ways (to screen readers as buttons).
      await page.getByRole('button', { name: 'Send to a fork' }).waitFor({ state: 'attached' })
      await page.locator('.composer textarea').fill('')
      await page.locator('.composer textarea').blur()
      if (strip === 'asleep') await page.locator('.send-strip', { hasText: 'Asleep' }).waitFor()
      else expect(await page.locator('.send-strip').count()).toBe(0)
      expect((await check(page, strip, viewport.width)).height).toBe(strip === 'asleep' ? 24 : 0)
      await page.context().close()
    }
  }
}, 240_000)

test.skipIf(!ready)('desktop: the line above the box has no fill; the chat fades under it only when it runs on under it', async () => {
  const page = await open({ width: 1440, height: 900 })
  await long.sendTyping()
  await page.locator('.footer .footer-line', { hasText: 'is working' }).waitFor()
  const look = () => page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.footer > .status-line')!, s = getComputedStyle(line, '::before')
    const footer = document.querySelector('.footer')!.getBoundingClientRect(), last = [...document.querySelectorAll('.messages .message')].at(-1)!.getBoundingClientRect()
    return { opacity: s.opacity, height: s.height, fill: getComputedStyle(line).backgroundColor, clear: footer.top - 24 - last.bottom }
  })
  // At the end the newest message is clear and the fade is off.
  await page.waitForFunction(() => { const el = document.querySelector('.messages'); return !!el && el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
  const end = await look()
  expect(end).toMatchObject({ opacity: '0', height: '78px', fill: 'rgba(0, 0, 0, 0)' })
  expect(end.clear).toBeGreaterThanOrEqual(-1)
  // Scrolled up, it is full; the line still has no fill of its own.
  await page.locator('.messages').evaluate(el => { el.scrollTop -= 160; el.dispatchEvent(new Event('scroll')) })
  await expect.poll(async () => (await look()).opacity).toBe('1')
  expect((await look()).fill).toBe('rgba(0, 0, 0, 0)')
  await page.context().close()
}, 60_000)

// A drawn picture, to attach.
function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) line.set([r, g, b], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => line)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const DRAFT = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long draft`).join('\n')
// Where the box and what is around it lie, against the header and what is visible.
const tall = (page: Page) => page.evaluate(() => {
  const r = (s: string) => document.querySelector(s)!.getBoundingClientRect()
  const area = document.querySelector<HTMLTextAreaElement>('.composer textarea')!, line = r('.footer > .status-line')
  const caretLine = area.value.slice(0, area.selectionEnd).split('\n').length - 1
  const caretTop = parseFloat(getComputedStyle(area).paddingTop) + caretLine * 22 - area.scrollTop
  return {
    header: r('.chat-header').bottom, top: Math.min(line.top, r('.footer').top), list: r('.messages'), visible: window.visualViewport!.height,
    scrolls: area.scrollHeight > area.clientHeight + 1, caretTop, caretIn: caretTop >= 0 && caretTop + 22 <= area.clientHeight, send: r('.composer .send'),
  }
})

test.skipIf(!ready)('phone: a tall draft with three files keeps the chat in view, scrolls inside the box, keeps the caret and Send in view', async () => {
  for (const viewport of phones) for (const keys of [true, false]) {
    const page = await open(viewport)
    await atBottom(page)
    await page.locator('.composer input[type=file]').setInputFiles([1, 2, 3].map(i => ({ name: `photo-${i}.png`, mimeType: 'image/png', buffer: png(30, 40, [40 * i, 90, 160]) })))
    await page.locator('.upload-row .upload-thumb').nth(2).waitFor()
    const area = page.locator('.composer textarea')
    await area.tap()
    if (keys) await keyboard(page, viewport, 'overlay', true)
    await area.fill(DRAFT)
    await page.keyboard.type(' and on')
    await frames(page)
    await still(page, `tall-${keys ? 'keyboard' : 'closed'}-${viewport.width}`)
    let m = await tall(page)
    // Below the header, with chat in view between them.
    expect(m.top).toBeGreaterThanOrEqual(m.header)
    expect(m.top - m.header).toBeGreaterThanOrEqual(m.visible * 0.4)
    expect(m.list.bottom - m.list.top).toBeGreaterThan(100)
    expect(m.top).toBeGreaterThanOrEqual(m.visible * 0.55 - 1)
    // The text scrolls inside the box; the line typed on and Send are in view, above what covers the page.
    expect(m.scrolls).toBe(true)
    expect(m.caretIn).toBe(true)
    expect(m.send.top).toBeGreaterThanOrEqual(m.header)
    expect(m.send.bottom).toBeLessThanOrEqual(m.visible)
    // Typing in the middle: that line is brought into view.
    await area.evaluate(el => { const at = (el as HTMLTextAreaElement).value.indexOf('Line 6 '); (el as HTMLTextAreaElement).setSelectionRange(at, at); el.scrollTop = el.scrollHeight })
    await page.keyboard.type('x')
    await frames(page)
    m = await tall(page)
    expect(m.caretIn).toBe(true)
    // Suggestions open above the box and stop short of the header.
    await area.evaluate(el => { const a = el as HTMLTextAreaElement; a.setSelectionRange(a.value.length, a.value.length) })
    await page.keyboard.type(' @')
    await page.locator('.composer-box .palette.suggest').waitFor()
    const list = await page.evaluate(() => [document.querySelector('.composer-box .palette.suggest')!.getBoundingClientRect().top, document.querySelector('.chat-header')!.getBoundingClientRect().bottom])
    expect(list[0]).toBeGreaterThanOrEqual(list[1]!)
    await page.context().close()
  }
}, 240_000)

test.skipIf(!ready)('phone: Send keeps the caret in the box and its keyboard up, as on Discord', async () => {
  const page = await open(phones[0]!)
  const box = page.locator('.composer textarea')
  await box.tap()
  await box.fill('Keep the keyboard up')
  await page.getByRole('button', { name: 'Send', exact: true }).tap()
  await page.locator('.message', { hasText: 'Keep the keyboard up' }).waitFor()
  expect(await box.evaluate((el) => document.activeElement === el)).toBe(true)
  expect(await box.inputValue()).toBe('')
  await page.context().close()
})
