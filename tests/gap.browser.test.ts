// Waking a device that was showing a thread which moved on, as Discord does: the reader's view
// stays, only the newest page is fetched, and if it does not reach what was loaded a
// "Load more messages" bar marks the gap, loaded only on request. Opening a thread never gaps.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
// Evidence: GAP_SHOTS=<dir> GAP_SHOTS_PREFIX=before|after saves the woken view.
const shots = process.env['GAP_SHOTS']

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let n = 0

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

const DESKTOP = { width: 1584, height: 991 }
const PHONE = { width: 390, height: 844 }
const line = (label: string) => `${label}\nThe second line of ${label}.\nAnd a third line, so the thread runs several screens.`

async function thread(count: number) {
  const th = await demo.kimaki.threads.create({ name: `Woken thread ${++n}` })
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`Before ${i}`)))
  return { th, sent }
}
async function post(th: Awaited<ReturnType<typeof thread>>['th'], count: number, label: string) {
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`${label} ${i}`)))
  return sent
}

// A device whose event socket can be cut and held closed: the sleep.
async function device(viewport: { width: number; height: number }, channelId: string, init?: () => void) {
  const name = `gap-${++n}`, owner = await pairedDevice(hub, name)
  const touch = viewport.width < 600
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  if (init) await page.addInitScript(init)
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, connects = 0
  await page.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
    server.onMessage(raw => {
      const frame = JSON.parse(String(raw)) as { t: string; d?: { id?: string } }
      if (frame.t === 'HELLO') connects++
      client.send(raw)
      if (frame.t === 'MESSAGE_CREATE' && frame.d?.id) live.add(frame.d.id)
    })
  })
  // A live message has been handed to the page, and the page has had a frame to apply it.
  const live = new Set<string>()
  const delivered = async (id: string) => {
    await waitFor(() => live.has(id))
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())))
  }
  await visit(page, `${owner.origin}/#/c/${channelId}`)
  await page.locator('.chat-history .message').first().waitFor()
  await waitFor(() => connects > 0)
  await expect.poll(() => fromBottom(page)).toBeLessThan(4)
  const sleep = async () => {
    gate = new Promise<void>(r => { resume = r })
    await cut()
    await waitFor(() => !hub.events.connections().some(d => d.name === name))
  }
  // The socket is back; what the page then loads is the caller's to wait for.
  const reconnect = async () => {
    const before = connects
    resume()
    await waitFor(() => connects > before)
  }
  const wake = async (newest: string) => {
    await reconnect()
    await page.locator(`#m-${newest}`).waitFor({ state: 'attached' })
    await page.waitForTimeout(300)
  }
  return { page, sleep, reconnect, wake, delivered, hellos: () => connects, sockets: () => hub.events.connections().filter(d => d.name === name).length, close: () => ctx.close() }
}

const fromBottom = (page: Page) => page.locator('.messages').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
const top = (page: Page, id: string) => page.locator(`#m-${id}`).evaluate(el => Math.round(el.getBoundingClientRect().top))
const scrollTo = (page: Page, id: string, block: ScrollLogicalPosition) => page.locator(`#m-${id}`).evaluate((el, block) => el.scrollIntoView({ block }), block)
const shown = (page: Page, id: string) => page.locator(`#m-${id}`).count()
const readTo = async (channelId: string) => (await hub.store.readState(t.config.ownerUserId))[channelId]
// Time on the page's own timers (the app batches its read receipts on these).
const pageWait = (page: Page, ms: number) => page.evaluate(ms => new Promise<void>(done => setTimeout(done, ms)), ms)
// Holds the page's state reloads until released, as a slow link does after a wake.
async function holdState(page: Page) {
  let release = () => {}, asked = 0
  const held = new Promise<void>(r => { release = r })
  // Every held request is let through before the route goes, so none is continued twice.
  const passing: Promise<void>[] = []
  await page.route('**/client/state', route => { asked++; passing.push(held.then(() => route.continue())) })
  return { asked: () => asked, release: async () => { release(); await Promise.all(passing); await page.unroute('**/client/state') } }
}
const shot = async (page: Page, what: string) => {
  if (!shots) return
  const { width, height } = page.viewportSize()!
  await page.screenshot({ path: path.join(shots, `${process.env['GAP_SHOTS_PREFIX'] ?? 'after'}-${what}-${width}x${height}.png`) })
}

for (const viewport of [DESKTOP, PHONE]) {
  test.skipIf(!ready)(`${viewport.width}px: scrolled up, more than a page arrives while asleep: the view holds and a gap bar loads the rest`, async () => {
    const { th, sent } = await thread(60)
    const d = await device(viewport, th.id)
    const { page } = d
    try {
      // Read to the end, then back a little: the reader is somewhere in the middle.
      await scrollTo(page, sent[40]!.id, 'start')
      await expect.poll(() => fromBottom(page)).toBeGreaterThan(200)
      const held = await top(page, sent[40]!.id)
      await d.sleep()
      const away = await post(th, 70, 'Away')
      await d.wake(away.at(-1)!.id)
      await shot(page, 'scrolled')
      expect(Math.abs(await top(page, sent[40]!.id) - held)).toBeLessThanOrEqual(2)
      // Everything that was loaded is still there, then the gap, then the newest page.
      expect(await page.locator(`#m-${sent[10]!.id}`).count()).toBe(1)
      const bar = page.locator('.gap-bar')
      await expect.poll(() => bar.count()).toBe(1)
      expect(await bar.innerText()).toBe('Load more messages')
      expect(await page.locator(`#m-${away[0]!.id}`).count()).toBe(0)
      expect(await page.locator(`#m-${away[20]!.id}`).count()).toBe(1)
      // Right under the last message from before the sleep (a row, or a group that holds it).
      expect(await bar.evaluate((el, id) => { const above = el.previousElementSibling; return above !== null && (above.id === `m-${id}` || above.querySelector(`#m-${id}`) !== null) }, sent.at(-1)!.id)).toBe(true)
      // Unread across the gap: the count says there are more than are loaded.
      await scrollTo(page, away[30]!.id, 'start')
      await expect.poll(() => page.locator('.new-bar-jump').innerText()).toMatch(/^50\+ new messages since/)
      // Loading the gap keeps the bar's place: the message above it does not move.
      await bar.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(100)
      await shot(page, 'bar')
      const above = await top(page, sent.at(-1)!.id)
      await bar.getByRole('button', { name: 'Load more messages' }).click()
      await expect.poll(() => bar.count()).toBe(0)
      expect(Math.abs(await top(page, sent.at(-1)!.id) - above)).toBeLessThanOrEqual(2)
      for (const m of away) expect(await page.locator(`#m-${m.id}`).count()).toBe(1)
      await scrollTo(page, away[30]!.id, 'start')
      await expect.poll(() => page.locator('.new-bar-jump').innerText()).toMatch(/^70 new messages since/)
    } finally { await d.close() }
  }, 120_000)

  test.skipIf(!ready)(`${viewport.width}px: at the bottom when it slept, the reader stays put and the jump control shows; opening the thread again has no gap`, async () => {
    const { th, sent } = await thread(55)
    const other = await thread(3)
    const d = await device(viewport, th.id)
    const { page } = d
    try {
      const held = await top(page, sent.at(-1)!.id)
      await d.sleep()
      const away = await post(th, 70, 'Away')
      await d.wake(away.at(-1)!.id)
      await shot(page, 'bottom')
      expect(Math.abs(await top(page, sent.at(-1)!.id) - held)).toBeLessThanOrEqual(2)
      await expect.poll(() => page.locator('.gap-bar').count()).toBe(1)
      expect(await fromBottom(page)).toBeGreaterThan(200)
      const jump = viewport === PHONE ? page.locator('.present-button') : page.locator('.present-bar')
      await expect.poll(() => jump.isVisible()).toBe(true)
      // Switching away and back: a fresh load from the newest, no gap.
      await page.evaluate(id => { location.hash = `#/c/${id}` }, other.th.id)
      await page.locator(`#m-${other.sent.at(-1)!.id}`).waitFor()
      await page.evaluate(id => { location.hash = `#/c/${id}` }, th.id)
      await page.locator(`#m-${away.at(-1)!.id}`).waitFor()
      await page.waitForTimeout(300)
      expect(await page.locator('.gap-bar').count()).toBe(0)
      // A hidden thread that moved on during a sleep opens fresh too.
      await page.evaluate(id => { location.hash = `#/c/${id}` }, other.th.id)
      await page.locator(`#m-${other.sent.at(-1)!.id}`).waitFor()
      await d.sleep()
      const later = await post(th, 70, 'Later')
      await d.wake(other.sent.at(-1)!.id)
      await page.evaluate(id => { location.hash = `#/c/${id}` }, th.id)
      await page.locator(`#m-${later.at(-1)!.id}`).waitFor()
      await page.waitForTimeout(300)
      expect(await page.locator('.gap-bar').count()).toBe(0)
    } finally { await d.close() }
  }, 120_000)
}

test.skipIf(!ready)('a page or less arrives while asleep: it joins the loaded messages with no gap, at the bottom or scrolled up', async () => {
  const { th, sent } = await thread(55)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await d.sleep()
    const few = await post(th, 5, 'Few')
    await d.wake(few.at(-1)!.id)
    expect(await page.locator('.gap-bar').count()).toBe(0)
    await expect.poll(() => fromBottom(page)).toBeLessThan(4)
    await scrollTo(page, sent[30]!.id, 'start')
    await expect.poll(() => fromBottom(page)).toBeGreaterThan(200)
    const held = await top(page, sent[30]!.id)
    await d.sleep()
    const more = await post(th, 20, 'More')
    await d.wake(more.at(-1)!.id)
    expect(await page.locator('.gap-bar').count()).toBe(0)
    expect(Math.abs(await top(page, sent[30]!.id) - held)).toBeLessThanOrEqual(2)
    // What was loaded before the newest page is kept.
    expect(await page.locator(`#m-${sent[10]!.id}`).count()).toBe(1)
  } finally { await d.close() }
}, 120_000)

// Live messages flow again as soon as the socket is back, before the newest page is fetched.
// One of them is in the list and in that page, which must not pass for the page reaching
// what was loaded: everything between the two is still missing.
for (const where of ['scrolled up', 'at the bottom'] as const) {
  test.skipIf(!ready)(`${where}: a live message before the catch-up page does not hide the gap, move the reader or mark anything read`, async () => {
    const { th, sent } = await thread(60)
    const d = await device(DESKTOP, th.id)
    const { page } = d
    try {
      const mark = where === 'scrolled up' ? sent[40]! : sent.at(-1)!
      if (where === 'scrolled up') {
        await scrollTo(page, mark.id, 'start')
        await expect.poll(() => fromBottom(page)).toBeGreaterThan(200)
      }
      // Read to the end before the sleep, on the hub too.
      await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(sent.at(-1)!.id)
      const held = await top(page, mark.id)
      await d.sleep()
      const away = await post(th, 70, 'Away')
      const state = await holdState(page)
      await d.reconnect()
      await waitFor(() => state.asked() > 0)
      const live = await th.send(line('Live during the catch-up'))
      await page.locator(`#m-${live.id}`).waitFor({ state: 'attached' })
      await state.release()
      await page.locator(`#m-${away.at(-1)!.id}`).waitFor({ state: 'attached' })
      const bar = page.locator('.gap-bar')
      await expect.poll(() => bar.count()).toBe(1)
      expect(await shown(page, away[0]!.id)).toBe(0)
      expect(await shown(page, away[30]!.id)).toBe(1)
      expect(await shown(page, live.id)).toBe(1)
      expect(await bar.evaluate((el, id) => el.previousElementSibling?.id === `m-${id}`, sent.at(-1)!.id)).toBe(true)
      // The reader is where they were, and nothing past the gap counts as read.
      expect(Math.abs(await top(page, mark.id) - held)).toBeLessThanOrEqual(2)
      await pageWait(page, 1000)
      expect(Math.abs(await top(page, mark.id) - held)).toBeLessThanOrEqual(2)
      expect(await readTo(th.id)).toBe(sent.at(-1)!.id)
    } finally { await d.close() }
  }, 120_000)
}

test.skipIf(!ready)('at the bottom, a page or less missed and a live message before the catch-up page: all of it joins in order, followed and read', async () => {
  const { th, sent } = await thread(55)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(sent.at(-1)!.id)
    await d.sleep()
    const few = await post(th, 5, 'Few')
    const state = await holdState(page)
    await d.reconnect()
    await waitFor(() => state.asked() > 0)
    const live = await th.send(line('Live during the catch-up'))
    await page.locator(`#m-${live.id}`).waitFor({ state: 'attached' })
    await state.release()
    // Never the live one alone under what was loaded: it shows with the ones before it.
    expect(await Promise.all(few.map(m => shown(page, m.id)))).toEqual([1, 1, 1, 1, 1])
    expect(await page.locator('.gap-bar').count()).toBe(0)
    await expect.poll(() => fromBottom(page)).toBeLessThan(4)
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(live.id)
    const order = await page.locator('.chat-history [id^="m-"]').evaluateAll(rows => rows.slice(-7).map(r => r.id.slice(2)))
    expect(order).toEqual([sent.at(-1)!.id, ...few.map(m => m.id), live.id])
  } finally { await d.close() }
}, 120_000)

test.skipIf(!ready)('a reconnect while an older page is on its way: what was missed loads once that page is in', async () => {
  const { th } = await thread(120)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    let release = () => {}, asked = 0
    const held = new Promise<void>(r => { release = r })
    await page.route(/\/messages\?.*before=/, async route => { asked++; await held; await route.continue() })
    // Asked for from the bottom (a click would scroll the button into view first).
    await page.locator('.chat-history').getByLabel('Load earlier messages').evaluate(b => (b as HTMLButtonElement).click())
    await waitFor(() => asked > 0)
    await d.sleep()
    const missed = await post(th, 5, 'Missed')
    const state = page.waitForResponse(r => r.url().endsWith('/client/state'))
    await d.reconnect()
    await state
    const loaded = await page.locator('.chat-history [id^="m-"]').count()
    release()
    await expect.poll(() => page.locator('.chat-history [id^="m-"]').count(), { timeout: 10_000 }).toBeGreaterThan(loaded)
    // With no further message to prompt it.
    await expect.poll(() => Promise.all(missed.map(m => shown(page, m.id))), { timeout: 10_000 }).toEqual([1, 1, 1, 1, 1])
    expect(await page.locator('.gap-bar').count()).toBe(0)
  } finally { await d.close() }
}, 120_000)

test.skipIf(!ready)('reconnect removes the deleted last row but keeps a message arriving after the history read', async () => {
  const { th, sent } = await thread(3)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const removed = sent.at(-1)!
    await page.locator(`#m-${removed.id}`).waitFor()
    await d.sleep()
    await removed.delete()
    let read = false
    await page.route(newestPage(th.id), async route => {
      const response = await route.fetch()
      read = true
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    await d.reconnect()
    await waitFor(() => read)
    const late = await th.send('Arrived after the read')
    await d.delivered(late.id)
    release()
    await page.locator(`#m-${late.id}`).waitFor()
    await expect.poll(() => shown(page, removed.id)).toBe(0)
    expect(await shown(page, sent[1]!.id)).toBe(1)
    expect(await shown(page, late.id)).toBe(1)
  } finally { release(); await d.close() }
}, 60_000)

test.skipIf(!ready)('a background state reload cannot acknowledge an edit missed by a sleeping chat', async () => {
  const changed = await thread(3), unchanged = await thread(3), active = await thread(3)
  const d = await device(DESKTOP, changed.th.id)
  const { page } = d
  try {
    for (const { th, sent } of [unchanged, active]) {
      await page.evaluate(id => { location.hash = `#/c/${id}` }, th.id)
      await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    }
    // A permissions refresh is in flight when the socket goes away. It reads
    // the new mutation count but never reads the corresponding messages.
    const background = await holdState(page)
    hub.events.send('ACCESS_CHANGED', { guild_id: changed.th.guildId })
    await waitFor(() => background.asked() > 0)
    await d.sleep()
    await changed.sent[0]!.edit('Corrected while offline')
    const loaded = page.waitForResponse(r => r.url().endsWith('/client/state') && r.ok())
    await background.release()
    const state = await (await loaded).json()
    expect(state.history.versions[changed.th.id]).toBeGreaterThan(state.history.versions[unchanged.th.id])
    const reads: string[] = []
    page.on('request', r => {
      if (r.method() !== 'GET') return
      for (const { th } of [active, changed, unchanged]) if (newestPage(th.id)(new URL(r.url()))) reads.push(th.id)
    })
    await d.reconnect()
    await expect.poll(() => reads).toEqual([active.th.id, changed.th.id])
    await page.evaluate(id => { location.hash = `#/c/${id}` }, changed.th.id)
    await page.locator(`#m-${changed.sent[0]!.id}`).getByText('Corrected while offline').waitFor()
    expect(reads).toEqual([active.th.id, changed.th.id])
  } finally { await d.close() }
}, 60_000)

test.skipIf(!ready)('a state reload that fails at the reconnect does not hold back the messages, and is tried again', async () => {
  const { th } = await thread(20)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await d.sleep()
    const missed = await post(th, 5, 'Missed')
    await page.route('**/client/state', route => route.abort(), { times: 1 })
    const failed = page.waitForEvent('requestfailed', r => r.url().endsWith('/client/state'))
    const again = page.waitForResponse(r => r.url().endsWith('/client/state') && r.ok(), { timeout: 20_000 })
    await d.reconnect()
    await failed
    await expect.poll(() => Promise.all(missed.map(m => shown(page, m.id))), { timeout: 10_000 }).toEqual([1, 1, 1, 1, 1])
    await again
  } finally { await d.close() }
}, 120_000)

// A thread's board travels on a message the chat does not show. When that is the newest one
// loaded at the sleep, the gap is recorded after a message with no row of its own.
test.skipIf(!ready)('the newest loaded message is a hidden board carrier: the gap bar still shows, under the last message on screen', async () => {
  const { th, sent } = await thread(60)
  const carrier = await th.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: Buffer.from('---\npanel: board\ntitle: Plan\nv: 1\n---\n## Now\nWorking.\n') }] })
  const probe = await pairedDevice(hub, `probe-${++n}`)
  await waitFor(async () => (await probe.json(`/client/threads/${th.id}/panels`)).board?.versions.at(-1)?.v === 1)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    expect(await shown(page, carrier.id)).toBe(0)
    expect((await probe.json(`/client/channels/${th.id}/messages?limit=1`)).messages[0]).toMatchObject({ id: carrier.id, board_carrier: true })
    await d.sleep()
    const away = await post(th, 70, 'Away')
    await d.wake(away.at(-1)!.id)
    const bar = page.locator('.gap-bar')
    await expect.poll(() => bar.count()).toBe(1)
    expect(await shown(page, away[0]!.id)).toBe(0)
    expect(await bar.evaluate((el, id) => el.previousElementSibling?.id === `m-${id}`, sent.at(-1)!.id)).toBe(true)
    await bar.getByRole('button', { name: 'Load more messages' }).click()
    await expect.poll(() => bar.count()).toBe(0)
    for (const m of away) expect(await shown(page, m.id)).toBe(1)
  } finally { await d.close() }
}, 120_000)

test.skipIf(!ready)('a message that arrives while a thread\'s first page is on its way is kept', async () => {
  const { th, sent } = await thread(10)
  const other = await thread(3)
  const d = await device(DESKTOP, other.th.id)
  const { page } = d
  try {
    // The first page is answered with what the hub had before the message, and held meanwhile.
    let taken = () => {}, release = () => {}
    const snapshot = new Promise<void>(r => { taken = r }), released = new Promise<void>(r => { release = r })
    await page.route(u => u.pathname === `/client/channels/${th.id}/messages` && !u.searchParams.has('before') && !u.searchParams.has('after'), async route => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      taken()
      await released
      await route.fulfill({ response })
    }, { times: 1 })
    await page.evaluate(id => { location.hash = `#/c/${id}` }, th.id)
    await snapshot
    const during = await th.send(line('Arrived during the first load'))
    await d.delivered(during.id)
    release()
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await expect.poll(() => shown(page, during.id)).toBe(1)
    await expect.poll(() => fromBottom(page)).toBeLessThan(4)
  } finally { await d.close() }
}, 60_000)

// Coming back to the page while the socket is closed: the browser says the page is visible
// again while the timer that reopens the socket is still pending.
test.skipIf(!ready)('waking the page with the socket closed opens one socket, and an event is applied once', async () => {
  const { th, sent } = await thread(5)
  const d = await device(DESKTOP, th.id, () => {
    const Real = window.WebSocket
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        // After the app has seen the close (and set its timer), the page is visible again.
        this.addEventListener('close', () => setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 0))
      }
    } as typeof WebSocket
  })
  const { page } = d
  try {
    const before = d.hellos()
    await d.sleep()
    await d.reconnect()
    // On the page's own clock, well past the 500 ms the pending timer had left.
    await pageWait(page, 1500)
    expect(d.hellos() - before).toBe(1)
    expect(d.sockets()).toBe(1)
    await sent.at(-1)!.react('👍')
    const count = page.locator(`#m-${sent.at(-1)!.id} .reaction:not(.add) .num`)
    await count.waitFor()
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await count.innerText()).toBe('1')
  } finally { await d.close() }
}, 60_000)

// One load at a time for a thread. A gap asked for while an older page is on its way must not
// undo that page's hold: when it lands above, what is on screen stays where it is.
test.skipIf(!ready)('a gap asked for while an older page is on its way: the older page still lands without moving the view, and the gap loads afterwards', async () => {
  const { th, sent } = await thread(60)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await scrollTo(page, sent[40]!.id, 'start')
    await expect.poll(() => fromBottom(page)).toBeGreaterThan(200)
    await d.sleep()
    const away = await post(th, 70, 'Away')
    await d.wake(away.at(-1)!.id)
    const bar = page.locator('.gap-bar')
    await expect.poll(() => bar.count()).toBe(1)
    let release = () => {}, asked = 0
    const held = new Promise<void>(r => { release = r })
    await page.route(/\/messages\?.*before=/, async route => { asked++; await held; await route.continue() })
    const list = page.locator('.chat-history')
    // Both asked for without moving the view (a real click scrolls its button into view first).
    await list.getByLabel('Load earlier messages').evaluate(b => (b as HTMLButtonElement).click())
    await waitFor(() => asked > 0)
    await page.getByRole('status', { name: 'Loading earlier messages' }).waitFor()
    await bar.locator('button').evaluate(b => (b as HTMLButtonElement).click())
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    const held40 = await top(page, sent[40]!.id)
    const loaded = await list.locator('[id^="m-"]').count()
    release()
    await expect.poll(() => list.locator('[id^="m-"]').count()).toBeGreaterThan(loaded)
    await expect.poll(() => list.evaluate(el => el.dataset.prepending ?? null)).toBeNull()
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(Math.abs(await top(page, sent[40]!.id) - held40)).toBeLessThanOrEqual(1)
    // The gap is still there to load.
    expect(await bar.count()).toBe(1)
    await bar.getByRole('button', { name: 'Load more messages' }).click()
    await expect.poll(() => bar.count()).toBe(0)
    for (const m of away) expect(await shown(page, m.id)).toBe(1)
  } finally { await d.close() }
}, 120_000)

// The newest page of a thread: what the catch-up after a wake asks for.
const newestPage = (channelId: string) => (url: URL) => url.pathname === `/client/channels/${channelId}/messages` && !url.searchParams.has('before') && !url.searchParams.has('after')
const gapUnder = (page: Page, id: string) => page.locator('.gap-bar').evaluate((el, id) => el.previousElementSibling?.id === `m-${id}`, id)

test.skipIf(!ready)('the catch-up fails twice after a wake: live messages show behind a gap bar, nothing is read across it, and it is tried again until it lands', async () => {
  const { th, sent } = await thread(60)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    const last = sent.at(-1)!
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(last.id)
    const held = await top(page, last.id)
    await d.sleep()
    const away = await post(th, 70, 'Away')
    // The hub answers the catch-up with an error twice, then as it should.
    const tries: number[] = []
    await page.route(newestPage(th.id), route => {
      if (route.request().method() !== 'GET') return route.continue()
      tries.push(Date.now())
      return tries.length <= 2 ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'The hub is busy' }) }) : route.continue()
    })
    const failed = page.waitForResponse(r => newestPage(th.id)(new URL(r.url())) && r.status() === 500)
    await d.reconnect()
    await failed
    // A message from someone else now: it is not held back for a catch-up that failed.
    const live = await th.send(line('Live after the failure'))
    await page.locator(`#m-${live.id}`).waitFor({ state: 'attached' })
    const bar = page.locator('.gap-bar')
    await expect.poll(() => bar.count()).toBe(1)
    expect(await gapUnder(page, last.id)).toBe(true)
    expect(await shown(page, away[0]!.id)).toBe(0)
    expect(Math.abs(await top(page, last.id) - held)).toBeLessThanOrEqual(2)
    // Tried again by itself, 2 s and then 4 s later, until the newest page is in.
    await page.locator(`#m-${away.at(-1)!.id}`).waitFor({ state: 'attached', timeout: 30_000 })
    expect(tries.length).toBe(3)
    expect(tries[1]! - tries[0]!).toBeGreaterThanOrEqual(1900)
    expect(tries[2]! - tries[1]!).toBeGreaterThanOrEqual(3900)
    // More than a page was missed: the bar now stands where the hole really is.
    await expect.poll(() => bar.count()).toBe(1)
    expect(await gapUnder(page, last.id)).toBe(true)
    expect([await shown(page, away[0]!.id), await shown(page, away[30]!.id), await shown(page, live.id)]).toEqual([0, 1, 1])
    expect(Math.abs(await top(page, last.id) - held)).toBeLessThanOrEqual(2)
    // Nothing was read across the hole, and no further try follows the one that landed.
    await pageWait(page, 1000)
    expect(await readTo(th.id)).toBe(last.id)
    expect(tries.length).toBe(3)
    await bar.getByRole('button', { name: 'Load more messages' }).click()
    await expect.poll(() => bar.count()).toBe(0)
    for (const m of away) expect(await shown(page, m.id)).toBe(1)
    // The reader goes to the newest message themselves: now it is read.
    await page.locator('.chat-history').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(live.id)
  } finally { await d.close() }
}, 120_000)

test.skipIf(!ready)('the catch-up never answers: a held message shows within a bounded time behind a gap bar that loads what was missed', async () => {
  const { th, sent } = await thread(60)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  let answer = () => {}
  try {
    const last = sent.at(-1)!
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(last.id)
    const held = await top(page, last.id)
    await d.sleep()
    const away = await post(th, 70, 'Away')
    let asked = 0
    const never = new Promise<void>(r => { answer = r })
    await page.route(newestPage(th.id), async route => {
      if (route.request().method() !== 'GET') return route.continue()
      asked++
      await never
      await route.abort().catch(() => {})
    })
    await d.reconnect()
    await waitFor(() => asked > 0)
    const live = await th.send(line('Live while the catch-up hangs'))
    await d.delivered(live.id)
    // Held back for the catch-up at first, then shown: on the page's clock, within the bound.
    expect(await shown(page, live.id)).toBe(0)
    const waited = await page.evaluate(id => new Promise<number>(done => {
      const from = performance.now()
      const look = () => (document.getElementById(`m-${id}`) ? done(performance.now() - from) : requestAnimationFrame(look))
      look()
    }), live.id)
    expect(waited).toBeLessThan(8000)
    const bar = page.locator('.gap-bar')
    await expect.poll(() => bar.count()).toBe(1)
    expect(await gapUnder(page, last.id)).toBe(true)
    expect(await shown(page, away[0]!.id)).toBe(0)
    expect(Math.abs(await top(page, last.id) - held)).toBeLessThanOrEqual(2)
    // The try that hangs is given up, so the bar can load the hole; and it is tried again.
    await bar.locator('button:enabled').click({ timeout: 45_000 })
    await expect.poll(() => bar.count(), { timeout: 15_000 }).toBe(0)
    for (const m of away) expect(await shown(page, m.id)).toBe(1)
    expect(await shown(page, live.id)).toBe(1)
    expect(asked).toBeGreaterThanOrEqual(1)
    // Nothing was read by the app: the reader is where they were.
    expect(await readTo(th.id)).toBe(last.id)
    // Everything after what they had is loaded now, so going to the newest message reads it.
    await page.locator('.chat-history').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect.poll(() => readTo(th.id), { timeout: 15_000 }).toBe(live.id)
  } finally { answer(); await d.close() }
}, 120_000)

test.skipIf(!ready)('a failed catch-up is not tried again once its chat is closed', async () => {
  const { th } = await thread(20)
  const other = await thread(3)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await d.sleep()
    await post(th, 5, 'Missed')
    let asked = 0
    await page.route(newestPage(th.id), route => {
      if (route.request().method() !== 'GET') return route.continue()
      asked++
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'The hub is busy' }) })
    })
    const failed = page.waitForResponse(r => newestPage(th.id)(new URL(r.url())) && r.status() === 500)
    await d.reconnect()
    await failed
    await page.evaluate(id => { location.hash = `#/c/${id}` }, other.th.id)
    await page.locator(`#m-${other.sent.at(-1)!.id}`).waitFor()
    const before = asked
    // Past the 2 s the next try was due in, on the page's clock.
    await pageWait(page, 3000)
    expect(asked).toBe(before)
  } finally { await d.close() }
}, 60_000)

// Mark unread counts the mentions after the new read position. Across a gap the loaded
// messages cannot say how many there are: the hub is asked, and the row shows its count.
test.skipIf(!ready)('Mark unread before a gap counts the mentions inside it too, as the hub does', async () => {
  const { th, sent } = await thread(60)
  const d = await device(DESKTOP, th.id)
  const { page } = d
  try {
    await scrollTo(page, sent[40]!.id, 'start')
    await expect.poll(() => fromBottom(page)).toBeGreaterThan(200)
    await d.sleep()
    const me = `<@${t.config.ownerUserId}>`
    // 70 while asleep: two mentions among the 20 that stay unloaded, one in the newest page.
    const away = []
    for (let i = 0; i < 70; i++) away.push(await th.send([3, 12, 40].includes(i) ? `${me} away ${i}` : line(`Away ${i}`)))
    await d.wake(away.at(-1)!.id)
    await expect.poll(() => page.locator('.gap-bar').count()).toBe(1)
    expect([await shown(page, away[3]!.id), await shown(page, away[12]!.id), await shown(page, away[40]!.id)]).toEqual([0, 0, 1])
    await page.locator(`#m-${sent[45]!.id}`).click({ button: 'right' })
    await page.locator('.sheet-item', { hasText: 'Mark unread' }).click()
    const badge = page.locator(`.sidebar [data-nav="${th.id}"] .badge`)
    await expect.poll(() => badge.count().then(n => (n ? badge.innerText() : '')), { timeout: 15_000 }).toBe('3')
    const probe = await pairedDevice(hub, `probe-${++n}`)
    expect((await probe.json('/client/state')).mentions?.[th.id]).toBe(3)
    // Still unloaded: the count did not come from loading the gap.
    expect(await shown(page, away[3]!.id)).toBe(0)
  } finally { await d.close() }
}, 120_000)
