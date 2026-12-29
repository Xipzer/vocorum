// How long a chat takes from his press to its messages on the screen, and the app from its page's beginning to the place
// he left (web/src/chat-open.ts), as they reach the hub. FOLD_ENGINE=webkit runs it in the engine of the iPhone, iPad and Mac apps.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { TelemetryBatch, TelemetryEvent } from '../src/telemetry.ts'
import { behaviour, engine, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
let empty: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await f.hub.telemetry.set(true)
  for (let i = 1; i <= 20; i++) await f.demo.website.send(`Website line ${i}`)
  empty = (await f.demo.kimaki.guild.channels.create({ name: 'quiet', type: 0, parent: f.demo.kimaki.parentId })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SLOW = 1500
const dir = () => path.join(f.hub.options.paths.root, 'telemetry')
const raw = () => (fs.existsSync(dir()) ? (fs.readdirSync(dir(), { recursive: true }) as string[]).filter((n) => n.endsWith('.jsonl') && !n.endsWith('.hub.jsonl')).map((n) => fs.readFileSync(path.join(dir(), n), 'utf8')).join('') : '')
const told = (k: TelemetryEvent['k']) => raw().split('\n').filter(Boolean).flatMap((line) => (JSON.parse(line) as TelemetryBatch).events).filter((e) => e.k === k)
/** The page sends when it goes to the back; the test says so instead of waiting ten seconds. */
const sendNow = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
const next = async (p: Page, k: TelemetryEvent['k'], n: number) => {
  await expect.poll(async () => { await sendNow(p); return told(k).length }).toBeGreaterThanOrEqual(n)
  return told(k)[n - 1]!
}
const row = (p: Page, id: string) => p.locator(`.sidebar .channel-list [data-nav="${id}"], .sidebar [data-nav="${id}"]`).first()
const line = (p: Page, text = 'Website line 20') => p.locator('.chat-history').getByText(text, { exact: true })
const press = (p: Page, id: string, size: Size) => (size === 'phone' ? row(p, id).tap() : row(p, id).click())
/** The hub's answer about this chat's messages comes this much later. */
const slow = (p: Page, id: string, ms: number) => p.route(`**/client/channels/${id}/messages?*`, async (r) => { await new Promise((done) => setTimeout(done, ms)); await r.fallback().catch(() => {}) })
const list = (p: Page) => p.locator('.app > .chat .chat-header .menu').tap()

async function open(size: Size, chat: string) {
  await f.hub.telemetry.erase()
  const p = await f.page(size)
  const from = Date.now()
  await f.go(p, `#/c/${chat}`)
  await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'])).toBe('on')
  return { p, from }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a chat he presses says how long it took and where its messages came from (${size})`, async () => {
  const { p, from } = await open(size, f.demo.thread.id)
  const { kimaki, website } = f.demo
  const start = await next(p, 'app-start', 1)
  expect(start).toMatchObject({ s: 'hub', v: 'thread', m: 0 })
  expect(start.ms).toBeGreaterThan(0)
  expect(start.ms).toBeLessThanOrEqual(Date.now() - from)
  // How much of it was the page's own program.
  expect(start.c).toBeGreaterThan(0)
  expect(start.c).toBeLessThan(start.ms!)
  // The place he was at as the app began is no chat he pressed.
  expect(told('chat-open')).toEqual([])

  // From a slow hub.
  await slow(p, website.id, SLOW)
  // (Pressed while the list still comes, a chat turns round what is under way: no move of its own.)
  if (size === 'phone') { await list(p); await settle(p) }
  let at = Date.now()
  await press(p, website.id, size)
  await line(p).waitFor()
  const hub = await next(p, 'chat-open', 1)
  expect(hub).toMatchObject({ s: 'hub', v: 'channel' })
  expect(hub.c).toBeGreaterThan(0)
  expect(hub.ms).toBeGreaterThan(SLOW * 0.6)
  expect(hub.ms).toBeLessThanOrEqual(Date.now() - at)
  // The hub's page has the newest in it.
  expect(await next(p, 'chat-newest', 1)).toMatchObject({ s: 'hub', ms: hub.ms })

  // On a phone it slides in: that says how it began.
  if (size === 'phone') {
    const slides = () => told('move-start').filter((e) => /^section\.chat|> section\.chat/.test(e.n ?? ''))
    await expect.poll(async () => { await sendNow(p); return slides().length }).toBeGreaterThanOrEqual(2)
    for (const { ms, took } of slides()) {
      expect(took).toMatchObject({ press: expect.any(Number), wait: expect.any(Number), draw: expect.any(Number), whole: expect.any(Number) })
      expect(took!.whole).toBeGreaterThan(100)
      expect(ms).toBeGreaterThanOrEqual(0)
    }
    // And where the time before it went, one step after the other.
    const way = slides().map(({ took }) => (['click', 'app', 'chat', 'dom', 'laid', 'press'] as const).flatMap((step) => took?.[step] ?? []))
    expect(way.some((steps) => steps.length === 6), JSON.stringify(way)).toBe(true)
    for (const steps of way) expect(steps).toEqual(steps.toSorted((a, b) => a - b))
  }

  // Two chats whose messages are in memory, or none at all.
  if (size === 'phone') await list(p)
  await press(p, empty, size)
  expect(await next(p, 'chat-open', 2)).toMatchObject({ s: 'hub', c: 0 })
  if (size === 'phone') await list(p)
  at = Date.now()
  await press(p, website.id, size)
  await line(p).waitFor()
  const here = await next(p, 'chat-open', 3)
  expect(here).toMatchObject({ s: 'here' })
  expect(here.ms).toBeLessThanOrEqual(Date.now() - at)

  // Left before its messages came.
  await slow(p, kimaki.id, 60_000)
  if (size === 'phone') await list(p)
  at = Date.now()
  await press(p, kimaki.id, size)
  await p.waitForTimeout(700)
  if (size === 'phone') await list(p)
  else await press(p, website.id, size)
  const left = await next(p, 'chat-open', 4)
  expect(left).toMatchObject({ s: 'left' })
  expect(left.c).toBeUndefined()
  expect(left.ms).toBeGreaterThan(400)
  expect(left.ms).toBeLessThanOrEqual(Date.now() - at)

  if (process.env['CHAT_OPEN_SAYS']) fs.appendFileSync(process.env['CHAT_OPEN_SAYS'], `${engine} ${size} ${JSON.stringify([start, hub, here, left])}\n`)
  // Nothing that says which chat.
  expect(raw()).not.toMatch(/Website line|website|kimaki/)
  for (const id of [website.id, kimaki.id, empty, f.demo.thread.id]) expect(raw()).not.toContain(id)
  await p.context().close()
}, 120_000)

test.skipIf(!behaviour)('a chat he has just written in has the newest message, his own', async () => {
  const { p } = await open('desktop', f.demo.thread.id)
  await press(p, f.demo.website.id, 'desktop')
  await line(p).waitFor()
  await next(p, 'chat-newest', 1)
  // A device whose clock is ahead: the row he sees at once has a later id than the hub's copy, which takes its place.
  await p.evaluate(() => { const now = Date.now; Date.now = () => now() + 5000 })
  await p.locator('.composer textarea').fill('A line of his own')
  await p.keyboard.press('Enter')
  await line(p, 'A line of his own').waitFor()
  await p.waitForTimeout(1500)
  await press(p, f.demo.thread.id, 'desktop')
  await next(p, 'chat-newest', 2)
  await press(p, f.demo.website.id, 'desktop')
  const opened = await next(p, 'chat-open', 3)
  expect(await next(p, 'chat-newest', 3)).toMatchObject({ s: opened.s, ms: opened.ms })
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('messages this device kept stand before a slow hub has answered, and are told once', async () => {
  const { p } = await open('desktop', f.demo.website.id)
  await line(p).waitFor()
  await next(p, 'app-start', 1)
  await p.waitForTimeout(2500) // the chat's own page (message-cache.ts)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.reload()
  await next(p, 'app-start', 2)
  await f.demo.website.send('Website line 21')
  await slow(p, f.demo.website.id, 6000)
  const before = told('chat-open').length, newer = told('chat-newest').length
  await press(p, f.demo.website.id, 'desktop')
  await line(p).waitFor()
  const kept = await next(p, 'chat-open', before + 1)
  expect(kept).toMatchObject({ s: 'kept', v: 'channel' })
  expect(kept.c).toBeGreaterThan(0)
  // What came since is there only with the hub's answer.
  expect(told('chat-newest')).toHaveLength(newer)
  await line(p, 'Website line 21').waitFor()
  const newest = await next(p, 'chat-newest', newer + 1)
  expect(newest).toMatchObject({ s: 'kept' })
  expect(Math.abs(newest.t - kept.t)).toBeLessThan(20)
  expect(newest.ms).toBeGreaterThan(5000)
  expect(told('chat-open')).toHaveLength(before + 1)
  // Gone before it came.
  await p.unroute(`**/client/channels/${f.demo.website.id}/messages?*`)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.reload()
  await p.getByText('The reducer skipped turns with').waitFor()
  await slow(p, f.demo.website.id, 6000)
  await press(p, f.demo.website.id, 'desktop')
  await line(p).waitFor()
  await p.waitForTimeout(400)
  await press(p, f.demo.thread.id, 'desktop')
  await expect.poll(async () => { await sendNow(p); return told('chat-newest').some((e) => e.s === 'left') }).toBe(true)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a place that changes with no press of his is none, an alert he tapped is one', async () => {
  const { p } = await open('desktop', f.demo.thread.id)
  await press(p, f.demo.website.id, 'desktop')
  await next(p, 'chat-open', 1)
  await p.waitForTimeout(1700)
  await p.evaluate(() => history.back())
  await p.getByText('The reducer skipped turns with').waitFor()
  await p.waitForTimeout(500)
  await sendNow(p)
  await p.waitForTimeout(500)
  expect(told('chat-open')).toHaveLength(1)
  // As the app around the page brings him to it.
  const message = (await f.demo.website.messages.fetch({ limit: 21 })).last()!.id
  await p.evaluate((to) => { location.hash = to }, `#/c/${f.demo.website.id}/${message}`)
  expect(await next(p, 'chat-open', 2)).toMatchObject({ s: 'here', v: 'channel' })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a thread he opens beside its channel is a chat he pressed', async () => {
  const { p } = await open('desktop', f.demo.kimaki.id)
  await p.locator(`.chat-history a.thread-card[href="#/c/${f.demo.thread.id}"]`).click()
  await p.locator('.split-panel').getByText('The reducer skipped turns with').waitFor()
  const beside = await next(p, 'chat-open', 1)
  expect(beside).toMatchObject({ s: 'hub' })
  expect(beside.c).toBeGreaterThan(0)
  // Opened whole from there, its messages are in memory.
  await press(p, f.demo.thread.id, 'desktop')
  expect(await next(p, 'chat-open', 2)).toMatchObject({ s: 'here', v: 'thread' })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('an app opened with no hub in reach stands on what the device kept; one that was put away meanwhile is not told', async () => {
  const { p } = await open('desktop', f.demo.website.id)
  await line(p).waitFor()
  await p.waitForTimeout(2500)
  await p.evaluate(() => { const now = performance.now.bind(performance); performance.now = () => now() + 120_000; window.dispatchEvent(new Event('pagehide')) })
  await p.waitForTimeout(1500)
  await p.route('**/client/**', (r) => r.abort())
  await p.reload()
  await line(p).waitFor()
  await p.waitForTimeout(500)
  await p.unroute('**/client/**')
  const kept = (await next(p, 'app-start', 2))
  expect(kept).toMatchObject({ s: 'kept', m: 0 })
  await p.addInitScript(() => {
    let state = 'visible'
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => state })
    addEventListener('DOMContentLoaded', () => { state = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); state = 'visible'; document.dispatchEvent(new Event('visibilitychange')) })
  })
  await p.reload()
  await line(p).waitFor()
  await p.waitForTimeout(500)
  await sendNow(p)
  await p.waitForTimeout(500)
  expect(told('app-start')).toHaveLength(2)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('an opening nobody sees is not timed: nothing of it waits for a frame that does not come', async () => {
  const { p } = await open('desktop', f.demo.thread.id)
  const { kimaki, website } = f.demo
  await line(p, 'Website line 20').waitFor({ state: 'detached' })
  // Out of sight: the page is told, and gets no frame until it is seen again.
  await p.evaluate(() => {
    const w = window as unknown as { waits: Map<number, FrameRequestCallback>; seen: () => void }, frame = window.requestAnimationFrame.bind(window), drop = window.cancelAnimationFrame.bind(window)
    let hidden = true, held = -1
    w.waits = new Map()
    window.requestAnimationFrame = (run) => (hidden ? (w.waits.set(held, run), held--) : frame(run))
    window.cancelAnimationFrame = (id) => { if (!w.waits.delete(id)) drop(id) }
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    w.seen = () => { hidden = false; for (const run of w.waits.values()) frame(run); w.waits.clear(); document.dispatchEvent(new Event('visibilitychange')) }
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const opened = async (id: string, words: string) => {
    await p.evaluate((id) => { window.dispatchEvent(new PointerEvent('pointerup')); location.hash = `#/c/${id}` }, id)
    await line(p, words).waitFor({ state: 'attached' })
    return p.evaluate(() => (window as unknown as { waits: Map<number, unknown> }).waits.size)
  }
  await f.demo.kimaki.send('Kimaki line')
  const both = async () => { await opened(kimaki.id, 'Kimaki line'); return opened(website.id, 'Website line 20') }
  const once = await both()
  for (let i = 0; i < 4; i++) await both()
  // The page has others that wait, always the same few.
  expect(await both()).toBeLessThanOrEqual(once)
  await sendNow(p)
  expect(told('chat-open')).toEqual([])
  // Seen again, the next one is timed as ever.
  await p.evaluate(() => (window as unknown as { seen: () => void }).seen())
  await press(p, kimaki.id, 'desktop')
  await line(p, 'Kimaki line').waitFor()
  expect(await next(p, 'chat-open', 1)).toMatchObject({ v: 'channel' })
}, 60_000)
