// A long press is one thing, decided in one place (web/src/gesture.ts hold()), for every surface.
// Xipz, on his iPhone: pinching and moving a picture about in the viewer fired a long press (the
// haptic, and the picture's sheet with Copy Image) in the middle of the gesture. A hold ends the
// moment a second finger lands, wherever it lands and even when both land together, and the
// moment the finger moves past the slop; it never fires during a pinch or a pan, nor while one of
// a pinch's fingers is still down after it. What is under an open viewer hears no touch.
// The last tests are the blanket ones: every surface that waits for a long press, found on the
// screen and not listed here, drops its wait for each of those reasons.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { initHub } from '../src/config.ts'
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
let origin: string
let thread: Awaited<ReturnType<typeof demo.kimaki.threads.create>>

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

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  // Recording how he uses the app is on by default (src/telemetry.ts); after a touch it looks at the open layers
  // 350 ms later (web/src/telemetry.ts layersSoon), a timer the spy below would count as a long-press wait.
  await hub.telemetry.set(false)
  demo = await startDemoBot(hub)
  thread = await demo.kimaki.threads.create({ name: 'One hold' })
  for (let i = 0; i < 12; i++) await thread.send(`Paragraph ${i} of what the agent wrote, long enough to wrap onto a second line on a phone.`)
  await thread.send('A link to https://example.com/a-page for the hold.')
  // Wide and short, as a sheet of stills is: on a phone there is room above and below it, where
  // the second finger of a pinch lands.
  await thread.send({ content: 'A picture', files: [{ attachment: png(600, 150), name: 'picture.png' }] })
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

type At = { x: number; y: number }

// Every wait for a long press, whoever starts it: a timer of a hold's length set while a finger
// is coming down. Kept until it is cleared or has run.
const SPY = () => {
  const w = window as unknown as { __waits: Map<number, number>; __fired: number }
  w.__waits = new Map()
  w.__fired = 0
  const set = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window)
  let coming = false
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return
    coming = true
    set(() => { coming = false }, 0)
  }, true)
  window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
    if (!coming || typeof fn !== 'function' || !(ms! >= 300 && ms! <= 1000)) return set(fn, ms, ...rest)
    const id: number = set(() => { w.__waits.delete(id); w.__fired++; (fn as (...a: unknown[]) => void)(...rest) }, ms)
    w.__waits.set(id, ms!)
    return id
  }) as typeof window.setTimeout
  window.clearTimeout = ((id?: number) => { if (id !== undefined) w.__waits.delete(id); clear(id) }) as typeof window.clearTimeout
}
const waits = (page: Page) => page.evaluate(() => (window as unknown as { __waits: Map<number, number> }).__waits.size)
const fired = (page: Page) => page.evaluate(() => (window as unknown as { __fired: number }).__fired)

async function phone(hash = `#/c/${thread?.id}`) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'no-preference' })
  await context.addInitScript(SPY)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/${hash}`)
  const cdp = await context.newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...points: At[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ ...p, id: i + 1 })) })
  return { page, cdp, touch }
}
async function viewer() {
  const p = await phone()
  await p.page.locator('.message', { hasText: 'A picture' }).locator('.media-open').click()
  await p.page.locator('.lightbox-stage img').waitFor()
  await p.page.waitForTimeout(400)
  const b = (await p.page.locator('.lightbox-stage img').boundingBox())!
  // The middle of the picture, and a point of the viewer well under it, off the picture.
  const on = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  const beside = { x: on.x + 40, y: Math.round(b.y + b.height + 160) }
  expect(await p.page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('.lightbox')) && !document.elementFromPoint(x!, y!)?.closest('img'), [beside.x, beside.y])).toBe(true)
  return { ...p, on, beside }
}
const sheets = (page: Page) => page.locator('.sheet-layer').count()
// A hold's time and more.
const HELD = 900

test.skipIf(!ready)('viewer: two fingers that land together, one on the picture and one beside it, are a pinch and never a long press', async () => {
  const { page, touch, on, beside } = await viewer()
  await touch('touchStart', on, beside)
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'held still, two fingers open nothing').toBe(0)
  for (let i = 1; i <= 6; i++) { await touch('touchMove', { x: on.x, y: on.y - i * 8 }, { x: beside.x, y: beside.y + i * 8 }); await page.waitForTimeout(16) }
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'nor in the middle of the pinch').toBe(0)
  // One finger of the pinch stays down, still: it is the pinch's, not a new press.
  await touch('touchEnd', { x: on.x, y: on.y - 48 })
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'nor with one of its fingers left down').toBe(0)
  expect(await fired(page), 'no wait for a long press ran its time').toBe(0)
  // The other comes back down beside it, and both rest.
  await touch('touchStart', { x: on.x, y: on.y - 48 }, { x: on.x + 60, y: on.y - 48 })
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'nor when a finger comes back down').toBe(0)
  await touch('touchEnd')
  await page.waitForTimeout(300)
  expect(await sheets(page)).toBe(0)
  // After it, with every finger up, a finger held on the picture is a long press as before.
  const b = (await page.locator('.lightbox-stage img').boundingBox())!
  await touch('touchStart', { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) })
  await page.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Copy Image' }).waitFor()
  await touch('touchEnd')
  await page.context().close()
}, 60_000)

// Chromium sends fingers that land together as two touchstarts, one after the other; WebKit (his
// iPhone) sends one touchstart that holds both. Its events, as WebKit orders them: the pointers
// come down, then the one touchstart.
test.skipIf(!ready)('viewer: two fingers in one touchstart, as WebKit sends fingers that land together, are a pinch and never a long press', async () => {
  const { page, on, beside } = await viewer()
  await page.evaluate(([x, y, bx, by]) => {
    const img = document.querySelector('.lightbox-stage img')!, stage = document.elementFromPoint(bx!, by!)!
    const finger = (id: number, target: Element, cx: number, cy: number) => new Touch({ identifier: id, target, clientX: cx, clientY: cy })
    const a = finger(1, img, x!, y!), b = finger(2, stage, bx!, by!)
    img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
    stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, pointerType: 'touch', clientX: bx, clientY: by }))
    img.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [a, b], targetTouches: [a], changedTouches: [a, b] }))
  }, [on.x, on.y, beside.x, beside.y])
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'held still, two fingers open nothing').toBe(0)
  expect(await fired(page), 'the wait ended as the two landed').toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('viewer: a second finger that lands later, off the picture, ends the first one\'s hold; so does a finger that moves and then rests', async () => {
  const { page, touch, on, beside } = await viewer()
  await touch('touchStart', on)
  await page.waitForTimeout(150)
  expect(await waits(page), 'the picture waits for a long press').toBeGreaterThan(0)
  await touch('touchStart', on, beside)
  expect(await waits(page), 'and stops waiting as the second finger lands').toBe(0)
  await page.waitForTimeout(HELD)
  expect(await sheets(page)).toBe(0)
  // Pinch out, so that one finger moves the picture about.
  for (let i = 1; i <= 8; i++) { await touch('touchMove', { x: on.x, y: on.y - i * 10 }, { x: beside.x, y: beside.y + i * 10 }); await page.waitForTimeout(16) }
  await touch('touchEnd')
  await page.waitForTimeout(400)
  expect(await page.locator('.lightbox[data-pinched]').count(), 'the picture is zoomed').toBe(1)
  // One finger moves it, then rests on it for longer than a hold.
  await touch('touchStart', on)
  await page.waitForTimeout(60)
  for (let i = 1; i <= 6; i++) { await touch('touchMove', { x: on.x + i * 6, y: on.y + i * 4 }); await page.waitForTimeout(16) }
  expect(await waits(page), 'a finger that moved waits for nothing').toBe(0)
  await page.waitForTimeout(HELD)
  expect(await sheets(page), 'a pan that rests is not a long press').toBe(0)
  await touch('touchEnd')
  expect(await fired(page)).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('viewer: what is under it hears no touch, and does not move', async () => {
  const { page, touch, on, beside } = await viewer()
  // Everything of the app under the viewer, listened to at its root.
  await page.evaluate(() => {
    const w = window as unknown as { __under: string[] }
    w.__under = []
    for (const type of ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'pointermove', 'click', 'contextmenu']) document.querySelector('.app')!.addEventListener(type, () => w.__under.push(type), true)
  })
  const place = () => page.evaluate(() => ({ chatX: Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x), scrolled: Math.round(document.querySelector('.messages')!.scrollTop), list: Boolean(document.querySelector('.sidebar.open')), pull: document.documentElement.dataset['pull'] ?? null, hash: location.hash }))
  const before = await place()
  // The viewer covers the whole screen: no point of it shows the app first.
  expect(await page.evaluate(() => { const out: string[] = []; for (let x = 5; x < innerWidth; x += 60) for (let y = 5; y < innerHeight; y += 60) if (!document.elementFromPoint(x, y)?.closest('.lightbox')) out.push(`${x},${y}`); return out })).toEqual([])
  // A pinch out, a move about in every direction (the swipes of the app under it: back to the
  // list from the left edge, the members from the right), and a hold.
  await touch('touchStart', on, beside)
  for (let i = 1; i <= 8; i++) { await touch('touchMove', { x: on.x, y: on.y - i * 10 }, { x: beside.x, y: beside.y + i * 10 }); await page.waitForTimeout(16) }
  await touch('touchEnd')
  await page.waitForTimeout(300)
  for (const [from, to] of [[{ x: 12, y: on.y }, { x: 300, y: on.y }], [{ x: 370, y: on.y }, { x: 80, y: on.y }], [{ x: 200, y: 600 }, { x: 200, y: 200 }]] as const) {
    await touch('touchStart', from)
    for (let i = 1; i <= 10; i++) { await touch('touchMove', { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }); await page.waitForTimeout(16) }
    expect(await place(), 'the app under the viewer stays where it is').toEqual(before)
    await touch('touchEnd')
    await page.waitForTimeout(300)
  }
  expect(await page.locator('.lightbox').count(), 'the viewer is still open').toBe(1)
  const b = (await page.locator('.lightbox-stage img').boundingBox())!
  await touch('touchStart', { x: Math.round(Math.max(40, Math.min(350, b.x + b.width / 2))), y: Math.round(Math.max(120, Math.min(700, b.y + b.height / 2))) })
  await page.locator('.sheet-layer .sheet').waitFor()
  await touch('touchEnd')
  await page.waitForTimeout(300)
  // The long press was the picture's own: its sheet, and not also the message's under it.
  expect(await sheets(page)).toBe(1)
  expect(await page.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Copy Image' }).count()).toBe(1)
  expect(await page.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Reply' }).count()).toBe(0)
  expect(await page.evaluate(() => (window as unknown as { __under: string[] }).__under), 'no event reached the app').toEqual([])
  expect(await place()).toEqual(before)
  await page.context().close()
}, 60_000)

// Every surface on a screen that waits for a long press: found by pressing, not by a list of names.
// A finger comes down on each thing that can be pressed; where a wait of a hold's length starts,
// it is a long-press surface, whatever code started the wait.
async function surfaces(page: Page, touch: Awaited<ReturnType<typeof phone>>['touch']) {
  const points: Array<At & { what: string }> = await page.evaluate(() => {
    const seen = new Set<string>()
    const out: Array<{ x: number; y: number; what: string }> = []
    for (const el of document.querySelectorAll<HTMLElement>('[data-press], button, a, [role=button], img, .message, .avatar')) {
      const r = el.getBoundingClientRect()
      if (r.width < 8 || r.height < 8) continue
      const x = Math.round(r.left + Math.min(r.width / 2, 150)), y = Math.round(r.top + r.height / 2)
      if (x < 4 || y < 60 || x > innerWidth - 4 || y > innerHeight - 120) continue
      const top = document.elementFromPoint(x, y)
      if (!top || !(el === top || el.contains(top))) continue
      const what = `${el.tagName.toLowerCase()}.${el.className.toString().split(' ').slice(0, 2).join('.')}`
      if (seen.has(what)) continue
      seen.add(what)
      out.push({ x, y, what })
    }
    return out
  })
  const found: Array<At & { what: string }> = []
  for (const p of points) {
    await touch('touchStart', p)
    await page.waitForTimeout(30)
    if (await waits(page)) found.push(p)
    // Taken away by the system, not lifted: no tap, so nothing opens and the screen stays as it is.
    await touch('touchCancel')
    await page.waitForTimeout(40)
    expect(await waits(page), `${p.what}: a touch that ended leaves no wait`).toBe(0)
  }
  return found
}

for (const screen of ['a chat', 'the list'] as const) {
  test.skipIf(!ready)(`every long-press surface of ${screen}: a second finger, two fingers together and a move each end its wait`, async () => {
    const list = screen === 'the list'
    const { page, touch } = await phone()
    await page.locator('.messages .message').first().waitFor()
    await page.waitForTimeout(800)
    if (list) {
      await page.locator('.chat-header button').first().tap()
      await page.locator('.sidebar.open').waitFor()
      await page.waitForTimeout(600)
    }
    const found = await surfaces(page, touch)
    // Stays on the screen between the presses: nothing may open.
    const fresh = async () => { if (await page.locator('.sheet-layer, .lightbox').count()) throw new Error('something opened') }
    expect(found.length, `long-press surfaces found: ${found.map((f) => f.what).join(', ')}`).toBeGreaterThanOrEqual(list ? 2 : 3)
    // Where the second finger lands: far from the first, on nothing that is pressed.
    const other = (p: At) => ({ x: p.x < 195 ? 380 : 10, y: p.y < 400 ? p.y + 300 : p.y - 300 })
    const still: string[] = []
    for (const p of found) {
      // A second finger, later.
      await touch('touchStart', p)
      await page.waitForTimeout(120)
      await touch('touchStart', p, other(p))
      if (await waits(page)) still.push(`${p.what}: still waits after a second finger`)
      await page.waitForTimeout(HELD)
      await touch('touchCancel')
      await page.waitForTimeout(80)
      // Two fingers together.
      await touch('touchStart', p, other(p))
      await page.waitForTimeout(40)
      if (await waits(page)) still.push(`${p.what}: waits with two fingers down together`)
      await page.waitForTimeout(HELD)
      await touch('touchCancel')
      await page.waitForTimeout(80)
      // A move past the slop, then a rest.
      await touch('touchStart', p)
      await page.waitForTimeout(60)
      for (let i = 1; i <= 4; i++) { await touch('touchMove', { x: p.x, y: p.y + i * 4 }); await page.waitForTimeout(16) }
      if (await waits(page)) still.push(`${p.what}: still waits after a move`)
      await page.waitForTimeout(HELD)
      await touch('touchCancel')
      await page.waitForTimeout(80)
      await fresh()
    }
    expect(still).toEqual([])
    expect(await fired(page), 'no wait ran its time').toBe(0)
    expect(await sheets(page)).toBe(0)
    await page.context().close()
  }, 180_000)
}

test.skipIf(!ready)('a touch screen\'s own long press (contextmenu) is nobody\'s once the touch is a move, and a mouse\'s right click is untouched', async () => {
  const { page, touch } = await phone()
  await page.locator('.messages .message').first().waitFor()
  await page.waitForTimeout(600)
  const b = (await page.locator('.messages .message .markdown', { hasText: 'Paragraph 9' }).boundingBox())!
  const at = { x: Math.round(b.x + 80), y: Math.round(b.y + b.height / 2) }
  // What any handler of the app would hear: a listener of the page's own, after the arbiter's.
  await page.evaluate(() => {
    const w = window as unknown as { __menus: number }
    w.__menus = 0
    document.body.addEventListener('contextmenu', () => w.__menus++)
  })
  const menu = () => page.evaluate(([x, y]) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y })
    document.elementFromPoint(x!, y!)!.dispatchEvent(e)
    return { heard: (window as unknown as { __menus: number }).__menus, refused: e.defaultPrevented }
  }, [at.x, at.y])
  await touch('touchStart', at)
  for (let i = 1; i <= 4; i++) { await touch('touchMove', { x: at.x, y: at.y + i * 4 }); await page.waitForTimeout(16) }
  expect(await menu(), 'a scroll under way: the menu is refused and no handler hears it').toEqual({ heard: 0, refused: true })
  expect(await sheets(page)).toBe(0)
  await touch('touchEnd')
  await page.waitForTimeout(200)
  // With no finger down (a mouse's right click), it is heard as ever, and the message's menu opens.
  expect((await menu()).heard).toBe(1)
  await page.locator('.sheet-layer .sheet').waitFor()
  await page.context().close()
}, 60_000)
