// Phones: from one chat straight to another, Back returns to the one before (Discord's way), and
// repeated Back ends at the list. A thread from its channel, a session from Overview, a mention,
// a link or notification; going back to a chat on the stack drops what was above it; a swipe back
// follows the same stack; a reload keeps it; it holds a limited number.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, TAPS_APART, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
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
let a = '', b = '', more: string[] = []

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'chat-stack')
  const ca = await demo.kimaki.guild.channels.create({ name: 'stack-a', parent: demo.kimaki.parentId })
  const cb = await demo.kimaki.guild.channels.create({ name: 'stack-b', parent: demo.kimaki.parentId })
  for (let i = 0; i < 20; i++) await ca.send(`Alpha ${i}\nA second line in A.`)
  for (let i = 0; i < 20; i++) await cb.send(`Bravo ${i}\nA second line in B.`)
  await cb.send(`<@${hub.options.config.ownerUserId}> a mention in B`)
  a = ca.id
  b = cb.id
  for (let i = 0; i < 11; i++) more.push((await (await demo.kimaki.guild.channels.create({ name: `hop-${i}`, parent: demo.kimaki.parentId })).send(`Hop ${i}`)).channelId)
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone(at: string, reduced = false, first?: (page: Page) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  await first?.(page)
  await visit(page, `${owner.origin}/#/c/${at}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}
const hash = (page: Page) => page.evaluate(() => location.hash)
// Settled: no slide running and no copy of a chat left on the page.
const settled = (page: Page) => page.waitForFunction(() => !document.querySelector('.chat-ghost') && document.documentElement.dataset['stack'] === undefined && document.getAnimations().every((x) => x.playState !== 'running' || x instanceof CSSAnimation))
const link = async (page: Page, to: string) => {
  await page.evaluate((to) => { location.hash = to }, to)
  await page.waitForFunction((to) => location.hash === to && !document.querySelector('.sidebar.open'), to)
  await settled(page)
}
// A step of its own, also right after the one before.
const back = async (page: Page) => {
  await page.locator('.chat-header .menu').first().tap()
  await page.waitForTimeout(TAPS_APART)
  await settled(page)
}
const atList = (page: Page) => page.locator('.sidebar.open').waitFor()

test.skipIf(!ready)('a link or notification: Back returns to the chat before, then to the list; the new chat pushes over the old', async () => {
  const page = await phone(a)
  // Per frame while B comes in: B's x and whether the copy of A lies beneath it.
  await page.evaluate(() => {
    const w = window as unknown as { seen?: Promise<Array<[number, boolean, number]>> }
    // Every chat header a selector can reach, through open shadow roots as Playwright's do.
    const headers = (root: Document | ShadowRoot): number => root.querySelectorAll('.chat > .chat-header').length + [...root.querySelectorAll('*')].reduce((n, el) => n + (el.shadowRoot ? headers(el.shadowRoot) : 0), 0)
    w.seen = new Promise((resolve) => {
      const rows: Array<[number, boolean, number]> = []
      const t0 = performance.now()
      const tick = (now: number) => {
        rows.push([Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x), Boolean(document.querySelector('.chat-ghost')), headers(document)])
        if (now - t0 > 700) resolve(rows)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  // Right after the route changes: B is sliding (an animation on it) over the copy of A. Read in
  // the page so a loaded machine cannot let the slide finish before it is looked at.
  const sliding = await page.evaluate(async (b) => {
    location.hash = `#/c/${b}`
    await new Promise((r) => setTimeout(r, 0))
    const chat = document.querySelector('.app > .chat')!
    return [Boolean(document.querySelector('.chat-ghost')), chat.getAnimations().some((x) => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition))]
  }, b)
  expect(sliding, 'B slides in over a copy of A').toEqual([true, true])
  const rows = await page.evaluate(() => (window as unknown as { seen: Promise<Array<[number, boolean, number]>> }).seen)
  // The copy of A carries no header (or anything else) a selector can find.
  expect(Math.max(...rows.map((r) => r[2])), 'chat headers reachable mid-slide').toBe(1)
  await settled(page)
  await page.screenshot({ path: path.join(shots, 'stack-at-b.png') })
  await back(page)
  expect(await hash(page)).toBe(`#/c/${a}`)
  expect(await page.locator('.sidebar.open').count()).toBe(0)
  await page.locator('.message', { hasText: 'Alpha 19' }).waitFor()
  // Nothing left behind.
  expect([await page.locator('.chat-ghost').count(), await page.locator('.chat > .chat-header').count()]).toEqual([0, 1])
  await back(page)
  await atList(page)
  await page.context().close()
})

test.skipIf(!ready)('a row on the list: the chat it opens is the one that slides in, not the one left (item 31)', async () => {
  const page = await phone(a)
  await page.locator('.chat-header .menu').first().tap()
  await page.locator('.sidebar.open').waitFor()
  await settled(page)
  await page.waitForTimeout(300)
  // Per frame: where the chat on the page is, and which one it is.
  await page.evaluate(() => {
    const w = window as unknown as { rows: Array<[number, string]> }
    w.rows = []
    const t0 = performance.now()
    const tick = () => {
      const c = document.querySelector('.app > .chat')
      w.rows.push([c ? Math.round(c.getBoundingClientRect().x) : -1, c?.querySelector('.chat-title')?.textContent ?? ''])
      if (performance.now() - t0 < 800) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.locator('.sidebar .channel', { hasText: 'stack-b' }).first().tap()
  await page.waitForTimeout(900)
  const rows = await page.evaluate(() => (window as unknown as { rows: Array<[number, string]> }).rows)
  const sliding = rows.filter(([x]) => x > 20 && x < 380)
  expect(sliding.length, 'frames of the chat on its way in').toBeGreaterThanOrEqual(3)
  expect(sliding.every(([, name]) => name.includes('stack-b')), 'only B slides').toBe(true)
  await settled(page)
  await page.context().close()
})

test.skipIf(!ready)('a finger down on a row asks for its chat before the tap ends, so it is ready to slide in (item 40)', async () => {
  const page = await phone(a)
  await page.locator('.chat-header .menu').first().tap()
  await page.locator('.sidebar.open').waitFor()
  await settled(page)
  const row = (await page.locator('.sidebar .channel', { hasText: 'hop-3' }).first().boundingBox())!
  const asked = page.waitForRequest((r) => r.url().includes(`/client/channels/${more[3]}/messages`))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: row.x + 40, y: row.y + row.height / 2 }] })
  await asked
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.locator('.app > .chat .message', { hasText: 'Hop 3' }).waitFor()
  await settled(page)
  await page.context().close()
})

test.skipIf(!ready)('a chat not in memory, and then one that is: the second press has the mark at once', async () => {
  const page = await phone(a)
  await page.locator('.chat-header .menu').first().tap()
  await page.locator('.sidebar.open').waitFor()
  await settled(page)
  await page.route(`**/client/channels/${more[7]}/messages*`, async (route) => { await new Promise((r) => setTimeout(r, 600)); await route.continue() })
  const marked = await page.evaluate(async ([cold, here]) => {
    const row = (id: string) => document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"]`)!
    const marks = () => [...document.querySelectorAll<HTMLElement>('.sidebar .channel.active')].map((r) => r.dataset['nav'])
    const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame) }
    row(cold!).click()
    await frames(3)
    const first = marks()
    row(here!).click()
    await frames(3)
    return [first, marks()]
  }, [more[7]!, a])
  expect(marked).toEqual([[more[7]], [a]])
  await page.context().close()
})

test.skipIf(!ready)('a chat not in memory: its row is marked from the press on, and nothing in the list moves for it', async () => {
  const page = await phone(a)
  await page.locator('.chat-header .menu').first().tap()
  await page.locator('.sidebar.open').waitFor()
  await settled(page)
  await page.route(`**/client/channels/${more[6]}/messages*`, async (route) => { await new Promise((r) => setTimeout(r, 180)); await route.continue() })
  await page.evaluate((id) => {
    const w = window as unknown as { seen: Array<{ ms: number; moving: boolean; marked: string[]; tops: string }> }, rows = [...document.querySelectorAll<HTMLElement>('.sidebar [data-nav]')]
    w.seen = []
    let pressed = 0
    addEventListener('click', () => { pressed ||= performance.now() }, true)
    const tick = () => {
      const x = document.querySelector('.app > .chat')?.getBoundingClientRect().x ?? innerWidth
      if (pressed) w.seen.push({ ms: performance.now() - pressed, moving: x < innerWidth - 1 && location.hash.endsWith(id), marked: [...document.querySelectorAll<HTMLElement>('.sidebar .channel.active')].map((r) => r.dataset['nav']!), tops: rows.map((r) => r.getBoundingClientRect().top).join() })
      if (w.seen.length < 60) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, more[6]!)
  await page.locator('.sidebar .channel', { hasText: 'hop-6' }).first().tap()
  await page.locator('.app > .chat .message', { hasText: 'Hop 6' }).waitFor()
  await settled(page)
  const seen = await page.evaluate(() => (window as unknown as { seen: Array<{ ms: number; moving: boolean; marked: string[]; tops: string }> }).seen)
  const waits = seen.slice(0, seen.findIndex((f) => f.moving))
  expect(waits.length, 'frames before the slide').toBeGreaterThan(3)
  expect(waits.slice(2).filter((f) => f.marked.join() !== more[6]).map((f) => Math.round(f.ms)), 'frames with another row marked').toEqual([])
  expect(new Set(waits.map((f) => f.tops)).size, 'places of the rows').toBe(1)
  await page.context().close()
})

test.skipIf(!ready)('a chat not in memory slides in with its messages, not its skeleton, when the hub takes a moment', async () => {
  const page = await phone(a)
  await page.locator('.chat-header .menu').first().tap()
  await page.locator('.sidebar.open').waitFor()
  await settled(page)
  // The hub answers this chat's messages 180 ms late, as an iPhone's hub does a chat not in memory.
  await page.route(`**/client/channels/${more[5]}/messages*`, async (route) => { await new Promise((r) => setTimeout(r, 180)); await route.continue() })
  // Every frame from the tap: is the chat moving yet, and what does it show.
  await page.evaluate(() => {
    const w = window as unknown as { seen: Array<{ moving: boolean; rows: number; skeleton: boolean }> }
    w.seen = []
    const tick = () => {
      const chat = document.querySelector('.app > .chat')
      const x = chat?.getBoundingClientRect().x ?? innerWidth
      w.seen.push({ moving: x > 1 && x < innerWidth - 1, rows: chat?.querySelectorAll('.message').length ?? 0, skeleton: Boolean(chat?.querySelector('.history-skeleton')) })
      if (w.seen.length < 120) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.locator('.sidebar .channel', { hasText: 'hop-5' }).first().tap()
  await page.locator('.app > .chat .message', { hasText: 'Hop 5' }).waitFor()
  await settled(page)
  const seen = await page.evaluate(() => (window as unknown as { seen: Array<{ moving: boolean; rows: number; skeleton: boolean }> }).seen)
  const sliding = seen.filter((f) => f.moving)
  expect(sliding.length, 'frames of the slide').toBeGreaterThan(3)
  expect(sliding.filter((f) => f.skeleton || !f.rows).length, 'frames of the slide showing no messages').toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('the copy of the chat left beneath a push looks as the chat did, read back to the middle, from only the rows in view', async () => {
  const page = await phone(a)
  // Read back to the middle of A: rows above and below the screen.
  await page.locator('.chat-history').evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await page.waitForTimeout(300)
  expect(await page.locator('.chat-history').evaluate((el) => el.scrollTop > 100 && el.scrollTop < el.scrollHeight - el.clientHeight - 100)).toBe(true)
  const before = await page.screenshot()
  // The push to B, held at its first frame: B still off the screen, the copy of A where A was.
  await page.evaluate(async (b) => {
    location.hash = `#/c/${b}`
    await new Promise((r) => setTimeout(r, 0))
    for (const x of document.getAnimations()) { x.pause(); x.currentTime = 0 }
  }, b)
  await page.waitForTimeout(100)
  const held = await page.screenshot()
  // Compared left of the screen's last tenth, where B's edge and its shadow wait to come in. Rules
  // that hang on the page's root (the backdrop, the rows' spacing) once missed the copy: 12% apart.
  const sharp = (await import('sharp')).default
  const [x, y] = await Promise.all([before, held].map((s) => sharp(s).raw().toBuffer({ resolveWithObject: true })))
  const { width, height, channels } = x!.info
  let off = 0
  for (let r = 0; r < height; r++) for (let c = 0; c < Math.floor(width * 0.9); c++) {
    const i = (r * width + c) * channels
    if (Math.abs(x!.data[i]! - y!.data[i]!) + Math.abs(x!.data[i + 1]! - y!.data[i + 1]!) + Math.abs(x!.data[i + 2]! - y!.data[i + 2]!) > 24) off++
  }
  expect(off / (width * 0.9 * height), 'pixels that differ between A and its copy').toBeLessThan(0.002)
  await page.evaluate(() => { for (const x of document.getAnimations()) { try { x.finish() } catch { x.play() } } })
  await settled(page)
  await page.context().close()
})

test.skipIf(!ready)('what the hub sends while a chat pushes over another is drawn once the slide is over, not in the middle of it', async () => {
  const page = await phone(a)
  // Start the push to B and, in the same task, have a new message for B arrive from the hub.
  const mid = await page.evaluate(async (b) => {
    location.hash = `#/c/${b}`
    await new Promise((r) => setTimeout(r, 0))
    return Boolean(document.querySelector('.chat-ghost')) && document.querySelector('.app > .chat')!.getAnimations().some((x) => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition))
  }, b)
  expect(mid, 'B slides in').toBe(true)
  const sent = owner.json(`/client/channels/${b}/messages`, { method: 'POST', json: { content: 'Arrived mid-slide' } })
  // Every frame of the slide: is the new message drawn yet, and is the slide still running?
  const frames = await page.evaluate(() => new Promise<Array<[boolean, boolean]>>((resolve) => {
    const rows: Array<[boolean, boolean]> = []
    const tick = () => {
      const running = document.querySelector('.app > .chat')!.getAnimations().some((x) => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition) && x.playState === 'running')
      rows.push([running, [...document.querySelectorAll('.app > .chat .message')].some((m) => m.textContent?.includes('Arrived mid-slide'))])
      if (!running && rows.length > 2) resolve(rows)
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  await sent
  expect(frames.filter(([running, drawn]) => running && drawn), 'drawn while the slide runs').toEqual([])
  await page.locator('.app > .chat .message', { hasText: 'Arrived mid-slide' }).waitFor()
  await settled(page)
  await page.context().close()
})

test.skipIf(!ready)('Back returns from a thread to its channel, and from a session or Inbox jump opened on the list to that list, Agents over it as it was', async () => {
  const page = await phone(demo.kimaki.id)
  // Thread card in the channel.
  await page.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().tap()
  await page.waitForFunction((id) => location.hash === `#/c/${id}`, demo.thread.id)
  await settled(page)
  await back(page)
  expect(await hash(page)).toBe(`#/c/${demo.kimaki.id}`)
  await back(page)
  await atList(page)
  await page.locator('.user-panel .agents-button').tap()
  await page.getByRole('tab', {name: 'Waiting'}).tap()
  await page.locator('.ov-main', { hasText: 'Fix footer on short turns' }).first().tap()
  await page.waitForFunction((id) => location.hash === `#/c/${id}`, demo.thread.id)
  await settled(page)
  await back(page)
  await atList(page)
  // Agents lay over the list: it is up again, where he was in it.
  await page.locator('.ov-main', { hasText: 'Fix footer on short turns' }).first().waitFor()
  expect(await page.getByRole('tab', { name: 'Waiting' }).getAttribute('aria-selected')).toBe('true')
  await page.keyboard.press('Escape')
  await page.locator('.agents-panel').waitFor({ state: 'detached' })
  await settled(page)
  // Notifications (on a phone one page, mentions included, as Discord iPhone's), the mention in B, Back.
  await page.locator('.user-panel .inbox-button').tap()
  await page.locator('.inbox-panel .notif', { hasText: 'a mention in B' }).first().locator('.notif-open').tap()
  await page.waitForFunction((id) => location.hash.startsWith(`#/c/${id}`), b)
  await settled(page)
  await back(page)
  await atList(page)
  await page.context().close()
})

test.skipIf(!ready)('no loops: A, B, then A again is just A; a chat opened from the list starts afresh', async () => {
  const page = await phone(a)
  await link(page, `#/c/${b}`)
  await link(page, `#/c/${a}`)
  await back(page)
  await atList(page)
  // From the list, B; then a link to A: Back goes to B, then the list.
  await page.locator('.sidebar .channel', { hasText: 'stack-b' }).first().tap()
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  await settled(page)
  await link(page, `#/c/${a}`)
  await back(page)
  expect(await hash(page)).toBe(`#/c/${b}`)
  await back(page)
  await atList(page)
  await page.context().close()
})

test.skipIf(!ready)('the stack holds the last eight; Back always reaches the list', async () => {
  const page = await phone(a, true)
  for (const id of more) await link(page, `#/c/${id}`)
  let backs = 0
  while (!(await page.locator('.sidebar.open').count()) && backs < 20) {
    await back(page)
    backs++
  }
  expect(backs).toBe(9)
  expect(await hash(page)).toBe(`#/c/${more[2]}`)
  await page.context().close()
})

test.skipIf(!ready)('swipe back follows the stack: the chat before shows beneath and takes over; a short swipe leaves things be', async () => {
  const page = await phone(a)
  await link(page, `#/c/${b}`)
  const swipe = (to: number) => page.evaluate(async (to) => {
    const y = innerHeight / 2
    const target = document.elementFromPoint(40, y)!
    const send = (type: string, x: number) => {
      const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
      const down = type === 'touchend' ? [] : [touch]
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
    }
    send('touchstart', 40)
    for (let i = 1; i <= 10; i++) { send('touchmove', 40 + ((to - 40) * i) / 10); await new Promise((r) => setTimeout(r, 40)) }
    const mid = [Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x), Boolean(document.querySelector('.chat-ghost')), Boolean(document.querySelector('.sidebar.open'))]
    send('touchend', to)
    return mid
  }, to)
  // Short: back where it was.
  expect(await swipe(100)).toEqual([60, true, false])
  await settled(page)
  expect(await hash(page)).toBe(`#/c/${b}`)
  // Far: to A, with the copy of A beneath while it moves, not the list.
  expect(await swipe(300)).toEqual([260, true, false])
  await page.waitForFunction((a) => location.hash === `#/c/${a}`, a)
  await settled(page)
  await page.locator('.message', { hasText: 'Alpha 19' }).waitFor()
  expect(await page.locator('.sidebar.open').count()).toBe(0)
  // Nothing left on the stack: the next swipe shows the list.
  await swipe(300)
  await atList(page)
  await page.context().close()
})

// Each lost line counts as another access until the hub has said otherwise: the copies went with it, and beneath the finger
// there was nothing at all.
test.skipIf(!ready)('after the line was lost and is back, the chat before still shows beneath a swipe back, and so does the page it was opened from', async () => {
  const page = await phone(a, false, async (page) => {
    await page.addInitScript(() => {
      const Real = window.WebSocket
      window.WebSocket = class extends Real { constructor(url: string | URL, of?: string | string[]) { super((window as unknown as { away?: boolean }).away ? 'ws://127.0.0.1:9' : url, of); Object.assign(window, { line: this, lines: ((window as unknown as { lines?: number }).lines ?? 0) + 1 }) } }
    })
  })
  // A finger that rests on its way: how far down the copy beneath stands. One of nothing stands at 0.
  const beneath = async () => {
    const drag = await page.context().newCDPSession(page), at = (x: number) => [{ x, y: 420 }]
    await drag.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(20) })
    for (let x = 40; x <= 100; x += 20) await drag.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x) })
    await page.locator('.chat-ghost').waitFor({ state: 'attached' })
    const copy = await page.locator('.chat-ghost').evaluate((el) => [Number((el as HTMLElement).dataset['scroll']), 'page' in (el as HTMLElement).dataset])
    for (let x = 80; x >= 20; x -= 20) await drag.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x) })
    await drag.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await settled(page)
    return copy
  }
  const lose = async (meanwhile?: () => Promise<unknown>) => {
    const lines = await page.evaluate(() => { const w = window as unknown as { line: WebSocket; lines: number; away: boolean }; w.away = true; w.line.close(); return w.lines })
    await meanwhile?.()
    await page.evaluate(() => { (window as unknown as { away: boolean }).away = false })
    await page.waitForFunction((n) => { const w = window as unknown as { line: WebSocket; lines: number }; return w.lines > n && w.line.readyState === 1 }, lines, { timeout: 30_000 })
    await page.waitForTimeout(800)
  }
  const other = await demo.kimaki.guild.channels.create({ name: 'stack-spare', parent: demo.kimaki.parentId }), spare = (await other.send('Bravo elsewhere')).id
  const stood = await page.locator('.chat-history').evaluate((el) => el.scrollTop)
  expect(stood).toBeGreaterThan(0)
  await link(page, `#/c/${b}`)
  expect(await beneath()).toEqual([stood, false])
  await lose()
  expect(await beneath()).toEqual([stood, false])
  // The same with Search, a result of which he opened in this chat.
  await page.keyboard.press('Control+Shift+F')
  await page.locator('.search-page-field input').fill('Bravo')
  await page.locator(`[data-result="${spare}"]`).waitFor()
  await page.locator(`[data-result][data-opens="${b}"]`).first().tap()
  await page.locator('.search-page-field').waitFor({ state: 'detached' })
  await settled(page)
  expect((await beneath())[1]).toBe(true)
  await lose()
  expect((await beneath())[1]).toBe(true)
  // A chat it has words of goes while nobody can tell the page: the copy goes with it.
  await lose(() => other.delete())
  expect((await beneath())[1]).toBe(false)
  await page.context().close()
})

test.skipIf(!ready)('a reload in the middle keeps the stack', async () => {
  const page = await phone(a)
  await link(page, `#/c/${b}`)
  await page.reload()
  await page.locator('.message', { hasText: 'Bravo 19' }).waitFor()
  await back(page)
  expect(await hash(page)).toBe(`#/c/${a}`)
  await back(page)
  await atList(page)
  await page.context().close()
})
