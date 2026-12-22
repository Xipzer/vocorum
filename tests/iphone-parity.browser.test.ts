// A phone next to Discord's iPhone app (a 440pt-wide capture at 3x, 1pt = 1 CSS px): the chat
// dims over its last 22pt before the message box (and on behind the line above it), and the new-messages bar is the phone's
// smaller one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
const phones = [{ width: 390, height: 844 }, { width: 402, height: 874 }]

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let long: Awaited<ReturnType<typeof demo.kimaki.threads.create>>
let unread = ''
// Its newest message. A chat opens at the first new one; a link to this one keeps that line out of sight above, and so the bar.
let newest = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'iphone')
  long = await demo.kimaki.threads.create({ name: 'A long thread to read on a phone' })
  for (let i = 0; i < 30; i++) await long.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the thread runs several screens.`)
  // Read up to its third message, then 26 more.
  const ch = await demo.kimaki.guild.channels.create({ name: 'catch-up-phone', parent: demo.kimaki.parentId })
  const sent = []
  for (let i = 0; i < 29; i++) sent.push(await ch.send(`Reading ${i}\nA second line for reading ${i}.\nA third line, so the new ones run past a screen.`))
  await owner.json('/client/read', { method: 'PUT', json: { read: { [ch.id]: sent[2]!.id } } })
  unread = ch.id
  newest = sent.at(-1)!.id
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// unfocused: the window is behind another one, so the app reads nothing by itself and the
// new-messages bar stays for as long as the test looks at it.
type Shape = { viewport: { width: number; height: number }; touch?: boolean; unfocused?: boolean }
async function open(channelId: string, { viewport, touch = true, unfocused = false }: Shape) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 3 : 1, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  if (unfocused) {
    // A new document gets the focus emulation back, so start on another chat, put the window
    // behind, then move to this chat inside the app.
    await visit(page, `${owner.origin}/#/c/${long.id}`)
    await page.locator('.chat-history .message').first().waitFor()
    await (await ctx.newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await (await ctx.newPage()).bringToFront()
    expect(await page.evaluate(() => document.hasFocus())).toBe(false)
    await page.evaluate(id => { location.hash = `#/c/${id}` }, channelId)
    await page.locator('.chat-history .message', { hasText: 'Reading 28' }).waitFor()
    return page
  }
  await visit(page, `${owner.origin}/#/c/${channelId}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}
const atBottom = (page: Page) => page.waitForFunction(() => { const el = document.querySelector('.messages'); return !!el && el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
const scrollDown = (page: Page) => page.locator('.messages').evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')) })

// The fade is drawn by the line above the message box: where it lies, and what it is made of.
const fade = (page: Page) => page.evaluate(() => {
  const line = document.querySelector('.footer > .status-line')!, s = getComputedStyle(line, '::before'), r = line.getBoundingClientRect()
  const box = document.querySelector('.composer-box')!.getBoundingClientRect(), list = document.querySelector('.messages')!.getBoundingClientRect()
  const button = document.querySelector('.present-button')
  return {
    drawn: s.content !== 'none', height: parseFloat(s.height), left: r.left + parseFloat(s.left), right: r.right - parseFloat(s.right),
    // It starts 22pt above the line and runs on behind it to the box.
    top: r.top + parseFloat(s.top), bottom: r.bottom - parseFloat(s.bottom), image: s.backgroundImage, events: s.pointerEvents, visible: s.visibility, fill: getComputedStyle(line).backgroundColor,
    line: { top: r.top, height: r.height, text: (line as HTMLElement).innerText.trim() }, box: box.top, list: { left: list.left, right: list.right, bottom: list.bottom },
    over: button ? getComputedStyle(button.parentElement!).zIndex > getComputedStyle(line).zIndex : null,
  }
})

test.skipIf(!ready)('phone: the chat dims over its last 22pt above the message box, and above the working line when there is one', async () => {
  for (const viewport of phones) {
    const page = await open(long.id, { viewport })
    await atBottom(page)
    // No one works: the fade ends on the message box, where the chat is cut.
    let f = await fade(page)
    expect(f).toMatchObject({ drawn: true, height: 22, events: 'none', visible: 'visible', left: f.list.left, right: f.list.right })
    expect(f.line.height).toBe(0)
    expect(f.bottom).toBe(f.box)
    expect(f.bottom).toBe(f.list.bottom)
    // Clear at its top, 42% of the chat's own colour 22pt down, and the full colour 10pt into the line.
    const colour = (mix: number) => page.evaluate(mix => { const d = document.createElement('i'); d.style.color = `color-mix(in srgb, var(--backdrop, var(--bg-2)) ${mix}%, transparent)`; document.querySelector('.chat')!.append(d); const v = getComputedStyle(d).color; d.remove(); return v }, mix)
    expect(f.image).toBe(`linear-gradient(rgba(0, 0, 0, 0), ${await colour(42)} 22px, ${await colour(100)} 32px)`)
    expect(await colour(42)).toMatch(/0\.42\)$/)

    // An agent works: its line lies over the chat's end with no fill of its own, and the fade
    // starts 22pt above it and runs on behind it to the box.
    await long.sendTyping()
    await page.locator('.footer > .status-line .footer-line').waitFor()
    f = await fade(page)
    expect(f.line.text).not.toBe('')
    expect(f.line.height).toBe(24)
    expect(f.fill).toBe('rgba(0, 0, 0, 0)')
    expect(f.top).toBe(f.line.top - 22)
    expect(f.bottom).toBe(f.box)
    expect(f.height).toBe(46)

    // Scrolled back, the jump button is drawn over the fade, not under it.
    await page.locator('.messages').evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await page.locator('.present-button').waitFor()
    expect((await fade(page)).over).toBe(true)
    // A touch on the fade reaches the message under it.
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.messages, .footer')?.className ?? '', [viewport.width / 2, f.top + 11])
    expect(hit).toContain('messages')
    await long.send('Done.')
    await page.locator('.footer > .status-line .footer-line').waitFor({ state: 'detached', timeout: 15_000 })
    await page.context().close()
  }
}, 120_000)

// A desktop's fade (08-composer.css): the line has no fill, and the chat fades out under it in a
// 78px ramp that is off at the end of the chat and full once the chat runs on under it.
const desktopFade = (page: Page) => page.evaluate(() => {
  const line = document.querySelector<HTMLElement>('.footer > .status-line')!, s = getComputedStyle(line, '::before')
  const footer = document.querySelector('.footer')!.getBoundingClientRect(), last = [...document.querySelectorAll('.messages .message')].at(-1)!.getBoundingClientRect()
  return { opacity: s.opacity, height: s.height, image: s.backgroundImage, events: s.pointerEvents, fill: getComputedStyle(line).backgroundColor, clear: footer.top - 24 - last.bottom }
})

test.skipIf(!ready)('desktop and a narrow desktop window: the chat fades under the line only when it runs on under it, never the phone\'s fade', async () => {
  for (const viewport of [{ width: 1584, height: 991 }, { width: 600, height: 800 }]) {
    const page = await open(long.id, { viewport, touch: false })
    await atBottom(page)
    // At the end: no fill, the fade off, the newest message clear of it.
    let f = await desktopFade(page)
    expect(f).toMatchObject({ opacity: '0', height: '78px', events: 'none', fill: 'rgba(0, 0, 0, 0)' })
    expect(f.clear).toBeGreaterThanOrEqual(-1)
    // A desktop's ramp, not the phone's 22pt one: clear to the chat's own colour over 68px.
    expect(f.image).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\), rgb\(\d+, \d+, \d+\) 68px\)$/)
    // Scrolled up, the chat runs on under the line and the fade is full.
    await page.locator('.messages').evaluate(el => { el.scrollTop -= 160; el.dispatchEvent(new Event('scroll')) })
    await expect.poll(async () => (await desktopFade(page)).opacity).toBe('1')
    f = await desktopFade(page)
    expect(f).toMatchObject({ height: '78px', fill: 'rgba(0, 0, 0, 0)' })
    await page.context().close()
  }
}, 60_000)

const bar = (page: Page) => page.evaluate(() => {
  const css = (s: string) => getComputedStyle(document.querySelector(s)!), box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
  const b = box('.new-bar'), x = box('.new-bar-close'), glyph = box('.new-bar-close svg')
  const lum = (c: string) => { const [r, g, bl] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl! }
  const [hi, lo] = [lum(css('.new-bar').backgroundColor), lum(css('.new-bar').color)].sort((a, b) => b - a)
  const accent = document.createElement('i'); accent.style.color = 'var(--accent)'; document.body.append(accent)
  const fill = getComputedStyle(accent).color; accent.remove()
  return {
    top: b.top - box('.chat-header').bottom, left: b.left, width: b.width, height: b.height,
    font: [css('.new-bar-jump').fontSize, css('.new-bar-jump').fontWeight, css('.new-bar-jump').lineHeight], textLeft: parseFloat(css('.new-bar-jump').paddingLeft),
    x: [glyph.width, glyph.height, parseFloat(css('.new-bar-close svg').strokeWidth)], xFromRight: b.right - (glyph.left + glyph.width / 2), xButton: [x.width, x.height],
    accent: css('.new-bar').backgroundColor === fill, contrast: (hi! + 0.05) / (lo! + 0.05),
  }
})

test.skipIf(!ready)('phone: the new-messages bar is 45pt of medium 14 with a 12pt X, in the accent', async () => {
  for (const viewport of phones) {
    const page = await open(`${unread}/${newest}`, { viewport, unfocused: true })
    await scrollDown(page)
    await page.locator('.new-bar').waitFor()
    const b = await bar(page)
    expect(b).toMatchObject({ top: 0, left: 0, width: viewport.width, height: 45, font: ['14px', '500', '18px'], textLeft: 16 })
    // An 18px glyph with a stroke of 3 in its 24 units: 9pt of line and 2.25pt of stroke, 11-12pt drawn.
    expect(b.x).toEqual([18, 18, 3])
    expect(b.xFromRight).toBe(21)
    // The whole height is the X's target.
    expect(b.xButton).toEqual([42, 45])
    expect(b.accent).toBe(true)
    expect(b.contrast).toBeGreaterThanOrEqual(4.5)
    await page.context().close()
  }
}, 60_000)

// Discord's iPad bar is its iPhone's (his iPad crop of 25 Nov, read at its own scale: 44 to 47pt with
// 14pt type; read as 2x it gave the 58pt of semibold 16 this bar had, which he saw as too large).
test.skipIf(!ready)("tablet: the new-messages bar is the phone's, 45pt of medium 14, either way up", async () => {
  for (const viewport of [{ width: 834, height: 1194 }, { width: 1194, height: 834 }, { width: 1032, height: 1376 }, { width: 1376, height: 1032 }]) {
    const page = await open(`${unread}/${newest}`, { viewport, unfocused: true })
    await scrollDown(page)
    await page.locator('.new-bar').waitFor()
    const b = await bar(page)
    expect(b).toMatchObject({ top: 0, height: 45, font: ['14px', '500', '18px'], textLeft: 16, x: [18, 18, 3], xFromRight: 21, xButton: [42, 45] })
    await page.context().close()
  }
}, 90_000)

test.skipIf(!ready)('phone: the header\'s search glass is 19px in Discord\'s 32px box (a 44px target round it); desktop keeps 20px, and a narrow window on a computer its 22px', async () => {
  const glass = (page: Page) => page.evaluate(() => {
    const b = document.querySelector('.chat-actions .icon-button')!.getBoundingClientRect(), g = document.querySelector('.chat-actions .icon-button > svg')!.getBoundingClientRect()
    return [g.width, g.height, b.width, b.height, g.left + g.width / 2 - (b.left + b.width / 2), g.top + g.height / 2 - (b.top + b.height / 2)]
  })
  for (const viewport of phones) {
    const page = await open(long.id, { viewport })
    expect(await glass(page)).toEqual([19, 19, 32, 32, 0, 0])
    await page.context().close()
  }
  const page = await open(long.id, { viewport: { width: 1584, height: 991 }, touch: false })
  const sizes = await page.evaluate(() => [...document.querySelectorAll('.chat-actions .icon-button > svg')].map(g => g.getBoundingClientRect()).filter(g => g.width).map(g => [g.width, g.height]))
  expect(sizes.length).toBeGreaterThan(0)
  for (const size of sizes) expect(size).toEqual([20, 20])
  await page.context().close()
  // A narrow window on a computer is not a phone: it keeps the 22px it had.
  const narrow = await open(long.id, { viewport: { width: 600, height: 900 }, touch: false })
  expect((await glass(narrow)).slice(0, 2)).toEqual([22, 22])
  await narrow.context().close()
}, 60_000)

test.skipIf(!ready)('a phone on its side: the rail, the header and a side panel stay clear of the notch and the rounded corners', async () => {
  const page = await open(long.id, { viewport: { width: 844, height: 390 } })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { left: 47, right: 47, bottom: 21 } } as never)
  const edges = () => page.evaluate(() => {
    // What is on the screen: a phone keeps its rail in the list behind the menu button.
    const boxes = (sel: string) => [...document.querySelectorAll(sel)].filter((e) => (e as HTMLElement).offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.right > 0 && r.left < innerWidth)
    const all = [...boxes('.rail > *'), ...boxes('.chat-header button, .chat-header a'), ...boxes('.side-panel .panel-head button')]
    return [Math.round(Math.min(...all.map((r) => r.left))), Math.round(Math.max(...all.map((r) => r.right)))]
  })
  await expect.poll(async () => (await edges())[0]).toBeGreaterThanOrEqual(47)
  expect((await edges())[1]).toBeLessThanOrEqual(844 - 47)
  // A phone on its side is a phone (Discord iOS): the rail comes out with the list, clear of the notch too.
  await page.getByRole('button', { name: 'Channels' }).tap()
  await expect.poll(async () => (await edges())[0]).toBeGreaterThanOrEqual(47)
  await page.reload()
  await page.locator('.chat-header .chat-title').filter({ visible: true }).first().waitFor()
  // The header is the phone's on a touch screen (his ruling, as Discord's): Members is in the options.
  await page.locator('.chat-header .chat-title').tap()
  await page.getByRole('button', { name: 'More options' }).tap()
  await page.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Members' }).tap()
  await page.locator('.side-panel').waitFor()
  const [, right] = await edges()
  expect(right).toBeLessThanOrEqual(844 - 47)
  await page.screenshot({ path: path.join(os.tmpdir(), 'landscape-safe-area.png') })
  await page.context().close()
})

// Side by side, neighbours share the gap between them: 44pt tall, and as wide as the pitch allows.
test.skipIf(!ready)('a touch tablet\'s header (the phone\'s, as Discord\'s iPad): every header icon takes a 44pt touch target and looks the same', async () => {
  const page = await open(long.id, { viewport: { width: 1024, height: 768 } })
  const hits = await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('.chat-header .icon-button')].filter((b) => b.offsetParent)
    return all.map((b, i) => {
      const r = b.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2
      const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button, a') === b
      // 6px out on each side; where a neighbour's reaches over, the later one takes the overlap.
      const next = all[i + 1]?.getBoundingClientRect()
      const left = r.left - 6
      const right = Math.min(r.right + 6, next && next.top === r.top ? next.left - 6 : Infinity)
      return [b.getAttribute('aria-label'), Math.round(r.width), hit(left + 0.5, cy) && hit(right - 1.5, cy) && hit(cx, cy - 21.5) && hit(cx, cy + 21.5)]
    })
  })
  // Search alone at the right now; the others are in the title's options.
  expect(hits.length).toBeGreaterThanOrEqual(1)
  expect(hits).toEqual(hits.map(([label]) => [label, 32, true]))
  await page.context().close()
})
