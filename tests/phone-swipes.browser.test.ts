// Phone swipes, as Discord's app: left in a chat pulls the member list in from the right and
// right on it puts it away; right still goes back, and nothing fights a sideways scroller.
// In the image viewer a vertical swipe throws the picture away.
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
let chat: string
// Where a swipe starts: on a plain message, not in a scroller.
let Y = 420

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'swipes')
  const ch = await demo.kimaki.guild.channels.create({ name: 'swipes', parent: demo.kimaki.parentId })
  for (let i = 0; i < 12; i++) await ch.send(`Note ${i}\nA second line, so the chat fills the screen.`)
  await ch.send('```\n' + 'const wide = ' + 'x'.repeat(240) + '\n```')
  // Two columns, so it stays a table on a phone (wider tables become cards), with a value too long to wrap.
  await ch.send(`| Key | Value |\n| --- | --- |\n| wide | ${'x'.repeat(120)} |`)
  await ch.send({ content: 'A picture', files: [{ attachment: png(240, 160), name: 'picture.png' }] })
  await ch.send('The last note, a plain place to start a swipe.')
  chat = ch.id
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone(reduced = false) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  await page.addInitScript(recordSlides)
  await visit(page, `${owner.origin}/#/c/${chat}`)
  await page.locator('.chat-history .message').first().waitFor()
  await page.locator('.md-table-wrap').waitFor()
  const last = (await page.locator('.message', { hasText: 'The last note' }).boundingBox())!
  Y = Math.round(last.y + last.height / 2)
  return page
}

// The slides the app starts (each element.animate in one task is one slide), and where its parts
// are at each frame a 60 fps screen paints during it. A slide is checked at those points, not at
// the frames a busy machine happens to paint: there a 350 ms slide can show one frame or none.
// Each point is read in the task that started the slide, from a paused copy of each of its
// animations at that point over the live one, removed again before anything is painted.
type Point = { p: number; list: number; chat: number; panelX: number | null; panelY: number | null; top: string }
type Slide = { duration: number; easing: string; parts: string[]; points: Point[]; /** Every property its keyframes animate. */ props: string[] }
function recordSlides() {
  const w = window as unknown as { slides: Slide[] }
  w.slides = []
  const animate = Element.prototype.animate
  let group: Array<{ el: Element; keyframes: Keyframe[] | PropertyIndexedKeyframes | null; timing: KeyframeAnimationOptions }> | null = null
  Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
    const live = animate.call(this, keyframes, options)
    const timing = (typeof options === 'number' ? { duration: options } : { ...options }) as KeyframeAnimationOptions
    if (!this.matches('.sidebar, .app > .chat, .side-panel, .app > .members-panel')) return live
    if (!group) {
      group = []
      queueMicrotask(() => {
        const parts = group!
        group = null
        const x = (sel: string) => document.querySelector(sel)?.getBoundingClientRect()
        const points: Point[] = []
        const duration = Number(parts[0]!.timing.duration)
        for (let at = 1000 / 60; at < duration; at += 1000 / 60) {
          const copies = parts.map(({ el, keyframes, timing }) => { const a = animate.call(el, keyframes, { ...timing, fill: 'both' }); a.pause(); a.currentTime = at; return a })
          const panel = x('.side-panel')
          const top = document.elementFromPoint(innerWidth - 2, innerHeight / 2)?.closest('.sidebar, .app > .chat, .side-panel')
          points.push({ p: at / duration, list: Math.round(x('.sidebar')?.x ?? NaN), chat: Math.round(x('.app > .chat')?.x ?? NaN), panelX: panel ? Math.round(panel.x) : null, panelY: panel ? Math.round(panel.y) : null, top: top?.matches('.sidebar') ? 'list' : top?.matches('.side-panel') ? 'panel' : 'chat' })
          for (const a of copies) a.cancel()
        }
        w.slides.push({ props: [...new Set(parts.flatMap(({ keyframes }) => (Array.isArray(keyframes) ? keyframes : []).flatMap((k) => Object.keys(k).filter((key) => !['offset', 'easing', 'composite'].includes(key)))))].sort(), duration: Number(parts[0]!.timing.duration), easing: String(parts[0]!.timing.easing), parts: parts.map(({ el }) => (el.matches('.sidebar') ? 'list' : el.matches('.side-panel') ? 'panel' : el.matches('.app > .chat') ? 'chat' : 'members')), points })
      })
    }
    group.push({ el: this, keyframes, timing })
    return live
  }
}
// At rest: no slide running on the list, the chat or a panel, for two frames running.
// A sheet counts too: one still sliding up moves its items under a finger about to tap one.
const rest = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  const moving = () => document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity && Boolean((a.effect as KeyframeEffect | null)?.target?.matches('.sidebar, .app > .chat, .side-panel, .sheet-layer, .sheet-layer *')))
  let quiet = 0
  const tick = () => { quiet = moving() ? 0 : quiet + 1; if (quiet >= 2) done(); else requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
}))
// The one slide of the list and the chat, or of a panel, among those just started.
const slideOf = (all: Slide[], part: string) => { const found = all.filter((x) => x.parts.includes(part)); expect(found.length, `slides of the ${part}`).toBe(1); return found[0]! }
// The slides started since the last call.
const slides = (page: Page) => page.evaluate(() => { const w = window as unknown as { slides: Slide[] }; return w.slides.splice(0) })

// One finger, as touch events dispatched where it lands; `ms` paces the moves (a fling is fast).
async function finger(page: Page, from: [number, number], { landed = false } = {}) {
  const send = (type: string, x: number, y: number) =>
    page.evaluate(([type, x, y]) => {
      const w = window as unknown as { finger?: Element }
      if (type === 'touchstart') w.finger = document.elementFromPoint(x as number, y as number)!
      const touch = new Touch({ identifier: 1, target: w.finger!, clientX: x as number, clientY: y as number })
      const down = type === 'touchend' ? [] : [touch]
      w.finger!.dispatchEvent(new TouchEvent(type as string, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
    }, [type, x, y] as const)
  let at = from
  if (!landed) await send('touchstart', ...at)
  return {
    async to(next: [number, number], { steps = 12, ms = 600 } = {}) {
      const [x0, y0] = at
      for (let i = 1; i <= steps; i++) {
        await page.waitForTimeout(ms / steps)
        await send('touchmove', x0 + ((next[0] - x0) * i) / steps, y0 + ((next[1] - y0) * i) / steps)
      }
      at = next
    },
    lift: () => send('touchend', ...at),
  }
}
async function drag(page: Page, from: [number, number], to: [number, number], pace?: { steps?: number; ms?: number }) {
  const f = await finger(page, from)
  await f.to(to, pace)
  await f.lift()
}
// A fling: the whole gesture is sent from inside the page, paced by the page's own clock. Sent
// move by move from here, a busy machine spreads the events out and the fling reads as slow.
async function fling(page: Page, from: [number, number], to: [number, number], { steps = 3, ms = 30 } = {}) {
  await page.evaluate(async ([from, to, steps, ms]) => {
    const target = document.elementFromPoint(from[0], from[1])!
    const send = (type: string, x: number, y: number) => {
      const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
      const down = type === 'touchend' ? [] : [touch]
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
    }
    // The page's clock steps exactly ms / steps between moves while the gesture is sent, so a
    // loaded machine cannot stretch a fling into a slow swipe; the real clock comes back after.
    const real = Date.now
    let now = real()
    Date.now = () => now
    try {
      send('touchstart', from[0], from[1])
      for (let i = 1; i <= steps; i++) {
        now += ms / steps
        send('touchmove', from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps)
      }
      send('touchend', to[0], to[1])
    } finally {
      Date.now = real
    }
  }, [from, to, steps, ms] as const)
}
const box = (page: Page, sel: string) => page.locator(sel).boundingBox()
const members = '.app > .members-panel'
const settled = (page: Page) => page.waitForFunction(() => document.documentElement.dataset['pull'] === undefined)

test.skipIf(!ready)('swipe left: the member list follows the finger in from the right and settles open past half its width', async () => {
  const page = await phone()
  expect(await page.locator(members).count()).toBe(0)
  const rootStyle = () => page.evaluate(() => document.documentElement.getAttribute('style'))
  const before = await rootStyle()
  const f = await finger(page, [320, Y])
  await f.to([120, Y])
  await expect.poll(async () => Math.round((await box(page, members))?.x ?? -1)).toBe(190)
  // The finger moves the list and the chat themselves. Nothing is written on the root, where a
  // variable would have every element of the page styled again on each move.
  expect(await rootStyle()).toBe(before)
  expect(await page.evaluate((sel) => [document.querySelector<HTMLElement>(sel)!.style.transform, document.querySelector<HTMLElement>('.app > .chat')!.style.transform], members)).toEqual(['translateX(190px)', expect.stringMatching(/^translateX\(-15\.\d+%\)$/)])
  expect(await page.evaluate((sel) => [sel, '.app > .chat'].map((s) => document.querySelector<HTMLElement>(s)!.style.willChange), members)).toEqual(['transform, filter', 'transform, filter'])
  // The chat gives way beneath it, dimmed.
  expect((await box(page, '.app > .chat'))!.x).toBeLessThan(0)
  await page.screenshot({ path: path.join(shots, 'swipe-members-mid.png') })
  await f.to([40, Y], { steps: 4, ms: 400 })
  await f.lift()
  // It settles on the same curve as a chat pushed over the list.
  expect(await page.evaluate((sel) => document.querySelector(sel)!.getAnimations().map((a) => [a.effect!.getComputedTiming().duration, a.effect!.getComputedTiming().easing]), members)).toEqual([[180, 'cubic-bezier(0.25, 0, 0.3, 1)']])
  await settled(page)
  expect((await box(page, members))!.x).toBe(0)
  // At rest neither wears anything from the swipe.
  expect(await page.evaluate((sel) => [sel, '.app > .chat'].map((s) => { const el = document.querySelector<HTMLElement>(s)!; return el.style.transform + el.style.filter + el.style.willChange }), members)).toEqual(['', ''])
  await page.screenshot({ path: path.join(shots, 'swipe-members-open.png') })
  // Swipe right on the list puts it away again.
  const back = await finger(page, [60, Y])
  await back.to([260, Y])
  await expect.poll(async () => Math.round((await box(page, members))?.x ?? -1)).toBe(200)
  await page.screenshot({ path: path.join(shots, 'swipe-members-closing.png') })
  await back.lift()
  await page.locator(members).waitFor({ state: 'detached' })
  expect((await box(page, '.app > .chat'))!.x).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('a short slow swipe springs back; a fast fling opens it', async () => {
  const page = await phone()
  await drag(page, [320, Y], [200, Y])
  await page.locator(members).waitFor({ state: 'detached' })
  await fling(page, [320, Y], [220, Y])
  await settled(page)
  expect((await box(page, members))!.x).toBe(0)
  // A slow swipe right less than half way leaves it open.
  await drag(page, [60, Y], [160, Y])
  await settled(page)
  expect((await box(page, members))!.x).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('swipe right still goes back to the list, and neither swipe fights a sideways scroller', async () => {
  const page = await phone()
  const code = (await box(page, '.codeblock pre'))!
  const table = (await box(page, '.md-table-wrap'))!
  for (const r of [code, table]) {
    const y = r.y + r.height / 2
    await drag(page, [r.x + r.width - 20, y], [r.x + r.width - 240, y])
    await drag(page, [r.x + 20, y], [r.x + 240, y])
  }
  await page.waitForTimeout(300)
  expect(await page.locator(members).count()).toBe(0)
  expect(await page.locator('.sidebar.open').count()).toBe(0)
  await drag(page, [40, Y], [300, Y])
  await page.locator('.sidebar.open').waitFor()
  expect(await page.locator(members).count()).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('a flick back: the chat leaves at the finger\'s speed and slows into place, one motion with no step (item 40b)', async () => {
  const page = await phone()
  // The flick in the page itself, on its own clock: 6 px every 4 ms (1.5 px/ms) from the left edge,
  // let go, then where the chat is at every frame until it has gone.
  const rows = await page.evaluate(async (y) => {
    const chat = () => document.querySelector('.app > .chat')!
    const target = document.elementFromPoint(30, y)!
    const send = (type: string, x: number) => {
      const t = new Touch({ identifier: 1, target, clientX: x, clientY: y })
      const on = type === 'touchend' ? [] : [t]
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: on, targetTouches: on, changedTouches: [t] }))
    }
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    send('touchstart', 30)
    let x = 30
    for (let i = 0; i < 20; i++) { await wait(4); x += 6; send('touchmove', x) }
    const leftAt = chat().getBoundingClientRect().x
    send('touchend', x)
    const seen: number[] = [leftAt]
    const t0 = performance.now()
    await new Promise<void>((done) => { const tick = () => { seen.push(chat().getBoundingClientRect().x); if (performance.now() - t0 < 400 && seen.at(-1)! < innerWidth - 1) requestAnimationFrame(tick); else done() }; requestAnimationFrame(tick) })
    return seen
  }, Y)
  // Off it goes, every frame further than the last, and the first frames as fast as the finger
  // (1.5 px/ms is 25 px a frame): no frames standing still after the let-go.
  const steps = rows.slice(1).map((x, i) => x - rows[i]!)
  expect(steps.slice(0, 3).every((d) => d >= 12), `first steps ${steps.slice(0, 3).map(Math.round)}`).toBe(true)
  expect(steps.slice(0, -1).every((d) => d > 0), `steps ${steps.map(Math.round)}`).toBe(true)
  await page.locator('.sidebar.open').waitFor()
  await page.context().close()
})

test.skipIf(!ready)('reduced motion: nothing follows the finger, the list just opens and closes', async () => {
  const page = await phone(true)
  const f = await finger(page, [320, Y])
  await f.to([80, Y])
  await page.screenshot({ path: path.join(shots, 'swipe-members-reduced-mid.png') })
  expect(await page.evaluate(() => [document.querySelectorAll('.app > .members-panel').length, getComputedStyle(document.querySelector('.app > .chat')!).transform])).toEqual([0, 'none'])
  await f.lift()
  await page.locator(members).waitFor()
  expect((await box(page, members))!.x).toBe(0)
  await drag(page, [40, Y], [300, Y])
  await page.locator(members).waitFor({ state: 'detached' })
  await page.context().close()
})

// Per frame while the list and the chat move: [ms since the input, list x, chat x, which is on top at mid-screen].
async function frames(page: Page, act: () => Promise<unknown>) {
  await page.evaluate(() => {
    const w = window as unknown as { nav?: Promise<Array<[number, number, number, string]>>; acted?: boolean }
    w.acted = false
    w.nav = new Promise((resolve) => {
      const rows: Array<[number, number, number, string]> = []
      const t0 = performance.now()
      let still = 0
      const tick = (now: number) => {
        const list = document.querySelector('.sidebar')!.getBoundingClientRect().x
        const chat = document.querySelector('.app > .chat')!.getBoundingClientRect().x
        const top = document.elementFromPoint(innerWidth - 2, innerHeight / 2)?.closest('.sidebar, .app > .chat')
        rows.push([now - t0, Math.round(list), Math.round(chat), top?.matches('.sidebar') ? 'list' : 'chat'])
        const prev = rows.at(-2)
        still = prev && prev[1] === rows.at(-1)![1] && prev[2] === rows.at(-1)![2] ? still + 1 : 0
        // At rest once the input is in and nothing has moved for 20 frames.
        if ((w.acted && still > 20 && now - t0 > 200) || now - t0 > 10_000) resolve(rows)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  await act()
  await page.evaluate(() => { (window as unknown as { acted: boolean }).acted = true })
  return page.evaluate(() => (window as unknown as { nav: Promise<Array<[number, number, number, string]>> }).nav)
}
test.skipIf(!ready)('a row pushes its chat in over the list and Back pops it off, as iOS and the swipe do', async () => {
  const page = await phone()
  const w = 390
  // Back: the chat slides off to the right over the list, which stays where it is, as Discord's.
  await slides(page)
  await page.locator('.chat-header .menu').tap()
  await rest(page)
  const pop = slideOf(await slides(page), 'chat')
  const mid = pop.points.filter((r) => r.chat > 40 && r.chat < w - 40)
  expect(mid.length, 'points with the chat on its way out').toBeGreaterThan(3)
  for (const { list, chat, top } of mid) {
    expect(top).toBe('chat')
    // The list beneath stays still (Discord's films, 9 Dec): only the chat moves.
    expect(Math.abs(list)).toBeLessThanOrEqual(2)
  }
  expect([Math.round((await box(page, '.sidebar'))!.x), Math.round((await box(page, '.app > .chat'))!.x)]).toEqual([0, 0])
  expect(pop.duration).toBeGreaterThan(120)
  expect(pop.duration).toBeLessThan(500)
  await page.screenshot({ path: path.join(shots, 'nav-popped.png') })
  // A row: the chat comes in from the right and the list drifts left beneath it.
  await page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap()
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  await rest(page)
  const push = slideOf(await slides(page), 'chat')
  const coming = push.points.filter((r) => r.chat > 40 && r.chat < w - 40)
  expect(coming.length, 'points with the chat on its way in').toBeGreaterThan(3)
  for (const { list, chat, top } of coming) {
    expect(top).toBe('chat')
    expect(Math.abs(list)).toBeLessThanOrEqual(2)
  }
  expect(push.duration).toBeGreaterThan(120)
  expect(push.duration).toBeLessThan(500)
  expect(await page.evaluate(() => [document.querySelector('.sidebar.open'), document.documentElement.dataset['stack'], getComputedStyle(document.querySelector('.app > .chat')!).transform])).toEqual([null, undefined, 'none'])
  // A swipe back let go half way finishes on the same curve, from where it was.
  const f = await finger(page, [40, Y])
  await f.to([235, Y])
  // While a finger moves them, the chat and the list each have a layer of their own: they are
  // slid, not drawn again at each move of the finger.
  const lifted = () => page.evaluate(() => ['.sidebar', '.app > .chat'].map((sel) => document.querySelector<HTMLElement>(sel)!.style.willChange))
  expect(await lifted()).toEqual(['transform, filter', 'transform, filter'])
  const finish = await frames(page, () => f.lift())
  // No jump back to the start: every frame is at or past where the finger let go (195).
  expect(Math.min(...finish.map((r) => r[2]).filter((x, i) => i < finish.findIndex((r) => r[2] === 0) || finish.every((r) => r[2] !== 0)))).toBeGreaterThanOrEqual(190)
  await page.locator('.sidebar.open').waitFor()
  expect(finish.at(-1)!.slice(1, 3)).toEqual([0, 0])
  expect(await page.evaluate(() => { const s = document.querySelector<HTMLElement>('.sidebar')!.style; return [s.transform, s.filter, s.zIndex, document.querySelector('.chat.swiping')] })).toEqual(['', '', '', null])
  expect(await lifted()).toEqual(['', ''])
  await page.context().close()
})

test.skipIf(!ready)('a row tapped while Back is still sliding the list in opens its chat, and the list does not come back over it', async () => {
  const page = await phone()
  // His report: tap a channel and its chat dismisses itself at once. Back, then a row while the
  // list is still on its way in (the list was said open when that slide ended, over the new chat).
  // (From 150 ms the row is out from under the chat sliding off, where a finger can tap it.)
  for (const delay of [150, 220, 300]) {
    if (await page.locator('.sidebar.open').count()) {
      await page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap()
      await rest(page)
    }
    await page.locator('.chat-header .menu').tap()
    await page.waitForTimeout(delay)
    await page.locator('.sidebar .channel', { hasText: 'general' }).first().tap({ force: true })
    await rest(page)
    await page.waitForTimeout(400)
    expect(await page.locator('.sidebar.open').count(), `the list after a tap ${delay} ms into Back`).toBe(0)
    expect(Math.round((await box(page, '.app > .chat'))!.x)).toBe(0)
    expect(await page.locator('.chat-header .chat-title').innerText()).toContain('general')
    // And Back from there still goes to the list.
    await page.locator('.chat-header .menu').tap()
    await rest(page)
    await page.locator('.sidebar.open').waitFor()
  }
  await page.context().close()
})

test.skipIf(!ready)('a swipe back caught during a push takes the chat from where it is, with no jump', async () => {
  const page = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap()
  // The finger lands and moves 20pt right while the chat is still on its way in: the chat
  // stays where the push had got it, plus the 20pt (it used to jump back to x = 20). The finger
  // lands on the first frame the chat is past 40, in that frame's own task, so however late
  // frames come the push is still under way when it does.
  const [at, now] = await page.evaluate((y) => new Promise<[number, number]>((done) => {
    const chat = () => document.querySelector('.app > .chat')!.getBoundingClientRect().x
    const send = (type: string, target: Element, x: number) => {
      const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }))
    }
    const tick = () => {
      const x = chat()
      if (x <= 40) return requestAnimationFrame(tick)
      const target = document.elementFromPoint(200, y)!
      ;(window as unknown as { finger?: Element }).finger = target
      send('touchstart', target, 200)
      send('touchmove', target, 220)
      done([Math.round(x), Math.round(chat())])
    }
    requestAnimationFrame(tick)
  }), Y)
  expect(at).toBeGreaterThan(40)
  expect(now).toBeGreaterThan(30)
  const f = await finger(page, [220, Y], { landed: true })
  await f.to([380, Y])
  await f.lift()
  await page.locator('.sidebar.open').waitFor()
  await page.context().close()
})

test.skipIf(!ready)('reduced motion: a row and Back change screens at once', async () => {
  const page = await phone(true)
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  expect(await page.evaluate(() => [document.getAnimations().length, Math.round(document.querySelector('.sidebar')!.getBoundingClientRect().x)])).toEqual([0, 0])
  await page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap()
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition || !(a instanceof CSSAnimation)).length)).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('panels on a phone: Search pushes in from the right and Back pops it; Threads rises from the bottom and its X lowers it', async () => {
  const page = await phone()
  const w = 390
  // Where the panel and the chat are once nothing moves: [panel x, panel y, chat x].
  const still = async () => { await rest(page); const p = await page.locator('.side-panel').count() ? await box(page, '.side-panel') : null; return [p ? Math.round(p.x) : null, p ? Math.round(p.y) : null, Math.round((await box(page, '.app > .chat'))!.x)] }
  await slides(page)
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.locator('.side-panel').waitFor()
  expect(await still()).toEqual([0, 0, 0])
  // In place it wears no edge shadow: that is only for the slide.
  expect(await page.locator('.side-panel').evaluate((el) => (el as HTMLElement).style.boxShadow)).toBe('')
  const pushed = slideOf(await slides(page), 'panel')
  // The slide animates only what the compositor runs by itself: nothing painted on each frame
  // (the opacity is its edge shadow's, which goes with it: edge.ts).
  expect(pushed.props).toEqual(['filter', 'opacity', 'transform'])
  const sliding = pushed.points.filter((r) => r.panelX !== null && r.panelX > 20 && r.panelX < w - 20)
  expect(sliding.length, 'points with Search on its way in').toBeGreaterThan(3)
  // The chat beneath drifts a third as far the other way.
  for (const { chat } of sliding) expect(Math.abs(chat)).toBeLessThanOrEqual(2)
  await page.locator('.side-panel .panel-back').tap()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  expect(await still()).toEqual([null, null, 0])
  const popped = slideOf(await slides(page), 'panel')
  expect(popped.props).toEqual(['filter', 'opacity', 'transform'])
  expect(popped.points.filter((r) => r.panelX !== null && r.panelX > 20 && r.panelX < w - 20).length, 'points with Search on its way out').toBeGreaterThan(3)
  // In place again, the chat wears nothing from the slide.
  expect(await page.evaluate(() => { const s = document.querySelector<HTMLElement>('.app > .chat')!; return [s.style.boxShadow, getComputedStyle(s).filter, getComputedStyle(s).transform] })).toEqual(['', 'none', 'none'])
  // Threads is a modal: up from the bottom, the chat stays put.
  await page.locator('.chat-header .chat-title').tap()
  await page.getByRole('button', { name: 'More options' }).tap()
  await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().waitFor()
  await rest(page)
  await slides(page)
  await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().tap()
  await page.locator('.side-panel').waitFor()
  expect(await still()).toEqual([0, 0, 0])
  const up = slideOf(await slides(page), 'panel').points.filter((r) => r.panelY !== null && r.panelY > 40 && r.panelY < 800)
  expect(up.length, 'points with Threads on its way up').toBeGreaterThan(3)
  expect(up.every((r) => r.panelX === 0 && r.chat === 0)).toBe(true)
  // A sheet closes by the X at its head's end (SheetDismiss).
  await page.locator('.side-panel .panel-close').tap()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  expect(await still()).toEqual([null, null, 0])
  expect(slideOf(await slides(page), 'panel').points.filter((r) => r.panelY !== null && r.panelY > 40 && r.panelY < 800).length, 'points with Threads on its way down').toBeGreaterThan(3)
  await page.context().close()
})

test.skipIf(!ready)('swipe right on a panel with Back: it follows the finger off to the right, past a third it closes, short of that it springs back', async () => {
  const page = await phone()
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.waitForTimeout(500)
  const f = await finger(page, [60, 600])
  await f.to([260, 600])
  await expect.poll(async () => Math.round((await box(page, '.side-panel'))?.x ?? -1)).toBe(200)
  // The chat beneath stays still, as it does under the list.
  expect(Math.round((await box(page, '.app > .chat'))!.x)).toBe(0)
  await page.screenshot({ path: path.join(shots, 'swipe-panel-mid.png') })
  await f.lift()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  await expect.poll(async () => (await box(page, '.app > .chat'))!.x).toBe(0)
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.waitForTimeout(500)
  await drag(page, [60, 600], [140, 600])
  await expect.poll(async () => (await box(page, '.side-panel'))?.x).toBe(0)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => [document.querySelector<HTMLElement>('.side-panel')!.style.transform, document.querySelector<HTMLElement>('.app > .chat')!.style.transform])).toEqual(['', ''])
  await page.context().close()
})

test.skipIf(!ready)('swipe left on the list brings the chat back in from the right; a short one leaves the list, a vertical one scrolls', async () => {
  const page = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  const f = await finger(page, [340, 500])
  await f.to([140, 500])
  await expect.poll(async () => Math.round((await box(page, '.app > .chat'))!.x)).toBe(190)
  expect(Math.round((await box(page, '.sidebar'))!.x)).toBe(0)
  await page.screenshot({ path: path.join(shots, 'swipe-list-mid.png') })
  // Let go: the slide sets off with the page as it was; the list is said gone only once the
  // slide is over (said at once, the page was drawn again first and the slide's first frame
  // came most of the way there).
  await slides(page)
  await f.lift()
  const off = slideOf(await slides(page), 'chat')
  expect(off.points.length).toBeGreaterThan(3)
  expect(await page.locator('.sidebar.open').count()).toBe(1)
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  await expect.poll(async () => (await box(page, '.app > .chat'))!.x).toBe(0)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => [document.querySelector<HTMLElement>('.app > .chat')!.style.transform, document.documentElement.dataset['stack']])).toEqual(['', undefined])
  // Back to the list: a short swipe left and a vertical one leave it where it is.
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await drag(page, [340, 500], [290, 500])
  await drag(page, [300, 600], [250, 300])
  await page.waitForTimeout(600)
  expect(await page.locator('.sidebar.open').count()).toBe(1)
  expect(Math.round((await box(page, '.sidebar'))!.x)).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('a panel opened from the list (Inbox from the user panel) pushes over the list, which lies still beneath it, and a swipe takes it off', async () => {
  const page = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await slides(page)
  await page.locator('.user-panel > .inbox-button').tap()
  await page.locator('.side-panel').waitFor()
  await rest(page)
  expect([Math.round((await box(page, '.side-panel'))!.x), Math.round((await box(page, '.sidebar'))!.x)]).toEqual([0, 0])
  const mid = slideOf(await slides(page), 'panel').points.filter((r) => r.panelX !== null && r.panelX > 20 && r.panelX < 370)
  expect(mid.length, 'points with the panel on its way in').toBeGreaterThan(3)
  for (const { list } of mid) expect(Math.abs(list)).toBeLessThanOrEqual(2)
  // A swipe right takes it off again, back to the list.
  await drag(page, [60, 600], [300, 600])
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  await page.waitForTimeout(400)
  expect([await page.locator('.sidebar.open').count(), Math.round((await box(page, '.sidebar'))!.x)]).toEqual([1, 0])
  await page.context().close()
})

test.skipIf(!ready)('Threads on a phone follows its header down: far enough and it goes, a short pull springs back', async () => {
  const page = await phone()
  const open = async () => {
    await page.locator('.chat-header .chat-title').tap()
    await page.getByRole('button', { name: 'More options' }).tap()
    await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().waitFor()
    await rest(page)
    await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().tap()
    await page.locator('.side-panel').waitFor()
    await rest(page)
  }
  await open()
  const head = (await box(page, '.side-panel .panel-head'))!
  const y0 = Math.round(head.y + head.height / 2)
  const f = await finger(page, [195, y0])
  await f.to([195, y0 + 300])
  await expect.poll(async () => Math.round((await box(page, '.side-panel'))!.y)).toBe(300)
  await f.lift()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  await open()
  await drag(page, [195, y0], [195, y0 + 60])
  await expect.poll(async () => (await box(page, '.side-panel'))?.y).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('reduced motion: panels on a phone open and close at once', async () => {
  const page = await phone(true)
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.locator('.side-panel').waitFor()
  expect(await page.evaluate(() => [document.getAnimations().filter((a) => !(a instanceof CSSTransition)).length, document.querySelector('.side-panel')!.getBoundingClientRect().x])).toEqual([0, 0])
  await page.locator('.side-panel .panel-back').tap()
  await page.locator('.side-panel').waitFor({ state: 'detached', timeout: 100 })
  await page.context().close()
})

// A solid PNG, so the test needs no image files.
function png(w: number, h: number) {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 200)])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))])
}

async function viewer(reduced = false) {
  const page = await phone(reduced)
  await page.locator('.message', { hasText: 'A picture' }).locator('.media-open').click()
  await page.locator('.lightbox-stage img').waitFor()
  await page.waitForTimeout(200)
  return page
}
// Where the picture sits, the backdrop's and the bar's opacity.
const look = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('.lightbox')
    if (!box) return null
    const img = document.querySelector('.lightbox-stage img')!.getBoundingClientRect()
    return { y: Math.round(img.top + img.height / 2 - innerHeight / 2), backdrop: Number(getComputedStyle(box, '::before').opacity), bar: Number(getComputedStyle(document.querySelector('.lightbox-bar')!).opacity) }
  })
const gone = (page: Page) => page.locator('.lightbox').waitFor({ state: 'detached' })

test.skipIf(!ready)('viewer: the picture follows a vertical swipe, the backdrop fades, and past a quarter of the height it closes', async () => {
  const page = await viewer()
  const at = await look(page)
  const f = await finger(page, [195, 420])
  await f.to([195, 620])
  const mid = (await look(page))!
  expect(mid.y - at!.y).toBe(200)
  expect(mid.backdrop).toBeGreaterThan(0.2)
  expect(mid.backdrop).toBeLessThan(0.8)
  expect(mid.bar).toBeLessThan(mid.backdrop)
  await page.screenshot({ path: path.join(shots, 'swipe-viewer-mid.png') })
  await f.to([195, 660], { steps: 4, ms: 400 })
  await f.lift()
  await gone(page)
  await page.context().close()
})

test.skipIf(!ready)('viewer: a short slow swipe springs back; a fast fling up closes it', async () => {
  const page = await viewer()
  const at = (await look(page))!
  await drag(page, [195, 420], [195, 520])
  await expect.poll(() => look(page)).toEqual(at)
  await fling(page, [195, 420], [195, 340])
  await gone(page)
  await page.context().close()
})

test.skipIf(!ready)('viewer: a zoomed picture pans instead of closing', async () => {
  const page = await viewer()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.locator('.lightbox-stage.zoomed').waitFor()
  await drag(page, [195, 420], [195, 760])
  await page.waitForTimeout(300)
  expect(await page.locator('.lightbox').count()).toBe(1)
  expect(await page.locator('.lightbox-stage').evaluate((el) => getComputedStyle(el).translate)).toBe('none')
  await page.context().close()
})

test.skipIf(!ready)('viewer: two fingers zoom the picture and not the page; one finger then moves it, not closes it; pinched in below its fit it springs back', async () => {
  const page = await viewer()
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, pts: [number, number][]) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) })
  // The viewer refuses the page's own zoom.
  expect(await page.locator('.lightbox').evaluate((el) => getComputedStyle(el).touchAction)).toBe('pan-x pan-y')
  const pic = page.locator('.lightbox-stage img')
  const before = (await pic.boundingBox())!
  const cx = before.x + before.width / 2, cy = before.y + before.height / 2
  await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]])
  await page.waitForTimeout(150)
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx - 30 - i * 15, cy], [cx + 30 + i * 15, cy]])
  await touch('touchEnd', [])
  await page.waitForTimeout(350)
  const zoomed = (await pic.boundingBox())!
  expect(zoomed.width / before.width).toBeCloseTo(4, 1)
  // The point between the fingers stayed between them.
  expect(Math.abs(zoomed.x + zoomed.width / 2 - cx)).toBeLessThan(2)
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1)
  // Held for a while, a pinch is still not a long press: no picture menu.
  expect(await page.locator('.sheet-layer').count()).toBe(0)
  // One finger moves the zoomed picture (no swipe to the next, no throw); the viewer stays. Down,
  // it stays within its own edges: a picture no taller than the screen stays centred.
  await touch('touchStart', [[cx, cy]])
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx + i * 30, cy + i * 30]])
  await touch('touchEnd', [])
  await page.waitForTimeout(350)
  expect(await page.locator('.lightbox').count()).toBe(1)
  const moved = (await pic.boundingBox())!
  expect(Math.abs(moved.x - zoomed.x - 180)).toBeLessThan(2)
  if (moved.height <= 844) expect(Math.round(moved.y + moved.height / 2)).toBe(422)
  // Pinched in past its fit, it comes back to it.
  await touch('touchStart', [[cx - 150, cy], [cx + 150, cy]])
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx - 150 + i * 24, cy], [cx + 150 - i * 24, cy]])
  await touch('touchEnd', [])
  await page.waitForTimeout(400)
  const back = (await pic.boundingBox())!
  expect([Math.round(back.width), Math.round(back.x)]).toEqual([Math.round(before.width), Math.round(before.x)])
  await page.context().close()
})

test.skipIf(!ready)('viewer, reduced motion: the picture stays put while dragged and the viewer just closes', async () => {
  const page = await viewer(true)
  const at = await look(page)
  const f = await finger(page, [195, 420])
  await f.to([195, 700])
  expect(await look(page)).toEqual(at)
  await f.lift()
  await gone(page)
  await page.context().close()
})
