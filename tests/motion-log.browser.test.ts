// The stall log's motion record on a phone: each move of 150 ms or more is logged with its frames, the
// longest gap and what landed while it ran (hub events by type, answers by route shape, no ids).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let other = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'motion-log')
  const c = await demo.kimaki.guild.channels.create({ name: 'motion-b', parent: demo.kimaki.parentId })
  for (let i = 0; i < 30; i++) await c.send(`Bravo ${i}\nA second line.`)
  other = c.id
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

type Motion = { what: string; frames: number; worst: number; dropped: number; events: Record<string, number>; fetched: Record<string, number>; also: string[]; scrolled: number; handled: number; inWorst: string[]; first?: { gap: number; wait: number; draw?: number } }
const motions = (page: Page) => page.evaluate(() => (window as unknown as { perfLog: () => { motions: Motion[] } }).perfLog().motions)

// Nothing has moved for half a second: a move that begins while another runs is logged under the first one's name.
const still = (page: Page) => page.evaluate(async () => {
  for (let since = performance.now(); performance.now() - since < 500;) {
    await new Promise(requestAnimationFrame)
    if (document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))) since = performance.now()
  }
})

test.skipIf(!ready)('a chat pushed in on a phone is logged as a move, with the answer that landed during it', async () => {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  await still(page)
  const before = (await motions(page)).length
  // A chat not loaded yet: its messages are fetched while it slides in.
  await page.evaluate((to) => { location.hash = to }, `#/c/${other}`)
  await page.locator('.chat-history .message', { hasText: 'Bravo 29' }).waitFor()
  await expect.poll(async () => (await motions(page)).length).toBeGreaterThan(before)
  const moved = (await motions(page)).slice(before)
  expect(moved.some((m) => m.frames > 5)).toBe(true)
  expect(moved.some((m) => Object.keys(m.fetched).some((r) => r === '/client/channels/:id/messages'))).toBe(true)
  // Names and numbers only: no channel id anywhere in what is kept.
  expect(JSON.stringify(await motions(page))).not.toContain(other)
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('moves that overlap are named on the first one, and a list scrolled meanwhile is counted', async () => {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  await still(page)
  const before = (await motions(page)).length
  await page.evaluate(async () => {
    const make = (cls: string) => { const el = document.createElement('div'); el.className = cls; el.style.cssText = 'position:fixed;top:0;left:0;width:40px;height:40px'; document.body.append(el); return el }
    make('first-move').animate([{ transform: 'none' }, { transform: 'translateX(100px)' }], 600)
    await new Promise((r) => setTimeout(r, 100))
    make('second-move').animate([{ opacity: 1 }, { opacity: 0 }], 300)
    document.querySelector('.messages')?.scrollBy(0, -200)
  })
  await expect.poll(async () => (await motions(page)).length).toBeGreaterThan(before)
  const m = (await motions(page)).slice(before).find((x) => x.what === 'div.first-move')!
  expect(m.also).toContain('div.second-move')
  expect(m.scrolled).toBeGreaterThan(0)
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('a move whose first frame came late says where the time went: before the page drew, or in the drawing itself', async () => {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  const run = async (name: string, where: 'before' | 'drawing') => {
    await still(page)
    await page.evaluate(([name, where]) => {
      const busy = () => { const until = performance.now() + 120; while (performance.now() < until) { /* work */ } }
      const el = document.createElement('div'); el.className = name; el.style.cssText = 'position:fixed;top:0;left:0;width:40px;height:40px'; document.body.append(el)
      el.animate([{ transform: 'none' }, { transform: 'translateX(100px)' }], 600)
      if (where === 'before') busy(); else requestAnimationFrame(busy)
    }, [name, where] as const)
    let found: Motion | undefined
    await expect.poll(async () => (found = (await motions(page)).find((x) => x.what === `div.${name}`))?.what, { timeout: 5000 }).toBe(`div.${name}`)
    return found!
  }
  const drawn = (await run('slow-to-draw', 'drawing')).first!
  expect(drawn.gap).toBeGreaterThan(100)
  expect(drawn.draw).toBeGreaterThan(115)
  expect(drawn.wait).toBeLessThan(100)
  const before = await run('slow-to-start', 'before')
  if (before.first) expect(before.first.wait).toBeGreaterThan(115)
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('a chat that waits for the hub: the wait is in its time, not in its script', async () => {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  const read = () => page.evaluate(() => ({ n: 0, ms: 0, script: 0, ...(window as unknown as { perfLog: () => { totals: Record<string, { n: number; ms: number; script: number }> } }).perfLog().totals['chat-open'] }))
  const before = await read()
  // The hub's answer to the other chat's messages comes 400 ms late.
  await page.route(`**/client/channels/${other}/messages*`, async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue() })
  await page.evaluate((to) => { location.hash = to }, `#/c/${other}`)
  await page.locator('.chat-history .message', { hasText: 'Bravo 29' }).waitFor()
  const after = await read()
  const ms = after.ms - before.ms, script = after.script - before.script
  expect(after.n - before.n).toBe(1)
  expect(ms).toBeGreaterThan(400)
  expect(script).toBeLessThan(ms - 300)
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('the chat\'s own scroll handler, slow during a move, is timed and named in the gap it made', async () => {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-history .message').first().waitFor()
  await still(page)
  const before = (await motions(page)).length
  const slowed = await page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>('.messages')!
    // The chat's handler reads the list's height: that read takes 60 ms, once per scroll event.
    // Armed from the document, which hears a scroll before React's listener on the app's root.
    const height = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!.get!
    let armed = false, slowed = 0
    Object.defineProperty(list, 'clientHeight', { configurable: true, get() {
      if (armed) { armed = false; slowed++; const until = performance.now() + 60; while (performance.now() < until) { /* work */ } }
      return height.call(list)
    } })
    document.addEventListener('scroll', (e) => { if (e.target === list) armed = true }, true)
    const el = document.createElement('div')
    el.className = 'busy-move'
    el.style.cssText = 'position:fixed;top:0;left:0;width:40px;height:40px'
    document.body.append(el)
    el.animate([{ transform: 'none' }, { transform: 'translateX(100px)' }], 500)
    await new Promise((r) => setTimeout(r, 100))
    list.scrollBy(0, -200)
    await new Promise((r) => setTimeout(r, 250))
    return slowed
  })
  expect(slowed).toBeGreaterThan(0)
  await expect.poll(async () => (await motions(page)).slice(before).some((x) => x.what === 'div.busy-move')).toBe(true)
  const m = (await motions(page)).slice(before).find((x) => x.what === 'div.busy-move')!
  // Each slowed call worked 60 ms by the clock, whatever else the machine was doing.
  expect(m.handled).toBeGreaterThanOrEqual(58 * slowed)
  expect(m.inWorst.some((x) => /^scroll handler \d+ ms$/.test(x))).toBe(true)
  await ctx.close()
}, 60_000)
