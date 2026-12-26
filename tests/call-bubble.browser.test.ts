// The call bubble: on a phone, a voice room an extension floats as a face (the test fixture's)
// shows a round face over the other screens in place of the call pill. Dragged, it follows the
// finger and springs to the nearer side, clear of the header, the message box and a shrunken
// window; this device remembers where. The first tap fans mute, deafen and hang up toward the
// middle, the second returns to the call, where it is hidden. Desktops keep the strip.
// BUBBLE_VIDEO=<dir> records the phone's run; stills go to HUB_SCREENSHOTS (or the temp folder).
// Needs a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides); builds the fixture app itself.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContextOptions, type CDPSession, type Page } from 'playwright-core'
import { LOGIN, startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'
import { chrome, fixtureWeb } from './fixture-kit.ts'
import { Hub } from '../src/hub.ts'

const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const video = process.env['BUBBLE_VIDEO']

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let room: { id: string }

function workletThroughFetch() {
  const add = AudioWorklet.prototype.addModule
  AudioWorklet.prototype.addModule = async function (url: string | URL, options?: WorkletOptions) {
    const text = await (await fetch(url)).text()
    return add.call(this, URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), options)
  }
}

// For the recording: a dot where the finger is.
function showTouches() {
  addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div')
    dot.style.cssText = 'position:fixed;z-index:99999;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:rgb(255 255 255 / 0.35);border:2px solid rgb(255 255 255 / 0.8);pointer-events:none;display:none;left:0;top:0'
    document.body.append(dot)
    const at = (e: PointerEvent) => {
      dot.style.left = `${e.clientX}px`
      dot.style.top = `${e.clientY}px`
    }
    addEventListener('pointerdown', (e) => (at(e), (dot.style.display = 'block')), true)
    addEventListener('pointermove', at, true)
    addEventListener('pointerup', () => setTimeout(() => (dot.style.display = 'none'), 120), true)
  })
}

const go = (p: Page, hash: string) => p.evaluate((hash) => { location.hash = hash }, hash)

async function device(options: BrowserContextOptions, storage: Record<string, string>) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', bypassCSP: true, ...options })
  await context.addInitScript(workletThroughFetch)
  // A device he has unmuted on: the mic now starts muted until he does (you-bar-parity), and this is about the call, not that.
  await context.addInitScript((() => { if (localStorage.getItem('voice:mute') === null) localStorage.setItem('voice:mute', '0') }))
  await context.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, v) }, storage)
  if (options.recordVideo) await context.addInitScript(showTouches)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.routeWebSocket(/\/client\/voice/, () => {})
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`phone-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  return { page, cdp }
}

// A finger from one point to another over `ms`; `hold` keeps it still before letting go (no throw).
async function drag(p: Page, cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, { ms = 360, hold = 160 } = {}) {
  // Stamped with the finger's own clock, so a busy machine cannot turn a flick into a hold.
  const steps = Math.max(6, Math.round(ms / 16))
  const t0 = Date.now() / 1000
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }], timestamp: t0 })
  for (let i = 1; i <= steps; i++) {
    const k = i / steps
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }], timestamp: t0 + (k * ms) / 1000 })
    await p.waitForTimeout(ms / steps)
  }
  if (hold) await p.waitForTimeout(hold)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: t0 + (ms + (hold || 16)) / 1000 })
}

const rest = (p: Page) => p.waitForFunction(() => { const b = document.querySelector<HTMLElement>('.call-bubble'); return b && !('moving' in b.dataset) })
const box = async (p: Page) => (await p.locator('.call-bubble').boundingBox())!
const centre = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

beforeAll(async () => {
  if (!chrome) return
  const webDir = await fixtureWeb()
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  room = await seedVoiceRoom(hub, demo)
  browser = await chromium.launch({ executablePath: chrome, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!chrome) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// Back through the chats before this one, to the channel list.
async function toList(p: Page) {
  for (let i = 0; i < 6 && !(await p.locator('.sidebar.open').count()); i++) {
    await p.locator('.voice-view .menu:visible, .app > .chat > .chat-header .menu:visible').last().tap()
    await p.waitForTimeout(500)
  }
  await p.locator('.sidebar.open').waitFor()
}

async function joined(p: Page) {
  await go(p, `#/c/${room.id}`)
  // A fresh load on the room: on phones the channel list covers it otherwise.
  await p.reload()
  await p.locator('.voice-view').getByRole('button', { name: 'Join voice' }).tap().catch(() => p.locator('.voice-view').getByRole('button', { name: 'Join voice' }).click())
  await p.locator('.voice-view').getByRole('button', { name: 'Leave voice' }).waitFor()
}

test.skipIf(!chrome)('phone: the call floats as a face that drags, springs to the nearer side clear of the header and the box, fans its controls on a tap and returns to the call on the second', async () => {
  const size = { width: 390, height: 844 }
  const { page: p, cdp } = await device({ viewport: size, hasTouch: true, isMobile: true, ...(video && { recordVideo: { dir: video, size } }) }, { 'fixture.bubble': room.id })
  try {
    await joined(p)
    const bubble = p.locator('.call-bubble'), face = bubble.locator('.call-bubble-face')
    // In the room: its own controls, no bubble, no pill.
    expect(await bubble.count()).toBe(0)

    // In a thread: the face, not the pill, at the top right under the header and the bar of what is new.
    await go(p, `#/c/${demo.thread.id}`)
    await p.locator('.footer:visible').first().waitFor()
    await bubble.waitFor()
    await rest(p)
    expect(await p.locator('.call-pill').count()).toBe(0)
    const head = (await p.locator('.chat > .chat-header').first().boundingBox())!
    let b = await box(p)
    expect(b.width).toBe(64)
    expect(b.x).toBe(390 - 12 - 64)
    expect(b.y).toBeCloseTo(head.y + head.height + 45 + 8, 0)
    // The ring is the level: loud, then quiet.
    await p.evaluate(() => { (window as { fixtureLevel?: number }).fixtureLevel = 1 })
    await expect.poll(() => p.locator('.call-bubble-ring').evaluate((el) => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0.9)
    await p.evaluate(() => { (window as { fixtureLevel?: number }).fixtureLevel = 0 })
    await expect.poll(() => p.locator('.call-bubble-ring').evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(0)
    await p.evaluate(() => { delete (window as { fixtureLevel?: number }).fixtureLevel })

    // It follows the finger 1:1.
    const start = centre(b)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x - i * 15, y: start.y + i * 25 }] })
    await p.waitForTimeout(50)
    const held = await box(p)
    expect(held.x + held.width / 2).toBeCloseTo(start.x - 150, 0)
    expect(held.y + held.height / 2).toBeCloseTo(start.y + 250, 0)
    // Let go just left of the middle, still: to the left side, at that height.
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y: start.y + 250 }] })
    await p.waitForTimeout(150)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await rest(p)
    b = await box(p)
    expect(b.x).toBe(12)
    expect(b.y + 32).toBeCloseTo(start.y + 250, 0)
    if (!video) fs.mkdirSync(shots, { recursive: true })
    await p.screenshot({ path: path.join(shots, 'call-bubble-phone-rest.png') })

    // Just right of the middle: the right side.
    await drag(p, cdp, centre(b), { x: 230, y: 400 })
    await rest(p)
    b = await box(p)
    expect(b.x).toBe(390 - 12 - 64)
    // Thrown: a quick flick right to left ends on the left though let go right of the middle.
    await drag(p, cdp, centre(b), { x: 225, y: 380 }, { ms: 60, hold: 0 })
    await rest(p)
    b = await box(p)
    expect(b.x).toBe(12)

    // Dropped on the message box or above the top: it stays clear of the box and the header.
    const footer = (await p.locator('.footer:visible').first().boundingBox())!
    await drag(p, cdp, centre(b), { x: 60, y: 830 })
    await rest(p)
    b = await box(p)
    expect(b.x).toBe(12)
    expect(b.y + b.height).toBeLessThanOrEqual(footer.y - 8 + 0.5)
    expect(b.y + b.height).toBeGreaterThan(footer.y - 12)
    const low = b.y
    // A shorter window (the keyboard up): it rises above the box, and comes back down after.
    await p.setViewportSize({ width: 390, height: 520 })
    await rest(p)
    await expect.poll(async () => { const f = (await p.locator('.footer:visible').first().boundingBox())!; const n = await box(p); return n.y + n.height <= f.y - 8 + 0.5 && n.y + n.height > f.y - 12 }).toBe(true)
    await p.setViewportSize(size)
    await expect.poll(async () => (await box(p)).y).toBeCloseTo(low, 0)
    // The app's keyboard laid over the page (--kb-height): above it too, and back down after.
    await p.evaluate(() => document.documentElement.style.setProperty('--kb-height', '300px'))
    await expect.poll(async () => { const n = await box(p); return n.y + n.height }).toBeLessThanOrEqual(844 - 300 - 12 + 0.5)
    await p.evaluate(() => document.documentElement.style.removeProperty('--kb-height'))
    await expect.poll(async () => (await box(p)).y).toBeCloseTo(low, 0)
    await rest(p)
    await drag(p, cdp, centre(await box(p)), { x: 320, y: 10 })
    await rest(p)
    b = await box(p)
    expect(b.x).toBe(390 - 12 - 64)
    expect(b.y).toBeCloseTo(head.y + head.height + 45 + 8, 0)
    await drag(p, cdp, centre(b), { x: 340, y: 360 })
    await rest(p)
    b = await box(p)

    // First tap: mute, deafen and hang up fan out toward the middle, 44pt each.
    const fan = bubble.locator('.call-bubble-actions')
    await face.tap()
    const mute = fan.getByRole('button', { name: 'Mute' }), deafen = fan.getByRole('button', { name: 'Deafen' }), hang = fan.getByRole('button', { name: 'Leave voice' })
    await hang.waitFor()
    await p.waitForTimeout(400)
    const buttons = [(await mute.boundingBox())!, (await deafen.boundingBox())!, (await hang.boundingBox())!]
    for (const x of buttons) {
      expect([x.width, x.height]).toEqual([44, 44])
      expect(x.x + x.width).toBeLessThanOrEqual(b.x)
      expect(x.x).toBeGreaterThanOrEqual(0)
    }
    expect(buttons[0]!.x).toBeGreaterThan(buttons[1]!.x)
    expect(buttons[1]!.x).toBeGreaterThan(buttons[2]!.x)
    // Mute works and keeps the fan out; a tap elsewhere folds it. (On a slow machine the idle
    // fold can come between two steps: each step starts from a freshly opened fan.)
    const out = async () => {
      if (await hang.isVisible()) await p.touchscreen.tap(195, 300)
      await hang.waitFor({ state: 'hidden' })
      await face.tap()
      await hang.waitFor()
    }
    await out()
    await p.waitForTimeout(350)
    await p.screenshot({ path: path.join(shots, 'call-bubble-phone-fanned.png') })
    await out()
    await mute.tap()
    await fan.getByRole('button', { name: 'Unmute' }).waitFor()
    await bubble.locator('.call-bubble-badge').waitFor()
    await p.touchscreen.tap(195, 300)
    await hang.waitFor({ state: 'hidden' })
    // Idle, it folds by itself.
    await face.tap()
    await hang.waitFor()
    await p.waitForTimeout(3300)
    expect(await hang.isVisible()).toBe(false)
    // On the left, the fan opens to the right.
    await drag(p, cdp, centre(await box(p)), { x: 40, y: 420 })
    await rest(p)
    b = await box(p)
    await face.tap()
    await hang.waitFor()
    await p.waitForTimeout(400)
    expect((await fan.getByRole('button', { name: 'Unmute' }).boundingBox())!.x).toBeGreaterThanOrEqual(b.x + b.width)
    await out()
    await fan.getByRole('button', { name: 'Unmute' }).tap()

    // Second tap: back to the call, where the face is hidden.
    await out()
    await face.tap()
    await p.waitForURL(new RegExp(room.id))
    await p.locator('.voice-view').getByRole('button', { name: 'Leave voice' }).waitFor()
    await bubble.waitFor({ state: 'detached' })
    await p.waitForTimeout(500)

    // The channel list pulled over the call: the face floats over it, where it was left, and the
    // list has no strip for this room and keeps no room for one.
    await toList(p)
    await bubble.waitFor()
    await rest(p)
    await p.waitForTimeout(450)
    const over = await box(p)
    expect(over.x).toBe(b.x)
    expect(await p.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('.call-bubble-face')), [over.x + 32, over.y + 32])).toBe(true)
    expect(await p.locator('.voice-strip').count()).toBe(0)
    expect(await p.evaluate(() => document.documentElement.dataset['voice'])).toBe('off')
    // A row opens its chat under the face, which stays.
    await p.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).first().tap()
    await p.waitForFunction(() => !document.querySelector('.sidebar.open'))
    await p.locator('.footer:visible').first().waitFor()
    expect(await bubble.count()).toBe(1)

    // This device remembers the side and the height.
    await rest(p)
    await p.waitForTimeout(450)
    expect(await box(p)).toEqual(b)
    // Hanging up from the fan ends the call and the face.
    await out()
    await hang.tap()
    await bubble.waitFor({ state: 'detached' })
    expect(await p.locator('.call-pill').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!chrome)('desktop: the same room keeps the strip, with no face', async () => {
  const { page: p } = await device({ viewport: { width: 1280, height: 800 } }, { 'fixture.bubble': room.id })
  try {
    await joined(p)
    await go(p, `#/c/${demo.thread.id}`)
    await p.locator('.voice-strip').waitFor()
    await p.waitForTimeout(300)
    expect(await p.locator('.call-bubble').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!chrome)('phone: a room that draws round its face has its drawing in place of the ring, and rests a little further in', async () => {
  const { page: p } = await device({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, { 'fixture.bubble': room.id, 'fixture.around': '1' })
  try {
    await joined(p)
    await go(p, `#/c/${demo.thread.id}`)
    await p.locator('.call-bubble').waitFor()
    await rest(p)
    expect(await p.locator('.call-bubble-ring').count()).toBe(0)
    const b = await box(p)
    // One and a half times the face, centred on it, and no touch lands on it.
    const drawn = (await p.locator('.call-bubble-around .fixture-around').boundingBox())!
    expect([drawn.width, drawn.height]).toEqual([96, 96])
    expect([drawn.x + 48, drawn.y + 48]).toEqual([b.x + 32, b.y + 32])
    expect(await p.locator('.call-bubble-around').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
    // Its drawing stays on the screen: 20pt in from the side, not 12.
    expect(b.x).toBe(390 - 20 - 64)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!chrome)('phone: a room that does not float keeps the pill on other screens and the strip in the list', async () => {
  const { page: p } = await device({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, {})
  try {
    await joined(p)
    // Off reads the same on the mic and the headphones: red on the red tint.
    const off = p.locator('.voice-controls .voice-button.off')
    for (const name of ['Mute', 'Deafen']) await p.locator('.voice-controls').getByRole('button', { name, exact: true }).tap()
    await expect.poll(() => off.count()).toBe(2)
    await expect.poll(async () => new Set(await off.evaluateAll((all) => all.map((b) => { const s = getComputedStyle(b); return s.color + s.backgroundColor }))).size).toBe(1)
    for (const name of ['Undeafen', 'Unmute']) if (await p.locator('.voice-controls').getByRole('button', { name, exact: true }).count()) await p.locator('.voice-controls').getByRole('button', { name, exact: true }).tap()
    await go(p, `#/c/${demo.thread.id}`)
    await p.locator('.call-pill').waitFor()
    expect(await p.locator('.call-bubble').count()).toBe(0)
    await toList(p)
    await p.locator('.sidebar.open .voice-strip:not(.call-pill)').waitFor()
    expect(await p.evaluate(() => document.documentElement.dataset['voice'])).toBe('on')
    expect(await p.locator('.call-bubble').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)
