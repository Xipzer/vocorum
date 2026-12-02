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
  await ch.send(`| ${Array.from({ length: 10 }, (_, i) => `column number ${i}`).join(' | ')} |\n|${' --- |'.repeat(10)}\n| ${Array.from({ length: 10 }, (_, i) => `value ${i}`).join(' | ')} |`)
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
  await visit(page, `${owner.origin}/#/c/${chat}`)
  await page.locator('.chat-history .message').first().waitFor()
  await page.locator('.md-table-wrap').waitFor()
  const last = (await page.locator('.message', { hasText: 'The last note' }).boundingBox())!
  Y = Math.round(last.y + last.height / 2)
  return page
}

// One finger, as touch events dispatched where it lands; `ms` paces the moves (a fling is fast).
async function finger(page: Page, from: [number, number]) {
  const send = (type: string, x: number, y: number) =>
    page.evaluate(([type, x, y]) => {
      const w = window as unknown as { finger?: Element }
      if (type === 'touchstart') w.finger = document.elementFromPoint(x as number, y as number)!
      const touch = new Touch({ identifier: 1, target: w.finger!, clientX: x as number, clientY: y as number })
      const down = type === 'touchend' ? [] : [touch]
      w.finger!.dispatchEvent(new TouchEvent(type as string, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
    }, [type, x, y] as const)
  let at = from
  await send('touchstart', ...at)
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
  const f = await finger(page, [320, Y])
  await f.to([120, Y])
  await expect.poll(async () => Math.round((await box(page, members))?.x ?? -1)).toBe(190)
  // The chat gives way beneath it, dimmed.
  expect((await box(page, '.app > .chat'))!.x).toBeLessThan(0)
  await page.screenshot({ path: path.join(shots, 'swipe-members-mid.png') })
  await f.to([40, Y], { steps: 4, ms: 400 })
  await f.lift()
  // It settles on the same curve as a chat pushed over the list.
  expect(await page.evaluate((sel) => document.querySelector(sel)!.getAnimations().map((a) => [a.effect!.getComputedTiming().duration, a.effect!.getComputedTiming().easing]), members)).toEqual([[350, 'cubic-bezier(0.32, 0.72, 0, 1)']])
  await settled(page)
  expect((await box(page, members))!.x).toBe(0)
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
    const w = window as unknown as { nav?: Promise<Array<[number, number, number, string]>> }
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
        if ((still > 20 && now - t0 > 200) || now - t0 > 3000) resolve(rows)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  await act()
  return page.evaluate(() => (window as unknown as { nav: Promise<Array<[number, number, number, string]>> }).nav)
}
// When the motion ended: the first frame of the final resting place.
const settledAt = (rows: Array<[number, number, number, string]>) => {
  const last = rows.at(-1)!
  return rows.find((r, i) => rows.slice(i).every((s) => s[1] === last[1] && s[2] === last[2]))![0]
}

test.skipIf(!ready)('a row pushes its chat in over the list and Back pops it off, as iOS and the swipe do', async () => {
  const page = await phone()
  const w = 390
  // Back: the chat slides off to the right over the list, which rises from 30% to the left.
  const pop = await frames(page, () => page.locator('.chat-header .menu').tap())
  const mid = pop.filter((r) => r[2] > 40 && r[2] < w - 40)
  expect(mid.length, 'frames with the chat on its way out').toBeGreaterThan(3)
  for (const [, list, chat, top] of mid) {
    expect(top).toBe('chat')
    // The list moves a third as far, from -30% to 0.
    expect(Math.abs(list - (chat / w - 1) * 0.3 * w)).toBeLessThanOrEqual(2)
  }
  expect(pop.at(-1)!.slice(1, 3)).toEqual([0, 0])
  expect(settledAt(pop)).toBeGreaterThan(250)
  expect(settledAt(pop)).toBeLessThan(700)
  await page.screenshot({ path: path.join(shots, 'nav-popped.png') })
  // A row: the chat comes in from the right and the list drifts left beneath it.
  const push = await frames(page, () => page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap())
  const coming = push.filter((r) => r[2] > 40 && r[2] < w - 40)
  expect(coming.length, 'frames with the chat on its way in').toBeGreaterThan(3)
  for (const [, list, chat, top] of coming) {
    expect(top).toBe('chat')
    expect(Math.abs(list - (chat / w - 1) * 0.3 * w)).toBeLessThanOrEqual(2)
  }
  expect(settledAt(push)).toBeGreaterThan(250)
  expect(settledAt(push)).toBeLessThan(700)
  expect(await page.evaluate(() => [document.querySelector('.sidebar.open'), document.documentElement.dataset['stack'], getComputedStyle(document.querySelector('.app > .chat')!).transform])).toEqual([null, undefined, 'none'])
  // A swipe back let go half way finishes on the same curve, from where it was.
  const f = await finger(page, [40, Y])
  await f.to([235, Y])
  const finish = await frames(page, () => f.lift())
  // No jump back to the start: every frame is at or past where the finger let go (195).
  expect(Math.min(...finish.map((r) => r[2]).filter((x, i) => i < finish.findIndex((r) => r[2] === 0) || finish.every((r) => r[2] !== 0)))).toBeGreaterThanOrEqual(190)
  await page.locator('.sidebar.open').waitFor()
  expect(finish.at(-1)!.slice(1, 3)).toEqual([0, 0])
  expect(await page.evaluate(() => { const s = document.querySelector<HTMLElement>('.sidebar')!.style; return [s.transform, s.filter, s.zIndex, document.querySelector('.chat.swiping')] })).toEqual(['', '', '', null])
  await page.context().close()
})

test.skipIf(!ready)('a swipe back caught during a push takes the chat from where it is, with no jump', async () => {
  const page = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await page.locator('.sidebar .channel', { hasText: 'swipes' }).first().tap()
  await page.waitForTimeout(60)
  const at = Math.round((await box(page, '.app > .chat'))!.x)
  expect(at).toBeGreaterThan(40)
  // The finger lands and moves 20pt right while the chat is still on its way in: the chat
  // stays where the push had got it, plus the 20pt (it used to jump back to x = 20).
  const f = await finger(page, [200, Y])
  await f.to([220, Y], { steps: 1, ms: 10 })
  const now = Math.round((await box(page, '.app > .chat'))!.x)
  expect(now).toBeGreaterThan(30)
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

// Per frame while a panel comes or goes: [ms, panel x, panel y, chat x] (the panel's null once it is gone).
async function panelFrames(page: Page, act: () => Promise<unknown>) {
  await page.evaluate(() => {
    const w = window as unknown as { moved?: Promise<Array<[number, number | null, number | null, number]>> }
    w.moved = new Promise((resolve) => {
      const rows: Array<[number, number | null, number | null, number]> = []
      const t0 = performance.now()
      const tick = (now: number) => {
        const p = document.querySelector('.side-panel')?.getBoundingClientRect()
        rows.push([now - t0, p ? Math.round(p.x) : null, p ? Math.round(p.y) : null, Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x)])
        if (now - t0 > 900) resolve(rows)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  await act()
  return page.evaluate(() => (window as unknown as { moved: Promise<Array<[number, number | null, number | null, number]>> }).moved)
}

test.skipIf(!ready)('panels on a phone: Search pushes in from the right and Back pops it; Threads rises from the bottom and its X lowers it', async () => {
  const page = await phone()
  const w = 390
  const opening = await panelFrames(page, () => page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap())
  const sliding = opening.filter((r) => r[1] !== null && r[1] > 20 && r[1] < w - 20)
  expect(sliding.length, 'frames with Search on its way in').toBeGreaterThan(3)
  // The chat beneath drifts a third as far the other way.
  for (const [, x, , chat] of sliding) expect(Math.abs(chat - (x! / w - 1) * 0.3 * w)).toBeLessThanOrEqual(2)
  expect(opening.at(-1)!.slice(1)).toEqual([0, 0, 0])
  const closing = await panelFrames(page, () => page.locator('.side-panel .panel-back').tap())
  expect(closing.filter((r) => r[1] !== null && r[1] > 20 && r[1] < w - 20).length, 'frames with Search on its way out').toBeGreaterThan(3)
  expect(closing.at(-1)!.slice(1)).toEqual([null, null, 0])
  // Threads is a modal: up from the bottom, the chat stays put.
  await page.locator('.chat-header .chat-title').tap()
  const rising = await panelFrames(page, () => page.locator('.sheet-layer button', { hasText: 'Threads' }).first().tap())
  const up = rising.filter((r) => r[2] !== null && r[2] > 40 && r[2] < 800)
  expect(up.length, 'frames with Threads on its way up').toBeGreaterThan(3)
  expect(up.every((r) => r[1] === 0 && r[3] === 0)).toBe(true)
  const lowering = await panelFrames(page, () => page.locator('.side-panel .panel-back').tap())
  expect(lowering.filter((r) => r[2] !== null && r[2] > 40 && r[2] < 800).length, 'frames with Threads on its way down').toBeGreaterThan(3)
  expect(lowering.at(-1)!.slice(1)).toEqual([null, null, 0])
  await page.context().close()
})

test.skipIf(!ready)('swipe right on a panel with Back: it follows the finger off to the right, past a third it closes, short of that it springs back', async () => {
  const page = await phone()
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.waitForTimeout(500)
  const f = await finger(page, [60, 600])
  await f.to([260, 600])
  await expect.poll(async () => Math.round((await box(page, '.side-panel'))?.x ?? -1)).toBe(200)
  // The chat comes up from beneath, as it does under the list.
  expect(Math.round((await box(page, '.app > .chat'))!.x)).toBe(Math.round((200 / 390 - 1) * 0.3 * 390))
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
  expect(Math.round((await box(page, '.sidebar'))!.x)).toBe(Math.round((190 / 390 - 1) * 0.3 * 390))
  await page.screenshot({ path: path.join(shots, 'swipe-list-mid.png') })
  await f.lift()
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

test.skipIf(!ready)('a panel opened from the list (Scheduled on the rail) pushes over the list, which drifts beneath it, and a swipe takes it off', async () => {
  const page = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    const w = window as unknown as { moved?: Promise<Array<[number, number]>> }
    w.moved = new Promise((resolve) => {
      const rows: Array<[number, number]> = []
      const t0 = performance.now()
      const tick = (now: number) => {
        const p = document.querySelector('.side-panel')?.getBoundingClientRect()
        if (p) rows.push([Math.round(p.x), Math.round(document.querySelector('.sidebar')!.getBoundingClientRect().x)])
        if (now - t0 > 700) resolve(rows)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  await page.locator('.rail [aria-label^="Scheduled"]').tap()
  const rows = await page.evaluate(() => (window as unknown as { moved: Promise<Array<[number, number]>> }).moved)
  const mid = rows.filter(([x]) => x > 20 && x < 370)
  expect(mid.length).toBeGreaterThan(3)
  for (const [x, list] of mid) expect(Math.abs(list - (x / 390 - 1) * 0.3 * 390)).toBeLessThanOrEqual(2)
  expect(rows.at(-1)).toEqual([0, 0])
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
    await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().tap()
    await page.waitForTimeout(600)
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
