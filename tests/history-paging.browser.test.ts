// Older history at the top, as in Discord: only the reader moves the view. When the
// older page lands above, what was on screen stays exactly where it was, even when the
// oldest loaded message joins the group above it and loses its author header.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type WebSocketRoute, type Browser } from 'playwright-core'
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

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('wheeling to the top loads older history without moving what is on screen', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Long history' })
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await th.send(`history ${i}`))
  const owner = await pairedDevice(hub, 'paging')
  const ctx = await browser.newContext({ viewport: { width: 1584, height: 991 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  try {
    let release = () => {}
    const held = new Promise<void>(r => { release = r })
    await page.route(/\/messages\?.*before=/, async route => { await held; await route.continue() })
    await visit(page, `${owner.origin}/#/c/${th.id}`)
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    const list = page.locator('.chat-history')
    const box = (await list.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 60 && await list.evaluate(el => el.scrollTop) > 0; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(30) }
    // Discord's grey skeleton rows stand above the oldest message while the page loads.
    const skeleton = page.getByRole('status', { name: 'Loading earlier messages' })
    await skeleton.waitFor()
    expect(await skeleton.locator('.skeleton-avatar').count()).toBeGreaterThan(0)
    const oldest = await page.locator('.chat-history [id^="m-"]').first().getAttribute('id')
    // Every loaded message below the oldest, where it sits on screen.
    const ids = await list.evaluate((el, oldest) => [...el.querySelectorAll('[id^="m-"]')].map(n => n.id).filter(id => id !== oldest).slice(0, 8), oldest)
    const where = () => list.evaluate((el, ids) => ids.map(id => Math.round(document.getElementById(id)!.getBoundingClientRect().top - el.getBoundingClientRect().top)), ids)
    const before = await where()
    const headed = await page.locator(`#${oldest} .message-head`).count()
    const loaded = await list.locator('[id^="m-"]').count()
    release()
    // The reader may still be near the top, so a further page can follow: either way, nothing moves.
    await expect.poll(() => list.locator('[id^="m-"]').count()).toBeGreaterThan(loaded)
    await expect.poll(() => list.evaluate(el => el.dataset.prepending ?? null)).toBeNull()
    await expect.poll(() => list.locator('.history-skeleton').count()).toBe(0)
    await page.waitForTimeout(300)
    // The oldest message did group with the page above it, so its header went.
    expect(headed).toBeGreaterThan(0)
    expect(await page.locator(`#${oldest} .message-head`).count()).toBe(0)
    expect(await where()).toEqual(before)
  } finally { await ctx.close() }
}, 120_000)

test.skipIf(!ready)('an older page asked for while still below the top lands without moving what is on screen', async () => {
  const th = await demo.kimaki.threads.create({ name: 'History from below the top' })
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await th.send(`below ${i}\nA second line for below ${i}.`))
  const owner = await pairedDevice(hub, 'below-top')
  const ctx = await browser.newContext({ viewport: { width: 1584, height: 991 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  try {
    let release = () => {}
    const held = new Promise<void>(r => { release = r })
    await page.route(/\/messages\?.*before=/, async route => { await held; await route.continue() })
    await visit(page, `${owner.origin}/#/c/${th.id}`)
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    const list = page.locator('.chat-history')
    const box = (await list.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    // The page is asked for as soon as the reader, wheeling up, is within two screens of the
    // top: here well before the top, where the browser would also hold the view by itself.
    await page.mouse.wheel(0, -300)
    await page.getByRole('status', { name: 'Loading earlier messages' }).waitFor()
    // The wheel has come to rest.
    await list.evaluate(el => new Promise<void>(r => {
      let last = el.scrollTop, n = 0
      const tick = () => { n = el.scrollTop === last ? n + 1 : 0; last = el.scrollTop; if (n > 10) r(); else requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }))
    // Away from both ends: 300 px up from the bottom, far below the top.
    const at = await list.evaluate(el => ({ top: el.scrollTop, bottom: el.scrollHeight - el.clientHeight - el.scrollTop }))
    expect(at.top).toBeGreaterThan(100)
    expect(at.bottom).toBeGreaterThan(100)
    // Every message on screen, where it sits.
    const ids = await list.evaluate(el => {
      const view = el.getBoundingClientRect()
      return [...el.querySelectorAll('[id^="m-"]')].filter(n => { const r = n.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom }).map(n => n.id)
    })
    expect(ids.length).toBeGreaterThan(5)
    const where = () => list.evaluate((el, ids) => ids.map(id => Math.round(document.getElementById(id)!.getBoundingClientRect().top - el.getBoundingClientRect().top)), ids)
    const before = await where()
    const loaded = await list.locator('[id^="m-"]').count()
    release()
    await expect.poll(() => list.locator('[id^="m-"]').count()).toBeGreaterThan(loaded)
    await expect.poll(() => list.evaluate(el => el.dataset.prepending ?? null)).toBeNull()
    await expect.poll(() => list.locator('.history-skeleton').count()).toBe(0)
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await where()).toEqual(before)
  } finally { await ctx.close() }
}, 120_000)

// Arrow Up on the list picks a message and asks for older history, without moving the view. It
// is pressed while the chat is being loaded again after its connection came back (a busy machine
// makes that wait long): the older page is still asked for, once that load is in.
test.skipIf(!ready)('older history asked for from the bottom without moving: new messages are still followed, while it loads and after', async () => {
  const th = await demo.kimaki.threads.create({ name: 'History from the bottom' })
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await th.send(`bottom ${i}\nIts second line\nIts third`))
  const owner = await pairedDevice(hub, 'from-bottom')
  // A low window: the first page alone fills it well above him, so nothing older is made ready yet.
  const ctx = await browser.newContext({ viewport: { width: 1584, height: 560 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  try {
    let release = () => {}, asked = 0
    const held = new Promise<void>(r => { release = r })
    await page.route(/\/messages\?.*before=/, async route => { asked++; await held; await route.continue() })
    let socket: WebSocketRoute | null = null
    await page.routeWebSocket(/\/client\/events/, (ws) => { socket = ws; ws.connectToServer() })
    await visit(page, `${owner.origin}/#/c/${th.id}`)
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    const list = page.locator('.chat-history')
    const gap = () => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
    const frames = (n: number) => page.evaluate(n => new Promise<void>(done => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
    await expect.poll(gap).toBeLessThanOrEqual(1)
    // His last move is down, so the taller window makes nothing ready by itself: the key alone asks.
    await list.focus()
    await page.keyboard.press('ArrowDown')
    await page.setViewportSize({ width: 1584, height: 1400 })
    await expect.poll(gap).toBeLessThanOrEqual(1)
    // The connection drops and comes back: the chat is loaded again, held 1.5 s, and the key is
    // pressed while that load is on its way.
    const latest = /\/messages\?(?!.*before=)/
    await page.route(latest, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue() })
    const reloading = page.waitForRequest(latest), stated = page.waitForResponse(/\/client\/state/)
    await socket!.close()
    await reloading
    // Until the hub has said how things stand the older page is asked for at once, and what was missed waits for it.
    await (await stated).finished()
    await page.waitForTimeout(300)
    expect(asked).toBe(0)
    await page.keyboard.press('ArrowUp')
    await page.unroute(latest)
    await page.getByRole('status', { name: 'Loading earlier messages' }).waitFor()
    expect(asked).toBeGreaterThan(0)
    await frames(4)
    expect(await gap()).toBeLessThanOrEqual(1)
    const during = await th.send('Arrived while the older page loads')
    await page.locator(`#m-${during.id}`).waitFor({ state: 'attached' })
    await frames(6)
    expect(await gap()).toBeLessThanOrEqual(1)
    const loaded = await list.locator('[id^="m-"]').count()
    release()
    await expect.poll(() => list.locator('[id^="m-"]').count()).toBeGreaterThan(loaded)
    await expect.poll(() => list.evaluate(el => el.dataset.prepending ?? null)).toBeNull()
    await frames(6)
    expect(await gap()).toBeLessThanOrEqual(1)
    const after = await th.send('Arrived after the older page')
    await page.locator(`#m-${after.id}`).waitFor({ state: 'attached' })
    await frames(6)
    expect(await gap()).toBeLessThanOrEqual(1)
  } finally { await ctx.close() }
}, 120_000)

// Where, from the Page Up that starts a glide, the older page already on its way is handed
// over: with the key, with the glide's first scroll event (the reader still within a few px
// of the bottom), after so many frames, so far into the 580 ms, and after it ended.
type Landing = { on: 'key' | 'scroll' } | { frames: number } | { ms: number }
const LANDINGS: Landing[] = [{ on: 'key' }, { on: 'scroll' }, { frames: 1 }, { frames: 2 }, { frames: 3 }, { ms: 100 }, { ms: 290 }, { ms: 560 }, { ms: 800 }]

test.skipIf(!ready)('a page landing at any point of a Page Up glide moves the glide with it, and Page Down lands pinned at the bottom', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Paging under load' })
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await th.send(`paging ${i}\nIts second line\nIts third`))
  const owner = await pairedDevice(hub, 'glide')
  const ctx = await browser.newContext({ viewport: { width: 1584, height: 991 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  // The older page is fetched, then held in the page until the landing point after the next Page Up.
  await page.addInitScript(() => {
    const w = window as unknown as { landing?: Landing; fetched?: boolean; landed?: number }
    let release = () => {}
    const real = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const res = await real(input, init)
      // Only the first older page is held; any after it come as they are.
      if (!String(input instanceof Request ? input.url : input).includes('before=') || w.fetched) return res
      const body = await res.arrayBuffer()
      w.fetched = true
      await new Promise<void>(r => { release = () => { w.landed = performance.now() - key; r() } })
      return new Response(body, { status: res.status, headers: res.headers })
    }
    let key = 0
    window.addEventListener('keydown', e => {
      const l = w.landing
      if (e.key !== 'PageUp' || !l) return
      key = performance.now()
      if ('on' in l && l.on === 'key') return release()
      if ('on' in l) return document.addEventListener('scroll', () => release(), { capture: true, once: true })
      let n = 0
      const tick = (now: number) => ('frames' in l ? ++n >= l.frames : now - key >= l.ms) ? release() : requestAnimationFrame(tick)
      requestAnimationFrame(tick)
    }, true)
  })
  const list = page.locator('.chat-history')
  const gap = () => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  const still = () => list.evaluate(el => new Promise<void>(r => {
    let last = el.scrollTop, n = 0
    const tick = () => { n = el.scrollTop === last ? n + 1 : 0; last = el.scrollTop; if (n > 20) r(); else requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }))
  const mark = `m-${sent.at(-1)!.id}`
  const at = () => list.evaluate((el, id) => document.getElementById(id)!.getBoundingClientRect().top - el.getBoundingClientRect().top, mark)
  const box = page.locator('.composer textarea')
  try {
    for (const landing of LANDINGS) {
      const where = JSON.stringify(landing)
      await visit(page, `${owner.origin}/#/c/${th.id}`)
      await page.reload()
      await page.locator(`#${mark}`).waitFor()
      await expect.poll(gap, { timeout: 15_000 }).toBeLessThanOrEqual(1)
      await page.evaluate(l => { (window as { landing?: Landing }).landing = l }, landing)
      // Asked for from the bottom (a click would scroll the button into view first), then back
      // at the bottom, following it, while the page is still on its way.
      await list.getByLabel('Load earlier messages').evaluate(b => (b as HTMLButtonElement).click())
      await expect.poll(() => page.evaluate(() => (window as { fetched?: boolean }).fetched ?? false), { timeout: 15_000 }).toBe(true)
      await list.evaluate(el => { el.scrollTop -= 40 })
      await frame()
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      await frame()
      expect(await gap(), where).toBeLessThanOrEqual(1)
      await box.focus()
      const before = await at()
      const step = await list.evaluate(el => el.clientHeight * 0.875)
      const tall = await list.evaluate(el => el.scrollHeight)
      await box.press('PageUp')
      // The page is held for up to 800 ms of the page's clock, then lands: 0.85 s after the key
      // on a quiet machine, and not within the default wait of one second on a busy one.
      await expect.poll(() => list.evaluate(el => el.dataset.prepending ?? null), { message: where, timeout: 15_000 }).toBeNull()
      expect(await list.evaluate(el => el.scrollHeight), where).toBeGreaterThan(tall)
      await still()
      const landed = await page.evaluate(() => (window as { landed?: number }).landed)
      expect(landed, where).toBeGreaterThanOrEqual('ms' in landing ? landing.ms : 0)
      // One page up, measured in the content: the page above moved the scroll position, not the reader.
      expect(Math.abs((await at()) - before - step), where).toBeLessThanOrEqual(1)
      await box.press('PageDown')
      await still()
      expect(await gap(), where).toBeLessThanOrEqual(1)
      expect(Math.abs((await at()) - before), where).toBeLessThanOrEqual(1)
      // Pinned again: a new message keeps the bottom, and so does the typing line right after it.
      const text = `paging after ${where}`
      await th.send(text)
      await th.sendTyping()
      await page.locator('.message', { hasText: text }).waitFor()
      await page.locator('.footer-line', { hasText: 'is working' }).waitFor()
      for (let i = 0; i < 3; i++) await frame()
      expect(await gap(), where).toBeLessThanOrEqual(1)
    }
  } finally { await ctx.close() }
}, 300_000)

test.skipIf(!ready)('an older page that fails says so, and trying again loads it', async () => {
  const th = await demo.kimaki.threads.create({ name: 'History that fails once' })
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await th.send(`failing ${i}\nIts second line\nIts third`))
  const owner = await pairedDevice(hub, 'failing')
  const ctx = await browser.newContext({ viewport: { width: 1584, height: 991 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  try {
    await visit(page, `${owner.origin}/#/c/${th.id}`)
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    const list = page.locator('.chat-history')
    const edge = list.locator('.history-edge')
    const rows = () => list.locator('[id^="m-"]').count()
    const loaded = await rows()
    // While pages load by themselves the button is not shown (MES0004); a failed page shows it.
    expect(await list.getByLabel('Load earlier messages').evaluate(b => getComputedStyle(b).opacity)).toBe('0')
    await page.route(/\/messages\?.*before=/, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'The hub could not read its history' }) }))
    // Asked for from the bottom (a click would scroll the button into view first).
    const ask = () => list.getByLabel('Load earlier messages').evaluate(b => (b as HTMLButtonElement).click())
    await ask()
    await expect.poll(() => edge.innerText()).toContain("Couldn't load earlier messages.")
    expect(await list.evaluate(el => el.dataset.prepending ?? null)).toBeNull()
    expect(await rows()).toBe(loaded)
    await page.unroute(/\/messages\?.*before=/)
    await edge.getByRole('button', { name: 'Retry' }).evaluate(b => (b as HTMLButtonElement).click())
    await expect.poll(rows).toBeGreaterThan(loaded)
    await expect.poll(() => edge.innerText()).toBe('Load earlier messages')
  } finally { await ctx.close() }
}, 120_000)

test.skipIf(!ready)('a chat opened for the first time shows its messages\' outlines until they come (MES0011)', async () => {
  const th = await demo.kimaki.threads.create({ name: 'First open skeleton' })
  for (let i = 0; i < 5; i++) await th.send(`first ${i}`)
  const owner = await pairedDevice(hub, 'first-open')
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  try {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await page.route(new RegExp(`/channels/${th.id}/messages`), async route => { await held; await route.continue() })
    await visit(page, `${owner.origin}/#/c/${th.id}`)
    await page.locator('.chat-history .history-skeleton').waitFor()
    release()
    await page.locator('.chat-history .message', { hasText: 'first 4' }).waitFor()
    await expect.poll(() => page.locator('.chat-history .history-skeleton').count()).toBe(0)
  } finally { await ctx.close() }
}, 60_000)
