// The iPhone app's overlay keyboard: an app whose /app/info lists "keyboard-overlay" is asked for
// it by a meta, keeps the web view the whole screen, and before every keyboard move sets
// --kb-height, --kb-duration, --kb-curve and data-kb on the root. The page moves the box with the
// keyboard: read from the move's own timing, at every 1/60 s the box's bottom is 10pt above the
// keyboard's top (or where it rests, while the keyboard is still in the home bar's room), nothing
// is laid out during the move, and what he was reading stays in view. An app without the flag
// keeps resizing its web view, as before. The shell is stood in for, with a 34pt home bar.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { otherWriters, watchWriters } from './list-writers.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const KEYBOARD = 336
const HOME = 34
const SCREEN = { width: 402, height: 874 }
const CURVE = 'cubic-bezier(0.38, 0.7, 0.125, 1)'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let thread = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'about the keyboard' } })).id
  thread = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name: 'Keyboard' } })).id as string
  for (let i = 0; i < 30; i++) await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: `Entry ${i}: a line of the thread, so the chat runs past the screen.` } })
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

// Inside the iPhone app: the page is told it is the app, its events come over the hub's socket.
const shell = `(() => {
  const callbacks = new Map(); let next = 1
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      return null
    },
  }
})()`

// `home`: the 34pt home bar's inset (a web view that ends at the keyboard's top has none there).
async function open(features: string[], home = true, storage: Record<string, string> = {}) {
  const context = await browser.newContext({ viewport: SCREEN, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'no-preference', userAgent: IPHONE, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell)
  if (Object.keys(storage).length) await context.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, v) }, storage)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.50', platform: 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'phone', pendingLink: null, features } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await watchWriters(page)
  if (home) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { bottom: HOME } } as never)
  await visit(page, `${owner.origin}/#/c/${thread}`)
  await page.locator('.chat-history .message', { hasText: 'Entry 29' }).waitFor()
  return page
}
const atEnd = (page: Page) => page.waitForFunction(() => { const el = document.querySelector('.chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
// The app, overlay: it marks the page and sets the keyboard's height before the keyboard moves.
const overlay = (page: Page, up: boolean) => page.evaluate(([height, curve]) => {
  const r = document.documentElement
  r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string)
  r.dataset['kb'] = height ? 'open' : 'closed'
  r.style.setProperty('--kb-height', `${height}px`)
}, [up ? KEYBOARD : 0, CURVE] as const)
// The app, resizing: it marks the page, then the window's bottom edge follows the keyboard.
async function resize(page: Page, up: boolean) {
  await page.evaluate(([height, curve]) => { const r = document.documentElement; r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string); r.dataset['kb'] = height ? 'open' : 'closed'; r.style.setProperty('--kb-height', `${height}px`) }, [up ? KEYBOARD : 0, CURVE] as const)
  for (let i = 1; i <= 5; i++) await page.setViewportSize({ width: SCREEN.width, height: Math.round(SCREEN.height - KEYBOARD * (up ? i / 5 : 1 - i / 5)) })
}
const settle = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { polling: 'raf' })
// The message nearest above the box, and how far above it.
const nearBox = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.composer-box')!.getBoundingClientRect().top
  const row = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].filter((m) => m.getBoundingClientRect().bottom <= box + 0.5).at(-1)!
  return { id: row.id, gap: Math.round(box - row.getBoundingClientRect().bottom) }
})
const gapOf = (page: Page, id: string) => page.evaluate((id) => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().top - document.getElementById(id)!.getBoundingClientRect().bottom), id)

// The move, read from its own timing the moment it starts: at every 1/60 s, where the box's bottom
// is (a paused copy of each running move laid over it), where the keyboard's top is on the curve
// the app gave, and what layout says (heights and scroll, which must not change).
const sampled = (page: Page, up: boolean) => page.evaluate(async ([height, curve, screen]) => {
  const r = document.documentElement
  r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string)
  r.dataset['kb'] = height ? 'open' : 'closed'
  r.style.setProperty('--kb-height', `${height}px`)
  await Promise.resolve()
  const m = /cubic-bezier\(([^,]+),([^,]+),([^,]+),([^)]+)\)/.exec(curve as string)!
  const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number]
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
  const ease = (x: number) => { let lo = 0, hi = 1; for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (at(x1, x2, mid) < x) lo = mid; else hi = mid } return at(y1, y2, (lo + hi) / 2) }
  const movers = [...document.querySelectorAll<HTMLElement>('.app .chat > .chat-foot, .app .chat > .chat-history')]
  const runs = movers.flatMap((el) => el.getAnimations().filter((a) => a.id === 'kb-move').map((a) => ({ el, a: a as Animation })))
  const list = document.querySelector<HTMLElement>('.chat-history')!, foot = document.querySelector<HTMLElement>('.chat > .chat-foot')!, footer = foot.querySelector<HTMLElement>(':scope > .footer')!
  const kb0 = height ? 0 : 336
  const rows: Array<{ box: number; key: number; layout: string }> = []
  for (let ms = 0; ms <= 250; ms += 1000 / 60) {
    const copies = runs.map(({ el, a }) => { const e = a.effect as KeyframeEffect; const c = el.animate(e.getKeyframes(), { ...e.getTiming(), fill: 'both' }); c.pause(); c.currentTime = ms; return c })
    const kb = kb0 + ((height as number) - kb0) * ease(Math.min(1, ms / 250))
    rows.push({ box: document.querySelector('.composer-box')!.getBoundingClientRect().bottom, key: (screen as number) - kb, layout: [list.clientHeight, list.scrollHeight, list.scrollTop, footer.offsetHeight, footer.offsetTop, foot.offsetTop].join(' ') })
    for (const c of copies) c.cancel()
  }
  return { runs: runs.length, rows }
}, [up ? KEYBOARD : 0, CURVE, SCREEN.height] as const)

test.skipIf(!ready)('overlay: the box covers the same fraction of its travel as the keyboard without relayout', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => document.querySelector('meta[name=vocorum-keyboard]')?.getAttribute('content') === 'overlay' && 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  const rest = await page.evaluate(() => document.querySelector('.composer-box')!.getBoundingClientRect().bottom)
  expect(rest).toBe(SCREEN.height - HOME)
  await page.locator('.composer textarea').tap()
  const end = await nearBox(page)
  for (const up of [true, false]) {
    const move = await sampled(page, up)
    // The chat's foot (the box, and the jump button's dock in it) and the list.
    expect(move.runs).toBeGreaterThanOrEqual(2)
    // The resting gap includes the home indicator. It narrows throughout the
    // rise, reaching 10pt only at the open endpoint (and widens on dismissal).
    for (const row of move.rows) {
      const progress = (SCREEN.height - row.key) / KEYBOARD
      const expected = rest + (SCREEN.height - KEYBOARD - 10 - rest) * progress
      expect(Math.abs(row.box - expected), `box ${row.box} keyboard ${row.key}`).toBeLessThanOrEqual(1)
    }
    expect(new Set(move.rows.map((r) => r.layout)).size, 'layout during the move').toBe(1)
    await settle(page)
    await page.waitForTimeout(50)
    // The window never changed, and the reader's place held.
    expect(await page.evaluate(() => [innerHeight, document.querySelector('.app')!.clientHeight])).toEqual([SCREEN.height, SCREEN.height])
    expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(up ? SCREEN.height - KEYBOARD - 10 : SCREEN.height - HOME)
    expect(await gapOf(page, end.id)).toBe(end.gap)
  }
  // Scrolled up: the same line stays as far above the box, up and down.
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 500; el.dispatchEvent(new Event('scroll')) })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const read = await nearBox(page)
  for (const up of [true, false]) {
    await overlay(page, up)
    await settle(page)
    await page.waitForTimeout(50)
    expect(Math.abs((await gapOf(page, read.id)) - read.gap)).toBeLessThanOrEqual(1)
  }
  // A new message while the keyboard is up lands in view above the box.
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')) })
  await overlay(page, true)
  await settle(page)
  await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'One more while typing.' } })
  await page.locator('.chat-history .message', { hasText: 'One more while typing.' }).waitFor()
  await atEnd(page)
  const last = await page.evaluate(() => [document.querySelector('.composer-box')!.getBoundingClientRect().top, [...document.querySelectorAll('.chat-history .message')].at(-1)!.getBoundingClientRect().bottom])
  expect(last[1]).toBeLessThanOrEqual(last[0]!)
  // A tall draft with the keyboard up: the box stops at 45% of what the keyboard leaves, above it,
  // with chat in view under the header, and scrolls inside.
  await page.locator('.composer textarea').fill(Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long draft`).join('\n'))
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const tall = await page.evaluate(() => {
    const r = (s: string) => document.querySelector(s)!.getBoundingClientRect(), area = document.querySelector<HTMLTextAreaElement>('.composer textarea')!
    return { header: r('.chat-header').bottom, top: Math.min(r('.chat-foot > .footer').top, r('.footer > .status-line').top), box: r('.composer-box').bottom, scrolls: area.scrollHeight > area.clientHeight + 1 }
  })
  const visible = SCREEN.height - KEYBOARD
  expect(tall.box).toBeLessThanOrEqual(visible - 10 + 1)
  expect(tall.top - tall.header).toBeGreaterThanOrEqual(visible * 0.4)
  expect(tall.scrolls).toBe(true)
  const { others, all } = await otherWriters(page)
  expect(all, 'the watch sees writes').toBeGreaterThan(3)
  expect(others, 'only follow.ts places the list').toEqual([])
  await page.context().close()
}, 90_000)

// The list's room at its end laid it out and drew it again, in the first frame of the way down: 60 to 130 ms on an iPhone.
test.skipIf(!ready)('overlay: a chat at its newest message stays as the keyboard lifted it; touched, or sent elsewhere, it stands between the header and the box', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  const list = () => page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.chat-history')!, header = document.querySelector('.chat-header')!.getBoundingClientRect().bottom, box = document.querySelector('.composer-box')!.getBoundingClientRect().top
    const seen = [...el.querySelectorAll('.message')].map((m) => ({ id: m.id, r: m.getBoundingClientRect() })).filter(({ r }) => r.bottom > header && r.top < box)
    return { height: el.clientHeight, top: Math.round(el.getBoundingClientRect().top - header), scroll: Math.round(el.scrollTop), seen: seen.map(({ id, r }) => `${id} ${Math.round(r.top)}`), sizes: (window as unknown as { sizes: number }).sizes }
  })
  await page.evaluate(() => { const w = window as unknown as { sizes: number }; w.sizes = -1; new ResizeObserver(() => { w.sizes++ }).observe(document.querySelector('.chat-history')!) })
  await page.waitForFunction(() => (window as unknown as { sizes: number }).sizes === 0)
  const move = async (up: boolean) => { await overlay(page, up); await settle(page); await page.waitForTimeout(50) }
  // A field of its own has the keyboard: with none the page takes it for gone as it settles, and a drag would send the box's away.
  await page.evaluate(() => { const field = document.createElement('input'); field.style.cssText = 'position:fixed;top:0;opacity:0'; document.body.append(field); field.focus({ preventScroll: true }) })
  const rest = await list(), lift = KEYBOARD + 10 - HOME
  await move(true)
  const up = await list()
  expect([up.height, up.scroll, up.top, up.sizes]).toEqual([rest.height, rest.scroll, -lift, 0])
  await move(false)
  expect(await list()).toEqual(rest)
  // Read further up it stays so too, under a finger and after it, and goes down with the box: nothing is laid out, no
  // offset is written (on an iPhone that ends a throw), and what he reads goes by as much as the box.
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] })
  await move(true)
  const before = await list()
  await touch('touchStart', 200)
  await page.waitForTimeout(50)
  expect(await list()).toEqual(before)
  for (let y = 210; y <= 300; y += 10) { await touch('touchMove', y); await page.waitForTimeout(16) }
  await expect.poll(async () => (await list()).scroll).toBeLessThan(before.scroll - 40)
  // Still for a moment, so that nothing of a throw is left as it lifts.
  await page.waitForTimeout(200)
  await touch('touchMove', 300)
  await page.waitForTimeout(100)
  const held = await list()
  expect([held.height, held.top]).toEqual([rest.height, -lift])
  await touch('touchEnd')
  await page.waitForTimeout(400)
  const after = await list()
  expect(after).toEqual(held)
  await move(false)
  const down = await list()
  expect([down.height, down.scroll, down.top, down.sizes]).toEqual([held.height, held.scroll, 0, held.sizes])
  await move(true)
  expect(await list()).toEqual(held)
  await move(false)
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await atEnd(page)
  // Sent to its top.
  await page.waitForTimeout(250)
  await move(true)
  expect((await list()).top).toBe(-lift)
  await page.evaluate(() => window.dispatchEvent(new Event('vocorum:status-tap')))
  // Not "at 0": older messages that come in on the way put more above it.
  await expect.poll(async () => { const now = await list(); return now.scroll < up.scroll / 2 && [now.height, now.top] }, { timeout: 5000 }).toEqual([rest.height - lift, 0])
  await move(false)
  // Read so far up that the first rows would stay under the header it has its room, and he reads on in place.
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await atEnd(page)
  await page.waitForTimeout(250)
  await move(true)
  await page.locator('.chat-history').evaluate((el, lift) => { el.scrollTop = lift - 40 }, lift)
  const near = await list()
  await expect.poll(async () => { const now = await list(); return [now.height, now.top, now.seen.at(-1)] }, { timeout: 5000 }).toEqual([rest.height - lift, 0, near.seen.at(-1)])
  await move(false)
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await atEnd(page)
  // One with less above it than the lift has its room as soon as the keyboard is up.
  await page.evaluate(() => { const rows = [...document.querySelectorAll<HTMLElement>('.chat-history .message')]; for (const row of rows.slice(0, -6)) row.style.display = 'none' })
  await page.waitForTimeout(250)
  await move(true)
  expect([(await list()).height, (await list()).top]).toEqual([rest.height - lift, 0])
  await page.context().close()
}, 90_000)

// What stands above the list while the keyboard is up comes down with it. Where nothing does, nothing may be missing there.
test.skipIf(!ready)('overlay: a reader keeps his row through the keyboard, at the start of a chat, in a short one, and as a message comes in', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.evaluate(() => { const field = document.createElement('input'); field.style.cssText = 'position:fixed;top:0;opacity:0'; document.body.append(field); field.focus({ preventScroll: true }) })
  // Every row on the screen, and how far under the header the list's first one stands when it is the chat's first.
  const list = () => page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.app .chat-history')!, header = document.querySelector('.chat-header')!.getBoundingClientRect().bottom, box = document.querySelector('.composer-box')!.getBoundingClientRect().top
    const rows = [...el.querySelectorAll<HTMLElement>('.message')].map((m) => ({ id: m.id, r: m.getBoundingClientRect() }))
    const content = el.firstElementChild!.getBoundingClientRect()
    return { scroll: Math.round(el.scrollTop), hole: Math.max(0, Math.round(Math.max(el.getBoundingClientRect().top, content.top) - header)), rows: rows.filter(({ r }) => r.bottom > header && r.top < box).map(({ id, r }) => `${id} ${Math.round(r.top)}`) }
  })
  const to = async (top: number) => { await page.locator('.chat-history').evaluate((el, top) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true })); el.scrollTop = top }, top); await page.waitForTimeout(300) }
  const move = async (up: boolean) => { await overlay(page, up); await settle(page); await page.waitForTimeout(50) }
  const say = (content: string) => owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content } })
  const lift = KEYBOARD + 10 - HOME
  // At the start, near it, and further on: down and up again is where he was, and never a hole under the header.
  for (const top of [0, 60, lift - 1, lift + 1, lift + 200]) {
    await to(top)
    const rest = await list()
    await move(true)
    const up = await list()
    expect([top, up.hole]).toEqual([top, 0])
    await move(false)
    expect(await list()).toEqual(rest)
    await move(true)
    expect(await list()).toEqual(up)
    await move(false)
  }
  // One comes in while the keyboard moves, either way: the rows he reads go on as if it had not.
  await to(lift + 200)
  const rest = await list()
  for (const up of [true, false]) {
    await overlay(page, up)
    await page.waitForTimeout(80)
    await say(`In the middle of the way ${up ? 'up' : 'down'}.`)
    await settle(page)
    await expect.poll(() => page.evaluate(() => document.querySelector('.app .chat-history')!.textContent!.includes('In the middle of the way')), { timeout: 5000 }).toBe(true)
    await page.waitForTimeout(400)
    const now = await list()
    expect([now.scroll, now.hole]).toEqual([rest.scroll, 0])
    if (!up) expect(now.rows).toEqual(rest.rows)
    else expect(now.rows.map((row) => row.split(' ')).filter(([id]) => rest.rows.some((r) => r.startsWith(`${id} `))).map(([id, top]) => `${id} ${Number(top) + lift}`)).toEqual(rest.rows.slice(-now.rows.length).filter((r) => now.rows.some((n) => n.startsWith(`${r.split(' ')[0]} `))))
  }
  // A chat of one line has nothing to come down: all of it stays between the header and the box, its line as far over the box as before.
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'short' } })).id
  const short = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name: 'Short' } })).id as string
  await owner.json(`/client/channels/${short}/messages`, { method: 'POST', json: { content: 'The only line.' } })
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, short)
  await page.locator('.app .chat-history .message', { hasText: 'The only line.' }).waitFor()
  await expect.poll(() => page.locator('.app .chat').count(), { timeout: 5000 }).toBe(1)
  await page.waitForTimeout(500)
  const all = () => page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.app .chat-history')!, header = document.querySelector('.chat-header')!.getBoundingClientRect().bottom, box = document.querySelector('.composer-box')!.getBoundingClientRect().top
    const line = [...el.querySelectorAll('.message')].at(-1)!.getBoundingClientRect()
    return { gap: Math.round(box - line.bottom), under: Math.round(line.top - header) > 0, list: Math.round(el.getBoundingClientRect().top - header), scroll: Math.round(el.scrollTop) }
  })
  const alone = await all()
  expect([alone.list, alone.under]).toEqual([0, true])
  await move(true)
  expect([(await all()).gap, (await all()).under, (await all()).list]).toEqual([alone.gap, true, 0])
  await move(false)
  expect(await all()).toEqual(alone)
  await page.context().close()
}, 90_000)

// Older messages come in above what he reads while the list stands lifted, and on its way down.
test.skipIf(!ready)('overlay: older messages that come in with the keyboard up, or as it goes down, leave the rows he reads where they are', async () => {
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'long' } })).id
  const long = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name: 'Long' } })).id as string
  for (let i = 0; i < 180; i++) await owner.json(`/client/channels/${long}/messages`, { method: 'POST', json: { content: `Row ${i}.${i % 3 ? '' : ' With a second sentence, long enough that it breaks onto one more line on a phone.'}` } })
  const lift = KEYBOARD + 10 - HOME
  for (const when of ['up', 'on its way down'] as const) {
    const page = await open(['keyboard', 'keyboard-overlay'])
    let release = () => {}, asked = 0
    const held = new Promise<void>((done) => { release = done })
    await page.route(`**/client/channels/${long}/messages?*before=*`, async (route) => { asked++; await held; await route.continue() })
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, long)
    await page.locator('.app .chat-history .message', { hasText: 'Row 179.' }).waitFor()
    await expect.poll(() => page.locator('.app .chat').count(), { timeout: 5000 }).toBe(1)
    await atEnd(page)
    await page.evaluate(() => { const field = document.createElement('input'); field.style.cssText = 'position:fixed;top:0;opacity:0'; document.body.append(field); field.focus({ preventScroll: true }) })
    await page.waitForTimeout(300)
    await overlay(page, true); await settle(page); await page.waitForTimeout(100)
    await page.locator('.app .chat-history').evaluate((el, top) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true })); el.scrollTop = top }, lift + 150)
    await expect.poll(() => asked, { timeout: 5000 }).toBeGreaterThan(0)
    await page.waitForTimeout(500)
    const seen = () => page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.app .chat-history')!, header = document.querySelector('.chat-header')!.getBoundingClientRect().bottom, box = document.querySelector('.composer-box')!.getBoundingClientRect().top
      return { height: el.scrollHeight, box: Math.round(box), rows: Object.fromEntries([...el.querySelectorAll<HTMLElement>('.message')].map((m) => [m.id, m.getBoundingClientRect()] as const).filter(([, r]) => r.top > header && r.bottom < box).map(([id, r]) => [id, Math.round(r.top)])) }
    })
    const was = await seen()
    expect(Object.keys(was.rows).length).toBeGreaterThan(2)
    if (when !== 'up') { await overlay(page, false); await page.waitForTimeout(60) }
    release()
    await expect.poll(async () => (await seen()).height, { timeout: 5000 }).toBeGreaterThan(was.height + 500)
    await settle(page); await page.waitForTimeout(500)
    if (when === 'up') expect((await seen()).rows).toMatchObject(was.rows)
    if (when === 'up') { await overlay(page, false); await settle(page); await page.waitForTimeout(100) }
    const down = await seen(), by = down.box - was.box
    expect(by).toBe(lift)
    expect(Object.fromEntries(Object.keys(was.rows).map((id) => [id, (down.rows[id] ?? NaN) - by]))).toEqual(was.rows)
    await page.context().close()
  }
}, 120_000)

// An iPad's chat, and its header, begin under the status bar's room.
test.skipIf(!ready)('overlay: on an iPad the lifted list shows nothing above the chat, among the clock and the battery', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.setViewportSize({ width: 1032, height: 1376 })
  await (await page.context().newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 32, bottom: 20 } } as never)
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset && document.querySelector('.chat')!.getBoundingClientRect().top >= 32)
  await page.locator('.chat-history').evaluate((el) => { for (const row of el.querySelectorAll<HTMLElement>('.message')) row.style.minHeight = '120px'; el.scrollTop = el.scrollHeight })
  await atEnd(page)
  await page.waitForTimeout(250)
  await overlay(page, true)
  await settle(page)
  await page.waitForTimeout(50)
  const seen = await page.evaluate(() => {
    const list = document.querySelector('.chat-history')!, r = list.getBoundingClientRect(), chat = document.querySelector('.chat')!.getBoundingClientRect()
    return { lifted: r.top < 0, above: [4, 16, 28].map((y) => list.contains(document.elementFromPoint(r.left + r.width / 2, chat.top - 32 + y))) }
  })
  expect(seen).toEqual({ lifted: true, above: [false, false, false] })
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('overlay: overlapping chats each keep their own home inset, and one kept at its end its lift', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  try {
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await atEnd(page)
    // Open the keyboard for an actual field. The initial viewport settle
    // closes a keyboard that has no focused editor.
    await page.locator('.composer textarea').tap()
    // Two views during a navigation. A peer with a different bar must not
    // inherit the foreground view's home padding or its scroll offset.
    await page.evaluate(() => {
      const chat = document.querySelector('.app .chat')!
      const peer = document.createElement('div')
      peer.className = 'chat'
      peer.style.cssText = 'position:fixed;inset:0;visibility:hidden'
      peer.innerHTML = '<div class="chat-history"></div><div class="chat-foot"><div class="footer" style="padding-bottom:10px"></div></div>'
      chat.after(peer)
    })
    const positions = () => page.evaluate(() => [...document.querySelectorAll('.app .chat')].map(chat => [
      ...['.chat-foot', '.chat-history'].map(part => parseFloat(getComputedStyle(chat.querySelector(`:scope > ${part}`)!).translate.split(' ')[1] ?? '0')),
      parseFloat(getComputedStyle(chat.querySelector(':scope > .chat-history')!).marginBottom),
    ]))
    await overlay(page, true)
    await settle(page)
    const lift = KEYBOARD - HOME + 10
    expect(await positions()).toEqual([[-lift, -lift, 0], [-KEYBOARD, 0, KEYBOARD]])
    await overlay(page, false)
    await settle(page)
    expect(await positions()).toEqual([[0, 0, 0], [0, 0, 0]])
  } finally { await page.context().close() }
}, 45_000)

test.skipIf(!ready)('overlay: the move is dated from the app\'s announcement, and only the chat\'s own parts are styled for it', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  const start = await page.evaluate(async ([height, curve]) => {
    const r = document.documentElement
    const t0 = performance.now()
    r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string)
    r.dataset['kb'] = 'open'
    r.style.setProperty('--kb-height', `${height}px`)
    await Promise.resolve()
    const runs = document.getAnimations().filter((a) => a.id === 'kb-move')
    const value = (sel: string, name: string) => getComputedStyle(document.querySelector(sel)!).getPropertyValue(name)
    return {
      t0, now: performance.now(), pending: runs.map((a) => a.pending), started: runs.map((a) => Number(a.startTime)),
      root: r.getAttribute('style') ?? '',
      lift: [value('.chat > .chat-foot', '--kb-lift'), value('.chat-history .message', '--kb-lift'), value('.chat-history', '--kb-lift')],
      height: [value('html', '--kb-height'), value('.chat-history .message', '--kb-height')],
    }
  }, [KEYBOARD, CURVE] as const)
  // Not waiting for the page's next frame to start: the move began when the app said so, so the
  // first frame drawn is already where the keyboard is.
  expect(start.started.length).toBeGreaterThanOrEqual(2)
  expect(start.pending.every((p) => !p)).toBe(true)
  for (const at of start.started) { expect(at).toBeGreaterThanOrEqual(start.t0); expect(at).toBeLessThanOrEqual(start.now) }
  // Where the parts stand is on the chat, not the root, and reaches only the parts that use it: a
  // message knows nothing of the lift or of the keyboard's height, so it is not styled again.
  expect(start.root).not.toMatch(/--kb-(lift|list|spacer)/)
  // The box rests 10pt above the home bar's room, so it rises by the keyboard's height less the rest of that room.
  const LIFT = KEYBOARD - (HOME - 10)
  expect(start.lift).toEqual([`${LIFT}px`, '0px', '0px'])
  expect(start.height).toEqual([`${KEYBOARD}px`, '0px'])
  await settle(page)
  await page.waitForTimeout(50)
  const boxBottom = () => page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))
  expect(await boxBottom()).toBe(SCREEN.height - KEYBOARD - 10)
  // The jump button, shown only once he scrolls up with the keyboard already up, stands above it too.
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
  const jump = page.locator('.chat > .chat-foot > .jump-dock.bottom .present-button')
  await jump.waitFor()
  expect((await jump.evaluate((el) => el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(SCREEN.height - KEYBOARD)
  // A chat drawn with the keyboard still up has nothing written on it yet: it rests where the others do.
  await page.evaluate(() => { for (const el of document.querySelectorAll<HTMLElement>('.app .chat, .app .chat > .chat-history')) for (const name of ['--kb-lift', '--kb-list', '--kb-spacer']) el.style.removeProperty(name) })
  expect(await boxBottom()).toBe(SCREEN.height - KEYBOARD - 10)
  // The room the list gave up for the lift is off its own box (its bottom margin): it ends where the lifted box
  // begins, so scrolled up as it is here, none of it shows under or beside the box.
  expect(await page.evaluate(() => { const s = getComputedStyle(document.querySelector('.chat-history')!); return [s.marginBottom, s.paddingBottom] })).toEqual([`${LIFT}px`, '16px'])
  expect(await page.evaluate(() => Math.round(document.querySelector('.app .chat > .chat-history')!.getBoundingClientRect().bottom - document.querySelector('.app .chat > .chat-foot > .footer')!.getBoundingClientRect().top))).toBeLessThanOrEqual(0)
  // A sheet open over the chat follows the keyboard as the app says it moves.
  // The box let go as the channel's page opened (a whole-height drawer on a phone,
  // members-drawer.browser.test.ts; its More is pressed where it is), so the keyboard is going: the
  // sheet opens at the screen's foot, and stays there though this test still holds the keyboard up and
  // has not said it went. Only a field taking the focus says a keyboard stayed, never time
  // (sheet-keyboard-going.browser.test.ts, where a sheet under a field that keeps the keyboard is too).
  await page.locator('.chat-header .chat-title').tap()
  await page.getByRole('button', { name: 'More options' }).evaluate((el) => (el as HTMLElement).click())
  const sheet = page.locator('.sheet-layer.phone > .sheet:not(.panel-sheet)')
  await sheet.waitFor()
  await settle(page)
  await page.waitForTimeout(700)
  expect(await sheet.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBe(SCREEN.height)
  await overlay(page, false)
  await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBe(SCREEN.height)
  // A keyboard that comes up under the open sheet (the app says so) lifts it, and takes it down again.
  await overlay(page, true)
  await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBe(SCREEN.height - KEYBOARD)
  await overlay(page, false)
  await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBe(SCREEN.height)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('overlay: the box\'s move is dated from when the app says it announced the keyboard, not from when the page heard', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  // The app's own write, as Keyboard.swift makes it: the time first, then the move. `ago`: how
  // long before the page hears of it the app made it.
  const announce = (up: boolean, ago: number | null) => page.evaluate(async ([height, curve, ago]) => {
    const r = document.documentElement
    const before = performance.now()
    if (ago === null) delete r.dataset['kbAt']
    else r.dataset['kbAt'] = String(Date.now() - (ago as number))
    const stamped = performance.now()
    r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string)
    r.style.setProperty('--kb-height', `${height}px`)
    r.dataset['kb'] = height ? 'open' : 'closed'
    await Promise.resolve()
    const starts = document.getAnimations().filter((a) => a.id === 'kb-move').map((a) => Number(a.startTime))
    return { before, stamped, heard: performance.now(), starts }
  }, [up ? KEYBOARD : 0, CURVE, ago] as const)
  // Held between the clock read either side of the thing measured, not within some milliseconds
  // of one read: a page that is held up between two lines is then still measured rightly. (2 ms:
  // the app's clock counts whole milliseconds.)
  const within = (at: number, from: number, to: number) => { expect(at).toBeGreaterThanOrEqual(from - 2); expect(at).toBeLessThanOrEqual(to + 2) }
  // Announced 40 ms ago: the move began 40 ms before the app's stamp, however long after it the
  // page heard and styled itself, so it is at least 40 ms in on its first frame.
  let move = await announce(true, 40)
  expect(move.starts.length).toBeGreaterThanOrEqual(2)
  for (const at of move.starts) within(at, move.before - 40, move.stamped - 40)
  await settle(page)
  // An app that does not say when (an older build): dated from when the page heard.
  move = await announce(false, null)
  expect(move.starts.length).toBeGreaterThanOrEqual(2)
  for (const at of move.starts) within(at, move.stamped, move.heard)
  await settle(page)
  // A time from long ago dates nothing: the move does not start already over.
  move = await announce(true, 4000)
  expect(move.starts.length).toBeGreaterThanOrEqual(2)
  for (const at of move.starts) within(at, move.stamped, move.heard)
  await settle(page)
  await page.waitForTimeout(50)
  expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(SCREEN.height - KEYBOARD - 10)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('overlay: a close the page starts itself (the channel\'s page opening) sets the box off first, and lets go of the box two frames later', async () => {
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  await overlay(page, true)
  await settle(page)
  // The channel's page opens over the chat (a tap on its name): the page drops the keyboard, asked
  // by the panel's layer (layers.ts) and again by the app's views (App.tsx), for the one change.
  // Per frame from the tap: is the box's move running, and does the box still have the focus?
  await page.evaluate(() => {
    const w = window as unknown as { seen?: Promise<Array<[boolean, boolean]>> }
    w.seen = new Promise((done) => {
      const rows: Array<[boolean, boolean]> = []
      const box = document.querySelector('.composer textarea')
      const tick = () => {
        rows.push([document.getAnimations().some((a) => a.id === 'kb-move' && a.playState === 'running'), document.activeElement === box])
        if (rows.length < 8) requestAnimationFrame(tick)
        else done(rows)
      }
      requestAnimationFrame(tick)
    })
  })
  // A click with no focus moved, as a tap on a button is on the iPhone (Chrome's tap focuses it).
  await page.locator('.chat-header .chat-title').evaluate((el) => (el as HTMLElement).click())
  const rows = await page.evaluate(() => (window as unknown as { seen: Promise<Array<[boolean, boolean]>> }).seen)
  const first = rows.findIndex(([moving]) => moving)
  const blurred = rows.findIndex(([, focused]) => !focused)
  expect(first, 'the box sets off').toBeGreaterThanOrEqual(0)
  expect(blurred, 'the box lets go after it has set off').toBeGreaterThan(first)
  // The app's word that the keyboard went: nothing new starts, and the box goes from that moment. Ahead of the
  // keyboard it was behind it: seen at every 1/60 s of the way, its lower edge never comes under the keyboard's upper one.
  const way = await page.evaluate(async ([curve, keyboard, screen]) => {
    const moves = () => document.getAnimations().filter((a) => a.id === 'kb-move')
    const before = moves().length, r = document.documentElement, from = performance.now()
    r.dataset['kbAt'] = String(Date.now())
    r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', curve as string)
    r.style.setProperty('--kb-height', '0px'); r.dataset['kb'] = 'closed'
    const said = [from, performance.now()]
    await Promise.resolve()
    const runs = moves(), starts = runs.map((a) => Number(a.startTime))
    const board = document.body.appendChild(document.createElement('div'))
    const goes = board.animate([{ translate: '0 0' }, { translate: `0 ${keyboard}px` }], { duration: 250, easing: curve as string, fill: 'both' })
    goes.pause()
    const gaps: number[] = []
    for (const a of runs) a.pause()
    for (let t = 0; t <= 250; t += 1000 / 60) {
      goes.currentTime = t
      runs.forEach((a, i) => { a.currentTime = said[0]! + t - starts[i]! })
      const top = (screen as number) - (keyboard as number) + parseFloat(getComputedStyle(board).translate.split(' ')[1] ?? '0')
      gaps.push(Math.round(top - document.querySelector('.composer-box')!.getBoundingClientRect().bottom))
    }
    board.remove()
    runs.forEach((a, i) => { a.startTime = starts[i]! })
    return { before, after: runs.length, gaps }
  }, [CURVE, KEYBOARD, SCREEN.height] as const)
  expect(way.after).toBe(way.before)
  expect(Math.min(...way.gaps), way.gaps.join(' ')).toBeGreaterThanOrEqual(5)
  await settle(page)
  await page.waitForTimeout(50)
  expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(SCREEN.height - HOME)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('overlay: an app that says when the keyboard first moved: coming up, the box waits for it, then keeps to the keyboard\'s curve', async () => {
  const page = await open(['keyboard', 'keyboard-overlay', 'keyboard-moving'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  const moves = () => page.evaluate(() => document.getAnimations().filter((a) => a.id === 'kb-move').map((a) => [a.playState, a.currentTime === null ? null : Math.round(Number(a.currentTime))]))
  // Announced now; the keyboard not seen moving yet: the box stands still at its start.
  await page.evaluate(([height, curve]) => {
    const r = document.documentElement
    r.dataset['kbAt'] = String(Date.now())
    r.style.setProperty('--kb-duration', '383ms'); r.style.setProperty('--kb-curve', curve as string)
    r.style.setProperty('--kb-height', `${height}px`)
    r.dataset['kb'] = 'open'
  }, [KEYBOARD, CURVE] as const)
  await page.waitForTimeout(60)
  const held = await moves()
  expect(held.length).toBeGreaterThanOrEqual(2)
  for (const [state, at] of held) expect([state, at]).toEqual(['paused', 0])
  // First moved 90 ms after the announcement (as the first time after a launch): the box sets off
  // on the curve as begun 28 ms before that, so it is where the keyboard is.
  const t = await page.evaluate(() => {
    const r = document.documentElement
    const moved = Number(r.dataset['kbAt']) + 90
    r.dataset['kbMoving'] = String(moved)
    return Date.now() - (moved - 28)
  })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
  for (const [state, at] of await moves()) {
    expect(state).toBe('running')
    expect(at!).toBeGreaterThanOrEqual(t - 4)
    expect(at!).toBeLessThanOrEqual(t + 40)
  }
  await settle(page)
  expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(SCREEN.height - KEYBOARD - 10)
  // Going down it keeps to the announcement: no waiting.
  await page.evaluate(() => {
    const r = document.documentElement
    r.dataset['kbAt'] = String(Date.now())
    r.style.setProperty('--kb-height', '0px')
    r.dataset['kb'] = 'closed'
  })
  for (const [state] of await moves()) expect(state).toBe('running')
  await settle(page)
  // Up again, and the app never says it moved: after 150 ms it goes as announced.
  await page.evaluate((height) => {
    const r = document.documentElement
    r.dataset['kbAt'] = String(Date.now())
    r.style.setProperty('--kb-height', `${height}px`)
    r.dataset['kb'] = 'open'
  }, KEYBOARD)
  await expect.poll(async () => (await moves()).every(([state]) => state === 'running') || (await moves()).length === 0, { timeout: 2000 }).toBe(true)
  await settle(page)
  expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(SCREEN.height - KEYBOARD - 10)
  await page.context().close()
}, 60_000)

// The + sheet where the keyboard lies over the page: it takes no room and the box is lifted over
// it as over the keyboard, by the same transform.
const sheetState = (page: Page) => page.evaluate(() => {
  const r = (s: string) => { const el = document.querySelector(s); return el ? el.getBoundingClientRect() : null }
  const list = document.querySelector<HTMLElement>('.chat-history')!, foot = document.querySelector<HTMLElement>('.chat > .chat-foot')!, footer = foot.querySelector<HTMLElement>(':scope > .footer')!
  const sheet = r('.attach-sheet')
  // Of the sheet, what is on the screen: with the photo grid its foot hangs below the bottom edge.
  return { box: Math.round(r('.composer-box')!.bottom), sheet: sheet && [Math.round(sheet.top), Math.round(Math.min(sheet.bottom, innerHeight))], moves: document.getAnimations().filter((a) => a.id === 'kb-move' && a.playState === 'running').length, layout: [list.clientHeight, footer.offsetHeight, footer.offsetTop, foot.offsetTop].join(' ') }
})
// Each frame until nothing moves: where the box's bottom is and what layout says.
const watched = (page: Page, act: () => Promise<unknown>) => (async () => {
  await page.evaluate(() => {
    const w = window as unknown as { rows: Array<{ box: number; layout: string; drawer: number | null }>; watching: boolean }
    w.rows = []; w.watching = true
    const list = document.querySelector<HTMLElement>('.chat-history')!, foot = document.querySelector<HTMLElement>('.chat > .chat-foot')!, footer = foot.querySelector<HTMLElement>(':scope > .footer')!
    const tick = () => { w.rows.push({ box: document.querySelector('.composer-box')!.getBoundingClientRect().bottom, layout: [list.clientHeight, footer.offsetHeight, footer.offsetTop, foot.offsetTop].join(' '), drawer: document.querySelector('.attach-sheet')?.getBoundingClientRect().top ?? null }); if (w.watching) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  await act()
  await page.waitForTimeout(80)
  await settle(page)
  await page.waitForTimeout(80)
  return page.evaluate(() => { const w = window as unknown as { rows: Array<{ box: number; layout: string; drawer: number | null }>; watching: boolean }; w.watching = false; return w.rows })
})()

test.skipIf(!ready)('overlay: the + sheet takes the keyboard\'s place with the box still, and with no keyboard rises and goes with the box, nothing laid out', async () => {
  // With the photo grid the sheet is as tall as the keyboard it takes over from.
  const page = await open(['keyboard', 'keyboard-overlay', 'photos'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  await overlay(page, true)
  await settle(page)
  await page.waitForTimeout(50)
  const up = SCREEN.height - KEYBOARD - 10
  expect((await sheetState(page)).box).toBe(up)
  // + with the keyboard up: the sheet is there at once, behind the keyboard, and the box has not moved.
  const swap = await watched(page, async () => {
    await page.locator('.icon-button.attach').tap()
    await page.locator('.attach-sheet').waitFor()
    // The keyboard goes: the app says so a moment later.
    await overlay(page, false)
  })
  expect(new Set(swap.map((r) => Math.round(r.box))), 'the box while the keyboard leaves the sheet in its place').toEqual(new Set([up]))
  expect(new Set(swap.map((r) => r.layout)).size).toBe(1)
  let now = await sheetState(page)
  expect(now.sheet).toEqual([SCREEN.height - KEYBOARD, SCREEN.height])
  expect(await page.locator('.attach-sheet').evaluate((el) => [el.classList.contains('over'), el.classList.contains('below')])).toEqual([true, true])
  // A tap in the box: the keyboard comes back over the sheet, and again nothing moves.
  const back = await watched(page, async () => {
    await page.locator('.composer textarea').tap()
    await overlay(page, true)
  })
  expect(new Set(back.map((r) => Math.round(r.box)))).toEqual(new Set([up]))
  await page.locator('.attach-sheet').waitFor({ state: 'detached' })
  expect((await sheetState(page)).box).toBe(up)
  // The keyboard goes down with no sheet: the box comes to rest.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await overlay(page, false)
  await settle(page)
  await page.waitForTimeout(50)
  const rest = SCREEN.height - HOME
  expect((await sheetState(page)).box).toBe(rest)
  // + with no keyboard: the sheet rises with the box, by the box's transform on the sheet's clock.
  const rise = await watched(page, async () => {
    await page.locator('.icon-button.attach').tap()
    await page.locator('.attach-sheet').waitFor()
    const timing = await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'kb-move').map((a) => { const t = (a.effect as KeyframeEffect).getTiming(); return `${t.duration} ${t.easing}` }))
    expect(new Set(timing)).toEqual(new Set(['440 cubic-bezier(0.3, 0.5, 0.1, 1)']))
  })
  expect(Math.round(rise.at(-1)!.box)).toBe(up)
  expect(rise.some((r) => r.box < rest - 20 && r.box > up + 20), 'frames with the box on its way up').toBe(true)
  for (let i = 1; i < rise.length; i++) expect(rise[i]!.box).toBeLessThanOrEqual(rise[i - 1]!.box + 0.5)
  // The photo drawer rises to its half height and never past it: drawn before its half was known
  // it once stood at its full height and slid down to half as it opened.
  const half = rise.at(-1)!.drawer!
  for (const r of rise) if (r.drawer !== null) expect(r.drawer, 'the drawer above its half height').toBeGreaterThanOrEqual(half - 0.5)
  // The footer and the list keep their sizes all the way.
  expect(new Set(rise.map((r) => r.layout.split(' ').slice(1).join(' '))).size).toBe(1)
  now = await sheetState(page)
  expect(now.sheet).toEqual([SCREEN.height - KEYBOARD, SCREEN.height])
  await atEnd(page)
  // A touch on the chat puts it away: the box comes down the same way and the sheet is gone.
  const fall = await watched(page, async () => {
    await page.locator('.chat-header').dispatchEvent('pointerdown')
    await page.locator('.attach-sheet').waitFor({ state: 'detached' })
  })
  expect(Math.round(fall.at(-1)!.box)).toBe(rest)
  for (let i = 1; i < fall.length; i++) expect(fall[i]!.box).toBeGreaterThanOrEqual(fall[i - 1]!.box - 0.5)
  await atEnd(page)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('overlay: before the first keyboard of a launch the + sheet is as tall as the last keyboard this phone showed', async () => {
  // A keyboard shown is remembered on the device, for its width.
  let page = await open(['keyboard', 'keyboard-overlay', 'photos'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await page.locator('.composer textarea').tap()
  await overlay(page, true)
  await settle(page)
  expect(await page.evaluate(() => localStorage.getItem(`vocorum.keyboard-height.${innerWidth}`))).toBe(String(KEYBOARD))
  await page.context().close()
  // The next launch, its keyboard not shown yet: the sheet stands where that keyboard will
  // (here 347pt, a real phone's), so the box does not move when the keyboard takes its place.
  page = await open(['keyboard', 'keyboard-overlay', 'photos'], true, { [`vocorum.keyboard-height.${SCREEN.width}`]: '347' })
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.icon-button.attach').tap()
  await page.locator('.attach-sheet').waitFor()
  await settle(page)
  expect((await sheetState(page)).sheet).toEqual([SCREEN.height - 347, SCREEN.height])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('overlay: a + sheet shorter than the keyboard: the box comes down to it as the keyboard goes, and back up as it comes', async () => {
  // No photo library: the sheet is its bar alone.
  const page = await open(['keyboard', 'keyboard-overlay'])
  await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  await overlay(page, true)
  await settle(page)
  await page.locator('.icon-button.attach').tap()
  await page.locator('.attach-sheet').waitFor()
  const tall = await page.locator('.attach-sheet').evaluate((el) => (el as HTMLElement).offsetHeight)
  expect(tall).toBeLessThan(KEYBOARD)
  expect((await sheetState(page)).box).toBe(SCREEN.height - KEYBOARD - 10)
  const down = await sampled(page, false)
  expect(down.runs).toBeGreaterThanOrEqual(2)
  // Never under the keyboard on the way, and the sheet's foot never shows above the keyboard's top.
  for (const row of down.rows) { expect(row.box).toBeLessThanOrEqual(row.key - 10 + 1); expect(row.box + 10 + tall).toBeGreaterThanOrEqual(row.key - 1) }
  expect(new Set(down.rows.map((r) => r.layout)).size).toBe(1)
  await settle(page)
  await page.waitForTimeout(50)
  expect(await sheetState(page)).toMatchObject({ box: SCREEN.height - tall - 10, sheet: [SCREEN.height - tall, SCREEN.height] })
  await page.locator('.composer textarea').tap()
  await overlay(page, true)
  await settle(page)
  await page.waitForTimeout(50)
  expect((await sheetState(page)).box).toBe(SCREEN.height - KEYBOARD - 10)
  await page.locator('.attach-sheet').waitFor({ state: 'detached' })
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('without the flag the app keeps resizing its web view, and the page moves nothing itself', async () => {
  const page = await open(['keyboard'], false)
  await page.waitForTimeout(400)
  expect(await page.evaluate(() => [Boolean(document.querySelector('meta[name=vocorum-keyboard]')), 'kbOverlay' in document.documentElement.dataset])).toEqual([false, false])
  await atEnd(page)
  await page.locator('.composer textarea').tap()
  await resize(page, true)
  await settle(page)
  await page.waitForTimeout(50)
  expect(await page.evaluate(() => [getComputedStyle(document.querySelector('.chat > .chat-foot')!).translate, document.querySelector('.chat > .chat-foot')!.getAnimations().length])).toEqual(['none', 0])
  expect(await page.evaluate(() => Math.round(document.querySelector('.composer-box')!.getBoundingClientRect().bottom))).toBe(SCREEN.height - KEYBOARD - 10)
  await atEnd(page)
  await page.context().close()
}, 60_000)
