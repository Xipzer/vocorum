// An open page moves to the hub's new build by itself: after the hub is updated and the page's
// connection comes back, a page in use stays as it is, and reloads into the new build once it
// is hidden. An app on a computer does so while its window is hidden, and on a phone at the return.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides). Both engines (FOLD_ENGINE=webkit).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { engine, signedContext, webkitEnv, webkitRun } from './fold-kit.ts'
import { Hub } from '../src/hub.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let webDir: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  // The hub serves a copy of the build, so the test can put a "new build" in its place.
  webDir = path.join(t.paths.root, 'web-under-test')
  fs.cpSync(built, webDir, { recursive: true })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) as unknown as Browser : await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('after the hub is updated, a page in use keeps its build until it is hidden, then loads the new one', async () => {
  const owner = await pairedDevice(hub, 'fresh-1')
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await signedContext(ctx, owner.cookie!, owner.origin)
  const page = await ctx.newPage()
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, connects = 0
  await page.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
    server.onMessage(raw => {
      if (JSON.parse(String(raw)).t === 'HELLO') connects++
      client.send(raw)
    })
  })
  const entry = () => page.locator('script[type="module"][src^="/assets/"]').getAttribute('src')
  const reconnect = async () => {
    const before = connects
    gate = new Promise<void>(r => { resume = r })
    await cut()
    resume()
    await waitFor(() => connects > before)
  }
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  await waitFor(() => connects > 0)
  const old = (await entry())!
  // A reconnect with the same build on the hub changes nothing, hidden or not.
  let loads = 0
  page.on('load', () => loads++)
  await reconnect()
  await page.waitForTimeout(500)
  expect(loads).toBe(0)

  // The hub gets a new build: the same script under a new name, named by its index.html.
  const fresh = old.replace(/\.js$/, '-next.js')
  fs.copyFileSync(path.join(webDir, old), path.join(webDir, fresh))
  const index = path.join(webDir, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(old, fresh))

  // In view and just used: the page learns of the build on reconnecting and stays put.
  await page.mouse.click(640, 400)
  const asked = page.waitForResponse(r => new URL(r.url()).pathname === '/' && r.request().resourceType() === 'fetch')
  await reconnect()
  await asked
  await page.waitForTimeout(500)
  expect(loads).toBe(0)
  expect(await entry()).toBe(old)

  // Hidden: it moves to the new build, and lands on the same thread.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => loads, { timeout: 10_000 }).toBe(1)
  await page.locator('.messages .message').first().waitFor()
  expect(await entry()).toBe(fresh)
  expect(page.url()).toContain(`#/c/${demo.thread.id}`)
  await ctx.close()
}, 60_000)

// The app's side, played in the page: its commands, its event channel (HELLO and CLOSED, so a
// test can drop and restore the connection) and /app/info with the features it names. Its window can be hidden, also while
// the page loads anew: a page nobody sees gets no frame and hears of no size until it is shown again.
async function inApp(name: string, features: string[], { refuseFirst = false, computer = false, height = 844, seq = 7, mute = false }: { /** Of the channel over the chat no message ever comes. */ mute?: boolean; refuseFirst?: boolean; computer?: boolean; height?: number; /** The build that waits in the app; 0: none yet. */ seq?: number } = {}) {
  const owner = await pairedDevice(hub, name)
  const ctx = await browser.newContext({ viewport: computer ? { width: 1280, height } : { width: 390, height }, hasTouch: !computer, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await signedContext(ctx, owner.cookie!, owner.origin)
  await ctx.addInitScript(`(() => {
    const callbacks = new Map(); let next = 1, channel = null, index = 0
    const kept = (key) => { try { return sessionStorage.getItem(key) } catch { return null } }
    let unseen = kept('test:hidden') === 'yes', later = []
    const frame = window.requestAnimationFrame.bind(window), drop = window.cancelAnimationFrame.bind(window)
    let held = -1
    window.requestAnimationFrame = (cb) => unseen ? (later.push([held, () => frame(cb)]), held--) : frame(cb)
    window.cancelAnimationFrame = (id) => { later = later.filter(([one]) => one !== id); drop(id) }
    for (const name of ['ResizeObserver', 'IntersectionObserver']) {
      const Real = window[name]
      window[name] = class extends Real { constructor(cb, options) { super((all, me) => unseen ? later.push([0, () => cb(all, me)]) : cb(all, me), options) } }
    }
    Object.defineProperties(document, { visibilityState: { configurable: true, get: () => (unseen ? 'hidden' : 'visible') }, hidden: { configurable: true, get: () => unseen }, hasFocus: { configurable: true, value: () => !unseen } })
    window.badges = []
    const badge = (n) => { window.badges.push(n ?? 0); return Promise.resolve() }
    Object.defineProperties(navigator, { setAppBadge: { value: badge }, clearAppBadge: { value: badge } })
    window.hideApp = (on) => {
      unseen = on
      sessionStorage.setItem('test:hidden', on ? 'yes' : 'no')
      document.dispatchEvent(new Event('visibilitychange'))
      if (!on) for (const [, run] of later.splice(0)) run()
    }
    window.emitApp = (t) => channel && callbacks.get(channel)?.({ index: index++, message: { t, d: null } })
    window.__TAURI_INTERNALS__ = {
      transformCallback: (cb) => { callbacks.set(next, cb); return next++ },
      unregisterCallback: (id) => callbacks.delete(id),
      invoke: async (cmd, args) => {
        if (cmd === 'events_subscribe') { channel = args.channel.id; setTimeout(() => window.emitApp('HELLO'), 0) }
        if (cmd === 'ui_pending') return Number(kept('test:seq') ?? ${seq}) || null
        if (cmd === 'ui_caught') return kept('test:caught') === 'yes'
        if (cmd === 'ui_apply') {
          const attempt = Number(sessionStorage.getItem('applied') ?? 0) + 1
          sessionStorage.setItem('applied', String(attempt))
          if (${refuseFirst} && attempt === 1) throw new Error('could not read the ready bundle')
        }
        return null
      },
    }
  })()`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.50', platform: computer ? 'macos' : 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'Test', pendingLink: null, features } }))
  if (mute) await ctx.route(`**/client/channels/${demo.thread.parentId}/messages**`, () => {})
  const page = await ctx.newPage()
  let loads = 0
  page.on('load', () => loads++)
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  loads = 0
  const applied = () => page.evaluate(() => Number(sessionStorage.getItem('applied') ?? 0))
  // The connection drops and comes back: the page asks the app whether a new interface is ready.
  const reconnect = async () => {
    await page.evaluate(() => { const w = window as unknown as { emitApp: (t: string) => void }; w.emitApp('CLOSED'); w.emitApp('HELLO') })
    await page.waitForTimeout(500)
  }
  const hidden = async (on: boolean) => {
    await page.evaluate((on) => (window as unknown as { hideApp: (on: boolean) => void }).hideApp(on), on)
    await page.waitForTimeout(300)
  }
  const resumed = async (hiddenMs = 60_000) => {
    await page.evaluate((hiddenMs) => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs } })), hiddenMs)
    await page.waitForTimeout(500)
  }
  // The app has fetched another build.
  const fetched = (seq: number) => page.evaluate((seq) => sessionStorage.setItem('test:seq', String(seq)), seq)
  return { ctx, page, owner, loads: () => loads, applied, reconnect, hidden, resumed, fetched }
}

test.skipIf(!ready)('a safe interface switch preserves a draft and two undelivered rows in order', async () => {
  const app = await inApp('fresh-pending', ['resumed'])
  const { page, owner } = app
  const pattern = '**/client/channels/*/messages'
  const box = page.locator('.composer textarea')
  const queued = async () => (await page.locator('.messages .message.sending .markdown').allInnerTexts()).map((text) => text.trim())
  const onHub = async () => (await owner.json<{ messages: Array<{ content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`))
    .messages.map((m) => m.content).filter((t) => t.startsWith('switch-test '))
  const rows = ['switch-test first', 'switch-test second']
  let refused = 0
  try {
    await page.route(pattern, (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      refused++
      return route.abort('internetdisconnected')
    })
    for (const text of rows) {
      await box.fill(text)
      await box.press('Enter')
      await expect.poll(() => box.inputValue()).toBe('')
    }
    await expect.poll(queued).toEqual(rows)
    await expect.poll(() => refused).toBeGreaterThan(0)
    await box.fill('a separate unsent draft')
    await app.resumed(2000)
    expect(await app.applied()).toBe(0)
    await box.blur()
    await app.resumed(2000)
    await expect.poll(app.loads).toBe(1)
    await expect.poll(queued).toEqual(rows)
    expect(await app.applied()).toBe(1)
    expect(await box.inputValue()).toBe('a separate unsent draft')
    expect(await onHub()).toEqual([])
    await page.unroute(pattern)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(onHub).toEqual(rows)
    await expect.poll(queued).toEqual([])
    await app.reconnect()
    expect(await onHub()).toEqual(rows)
    expect(await box.inputValue()).toBe('a separate unsent draft')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('tapping a notice for a gone destination cannot substitute a different chat', async () => {
  const app = await inApp('gone-destination', ['resumed'])
  const { page } = app
  try {
    await page.locator('.composer textarea').fill('keep this thought')
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
      data: { type: 'notification-click', channel_id: '999999999999999999', message_id: '888888888888888888' },
    })))
    await page.getByText('Channel unavailable', { exact: true }).first().waitFor({ timeout: 7500 })
    expect(await page.locator('.messages .message').count()).toBe(0)
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.id)
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('keep this thought')
  } finally { await app.ctx.close() }
}, 30_000)

test.skipIf(!ready)('in an app that says when it comes to the front, a new interface waits for that: not when hidden or while typing, then at once, the draft kept', async () => {
  const app = await inApp('fresh-resumed', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    // Known on reconnecting, and hidden after: it stays.
    await app.reconnect()
    await app.hidden(true)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(false)
    // Back at the front while writing in the box: not now.
    await box.tap()
    await box.fill('half a thought')
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    // Back at the front with the box put down (its text kept, focus elsewhere): not after a
    // moment away (a system menu had focus), but after a two-second switch to another app it
    // moves, once.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    expect(await box.inputValue()).toBe('half a thought')
    expect(page.url()).toContain(`#/c/${demo.thread.id}`)
    // The same interface again on the next return: no second reload.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on an iPhone a new interface comes as the page is shown again, before the app says he is back', async () => {
  const app = await inApp('fresh-shown', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    await box.tap()
    await box.fill('half a thought')
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    // Writing: not now.
    await app.hidden(false)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    await app.hidden(false)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    // The app's word after it changes nothing.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
    expect(await box.inputValue()).toBe('half a thought')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('a refused interface switch can be retried on the next safe return without a reload loop', async () => {
  const app = await inApp('fresh-refused', ['resumed'], { refuseFirst: true })
  try {
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.reconnect()
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads()).toBe(1)
    await app.page.locator('.messages .message').first().waitFor()
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([2, 1])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('an app that does not say when it comes to the front keeps the browser rule: a new interface once the page is hidden', async () => {
  const app = await inApp('fresh-older-app', [])
  try {
    await app.page.mouse.click(200, 300)
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

// The first message whose top is in view, and how far below the view's top it stands.
const readsAt = (page: Page) => page.locator('.messages').first().evaluate((list) => {
  const top = list.getBoundingClientRect().top
  const row = [...list.querySelectorAll('[id^="m-"]')].find((m) => m.getBoundingClientRect().top >= top)!
  return { id: row.id, y: Math.round(row.getBoundingClientRect().top - top), end: list.scrollHeight - list.clientHeight - list.scrollTop < 2 }
})
const longChat = async () => {
  for (let i = 0; i < 40; i++) await hub.twin.simulateUserMessage({ channelId: demo.website.id, userId: hub.options.config.ownerUserId, content: `Line ${i} of a long chat` })
}

test.skipIf(!ready)('on a computer the new page is there before he is back, and stands where he left it: his place in the chat and in the list, and his draft', async () => {
  await longChat()
  await demo.kimaki.send(`<@${hub.options.config.ownerUserId}> look at this`)
  for (let i = 0; i < 40; i++) await demo.kimaki.threads.create({ name: `Thread ${i}`, autoArchiveDuration: 1440 })
  const app = await inApp('fresh-away', ['resumed'], { computer: true, height: 600 })
  const { page } = app
  try {
    const box = page.locator('.composer textarea'), side = page.locator('.sidebar .channel-list').first()
    await page.goto(`${app.owner.origin}/#/c/${demo.website.id}`)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await box.fill('half a thought')
    await box.blur()
    await page.locator('.messages').first().hover()
    await page.mouse.wheel(0, -700)
    // Off the row of the chat he has open, which a start brings into sight.
    const opened = await side.evaluate((el) => el.scrollTop)
    await side.hover()
    await page.mouse.wheel(0, -200)
    await page.waitForTimeout(500)
    const was = await readsAt(page), listed = await side.evaluate((el) => el.scrollTop)
    const badges = () => page.evaluate(() => (window as unknown as { badges: number[] }).badges)
    const waiting = (await badges()).at(-1)
    expect(waiting).toBeGreaterThan(0)
    expect(was.end).toBe(false)
    expect(opened - listed).toBe(200)
    expect(listed).toBeGreaterThan(100)
    // On his way through another window: not yet.
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => readsAt(page).catch(() => null)).toEqual(was)
    // The icon kept its number: the new page counts nothing before it has read all.
    await expect.poll(badges).toEqual([waiting])
    // Back: it is the page he has, and nothing in it moves or loads.
    await page.evaluate(() => { (window as unknown as { same: boolean }).same = true })
    await app.hidden(false)
    await app.resumed(5_000)
    expect([await app.applied(), app.loads(), await page.evaluate(() => (window as unknown as { same?: boolean }).same)]).toEqual([1, 1, true])
    expect(await readsAt(page)).toEqual(was)
    expect(await side.evaluate((el) => el.scrollTop)).toBe(listed)
    expect(await box.inputValue()).toBe('half a thought')
    // At the end he is at the end, and what comes later while he is away is there too, each build once.
    await page.locator('.messages').first().hover()
    await page.mouse.wheel(0, 5_000)
    await expect.poll(async () => (await readsAt(page)).end).toBe(true)
    await app.hidden(true)
    await page.waitForTimeout(2_200)
    expect(app.loads()).toBe(1)
    await app.fetched(8)
    await app.reconnect()
    await expect.poll(() => app.loads()).toBe(2)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await page.waitForTimeout(2_200)
    await app.fetched(9)
    await app.reconnect()
    await expect.poll(() => app.loads()).toBe(3)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await app.hidden(false)
    await app.resumed(60_000)
    expect([await app.applied(), app.loads(), (await readsAt(page)).end]).toEqual([3, 3, true])
  } finally { await app.ctx.close() }
}, 90_000)

test.skipIf(!ready)('on a computer nothing moves in his hand: back after a second the new page comes as it always did', async () => {
  const app = await inApp('fresh-passing', ['resumed'], { computer: true })
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(700)
    await app.hidden(false)
    await app.page.waitForTimeout(2_500)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.resumed(1_000)
    await expect.poll(() => app.loads()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a computer the new page waits while he is away for all a reload would take from him', async () => {
  const app = await inApp('fresh-waits', ['resumed'], { computer: true })
  const { page } = app
  const box = page.locator('.composer textarea')
  const away = async () => {
    await app.hidden(true)
    await page.waitForTimeout(2_200)
    const did = [await app.applied(), app.loads()]
    await app.hidden(false)
    return did
  }
  try {
    // A box he writes in.
    await box.fill('half a thought')
    expect(await away()).toEqual([0, 0])
    await box.fill('')
    // A panel, and it is still there.
    await page.getByRole('button', { name: 'Members', exact: true }).click()
    await page.locator('.side-panel').waitFor()
    expect(await away()).toEqual([0, 0])
    expect(await page.locator('.side-panel').count()).toBe(1)
    await page.keyboard.press('Escape')
    await page.locator('.side-panel').waitFor({ state: 'detached' })
    // Words in another box than the message box.
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('textarea'), { id: 'other', value: 'a new name' })))
    expect(await away()).toEqual([0, 0])
    await page.evaluate(() => document.getElementById('other')!.remove())
    // A sound he stopped halfway.
    await page.evaluate(() => {
      const sound = Object.assign(document.createElement('audio'), { id: 'sound' })
      Object.defineProperty(sound, 'played', { value: { length: 1 } })
      document.body.append(sound)
    })
    expect(await away()).toEqual([0, 0])
    await page.evaluate(() => document.getElementById('sound')!.remove())
    // A file on its way up.
    let letGo = () => {}
    const gate = new Promise<void>((done) => { letGo = done })
    await page.route('**/client/uploads**', async (route) => { await gate; await route.fallback().catch(() => {}) })
    await page.locator('.composer input[type="file"]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await page.waitForTimeout(500)
    expect(await away()).toEqual([0, 0])
    letGo()
    await page.waitForTimeout(1_000)
    // None of it left: the next time he is away.
    expect(await away()).toEqual([1, 1])
  } finally { await app.ctx.close() }
}, 90_000)

test.skipIf(!ready)('on a computer a build the app does not take while he is away is not tried again until he is back', async () => {
  const app = await inApp('fresh-refused-away', ['resumed'], { computer: true, refuseFirst: true })
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(2_200)
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.reconnect()
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.hidden(false)
    await app.resumed(10_000)
    await expect.poll(() => app.loads()).toBe(1)
    expect(await app.applied()).toBe(2)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('an app whose start never comes to stand moves to the new build while he looks at it, and one that stands does not', async () => {
  const app = await inApp('fresh-caught', ['resumed', 'ui-caught'], { computer: true })
  const { page } = app
  try {
    // It stands: nothing moves under him.
    await page.waitForTimeout(27_000)
    expect(await app.applied()).toBe(0)
    // It fails once the rest of the hub's answers are there.
    await page.route('**/client/auth/status**', (route) => void setTimeout(() => void route.abort('failed').catch(() => {}), 1_500))
    // As the start that was caught for real: one message waits for him, and that is said though nothing is there to say it.
    await page.evaluate(() => localStorage.setItem('send:hold', '1'))
    await page.context().setOffline(true)
    const box = page.locator('.composer textarea').first()
    await box.fill('This one waits')
    await box.press('Enter')
    await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('outbox:send:') && JSON.parse(localStorage.getItem(key)!).held))
    await page.context().setOffline(false)
    await page.evaluate(async () => { for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!) })
    await page.reload()
    await page.locator('.hub-unreachable').waitFor({ timeout: 15_000 })
    // The app says that the hub is off or slow: it waits.
    await page.waitForTimeout(27_000)
    expect(await app.applied()).toBe(0)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
    await expect.poll(() => app.applied(), { timeout: 40_000 }).toBe(1)
  } finally { await app.ctx.close() }
}, 120_000)

// To the channel of which nothing comes (`mute`): outlines alone, with the list beside it on a computer.
async function grey({ page }: Awaited<ReturnType<typeof inApp>>) {
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.parentId!)
  await page.locator('.messages .history-skeleton[aria-label="Loading messages"]').waitFor()
  await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
}

for (const computer of [false, true]) test.skipIf(!ready)(`a chat that stays outlines long after a good start is caught too, on a ${computer ? 'computer' : 'phone'}`, async () => {
  const app = await inApp(`fresh-grey-${computer}`, ['resumed', 'ui-caught'], { computer, mute: true })
  try {
    // Longer than any look at the start.
    await app.page.waitForTimeout(27_000)
    await grey(app)
    await app.page.waitForTimeout(10_000)
    expect(await app.applied()).toBe(0)
    await expect.poll(() => app.applied(), { timeout: 30_000 }).toBe(1)
  } finally { await app.ctx.close() }
}, 120_000)

test.skipIf(!ready)('a chat of outlines does not move the page from under him while the app calls the hub slow, he is at work in it, or another part of it is in use', async () => {
  const app = await inApp('fresh-grey-stays', ['resumed', 'ui-caught'], { computer: true, mute: true })
  const { page } = app
  try {
    await grey(app)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'no'))
    await page.waitForTimeout(30_000)
    expect(await app.applied()).toBe(0)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
    // He goes through the list beside it.
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, 10)
      await page.waitForTimeout(2_500)
    }
    expect(await app.applied()).toBe(0)
    // He reads in a panel.
    await page.getByRole('button', { name: 'Members', exact: true }).click()
    await page.locator('.side-panel').waitFor()
    await page.waitForTimeout(30_000)
    expect(await app.applied()).toBe(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => app.applied(), { timeout: 40_000 }).toBe(1)
  } finally { await app.ctx.close() }
}, 240_000)

test.skipIf(!ready)('on a phone the new page comes at the return, never while the app is put away', async () => {
  const app = await inApp('fresh-phone-away', ['resumed'])
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(2_500)
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(false)
    await expect.poll(() => app.loads()).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)
