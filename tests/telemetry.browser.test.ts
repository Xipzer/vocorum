// Interaction telemetry in a real page (web/src/telemetry.ts to src/telemetry.ts): with recording on,
// what the owner does on a desktop and on a phone reaches his hub as kinds of view, named controls,
// taps, swipes and counts of keys, never the words he typed or which thread he was in; and turning it
// off on the hub stops the page at once.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, visit, waitFor, type TestDevice } from './helpers.ts'
import type { Hub } from '../src/hub.ts'
import type { TelemetryBatch, TelemetryEvent } from '../src/telemetry.ts'
import { noteNumber } from '../web/src/red-notes.ts'
import { composerScene } from './composer-insets.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let scene: Awaited<ReturnType<typeof composerScene>>
let hub: Hub
let owner: TestDevice
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  scene = await composerScene(webDir)
  hub = scene.hub
  owner = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await scene?.stop()
})

async function open(size: 'desktop' | 'phone', channel: string): Promise<Page> {
  const phone = size === 'phone'
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const origin = `http://localhost:${hub.port}`
  const split = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, split), value: owner.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${channel}`)
  await page.locator('.composer textarea').waitFor()
  return page
}

const dir = () => path.join(hub.options.paths.root, 'telemetry')
const raw = () => (fs.existsSync(dir()) ? fs.readdirSync(dir(), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(dir(), f), 'utf8')).join('') : '')
const events = (): TelemetryEvent[] => raw().split('\n').filter(Boolean).flatMap((line) => (JSON.parse(line) as TelemetryBatch).events)
// The page sends when it goes to the back; the test says so instead of waiting ten seconds.
const sendNow = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))

test.skipIf(!ready)('nothing is recorded and no circle is there until he turns it on', async () => {
  expect(hub.telemetry.enabled).toBe(false)
  const p = await open('desktop', scene.plain)
  try {
    const mark = p.locator('.recording-mark')
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => document.documentElement.dataset['recording'] ?? null)).toBeNull()
    expect([await mark.count(), await mark.isVisible(), raw()]).toEqual([1, false, ''])
    await hub.telemetry.set(true)
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    expect(await mark.isVisible()).toBe(true)
  } finally {
    await p.context().close()
  }
  await hub.telemetry.erase()
})

test.skipIf(!ready)('nothing is recorded or marked while the owner has turned it off', async () => {
  await hub.telemetry.set(false)
  const p = await open('desktop', scene.plain)
  try {
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => document.documentElement.dataset['recording'] ?? null)).toBeNull()
    expect(raw()).toBe('')
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('a desktop and a phone: views by kind, named controls, taps, a swipe and key counts reach the hub, never the words', async () => {
  await hub.telemetry.set(true)
  const p = await open('desktop', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await p.locator('.composer textarea').click()
    await p.keyboard.type('Hello there, a secret plan')
    await p.waitForTimeout(1200)
    await p.evaluate((id) => void (location.hash = `#/c/${id}`), scene.busy)
    await p.locator('.composer .inline-ways').waitFor()
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'view' && e.v === 'thread'))
  } finally {
    await p.context().close()
  }
  const desktop = events()
  expect(desktop.find((e) => e.k === 'view')?.v).toBe('channel')
  const tap = desktop.find((e) => e.k === 'tap')!
  expect(tap.n).toMatch(/textarea/)
  expect(tap.x).toBeGreaterThan(0)
  expect(tap.x).toBeLessThan(1)
  expect(tap.c, 'from the lift to its click').toBeGreaterThanOrEqual(0)
  expect(desktop.find((e) => e.k === 'focus')?.n).toMatch(/textarea/)
  expect(desktop.find((e) => e.k === 'keys')).toMatchObject({ c: 'Hello there, a secret plan'.length })

  const phone = await open('phone', scene.plain)
  try {
    await waitFor(() => phone.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    // A finger across the chat, left to right.
    await phone.evaluate(() => {
      const fire = (type: string, x: number, t: number) => document.querySelector('.composer')!.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: x, clientY: 400, bubbles: true }))
      fire('pointerdown', 40, 0)
      fire('pointermove', 140, 50)
      fire('pointerup', 260, 120)
    })
    await sendNow(phone)
    await waitFor(() => events().some((e) => e.k === 'swipe'))
  } finally {
    await phone.context().close()
  }
  expect(events().find((e) => e.k === 'swipe')).toMatchObject({ s: 'right', dx: 220, v: 'channel' })
  // Nothing he typed, no thread name, no id of a channel or thread.
  expect(raw()).not.toMatch(/Hello|secret plan|Speed up cold start|sample-project/)
  expect(raw()).not.toContain(scene.plain)
  expect(raw()).not.toContain(scene.busy)
  const batches = raw().split('\n').filter(Boolean).map((line) => JSON.parse(line) as TelemetryBatch)
  expect(batches.map((b) => b.size)).toEqual(expect.arrayContaining([[1440, 900], [390, 844]]))
}, 90_000)

test.skipIf(!ready)('a change of network says Wi-Fi or mobile data when the app knows it', async () => {
  await hub.telemetry.erase()
  const p = await open('phone', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await p.evaluate(() => { for (const detail of [{ path: 'up wifi,other' }, { path: 'up cellular' }, { path: 'down ' }, undefined]) window.dispatchEvent(new CustomEvent('vocorum:network', { detail })) })
    await sendNow(p)
    await waitFor(() => events().filter((e) => e.k === 'network').length === 4)
    expect(events().filter((e) => e.k === 'network').map((e) => e.s)).toEqual(['wifi', 'cellular', 'changed', 'changed'])
  } finally {
    await p.context().close()
  }
})

// The stall log's picture of what the page holds (perf.ts scene, for laying GPU memory measured from
// outside beside what was on screen): counts and sizes, never which chat.
test.skipIf(!ready)('the page says what it holds: rows, pictures by decoded and by drawn size, the kind of view', async () => {
  const p = await open('desktop', scene.busy)
  try {
    await p.locator('.message').first().waitFor()
    // A picture far larger than it is drawn: 400x300 decoded, drawn at 40x30.
    await p.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 400; canvas.height = 300
      const img = new Image()
      img.src = canvas.toDataURL()
      img.style.cssText = 'width:40px;height:30px;position:fixed;left:0;top:0'
      document.body.append(img)
      await img.decode()
    })
    const s = await p.evaluate(() => (window as unknown as { perfLog(): { scene: Record<string, number | string> } }).perfLog().scene)
    expect(s).toMatchObject({ view: 'chat', w: 1440, h: 900, canvases: 0, videos: 0 })
    expect(s['rows']).toBeGreaterThan(0)
    expect(s['nodes']).toBeGreaterThan(100)
    expect(s['imgsOver2x']).toBeGreaterThanOrEqual(1)
    expect(Number(s['imgsDecodedMB'])).toBeGreaterThanOrEqual(0.4)
    expect(Number(s['imgsShownMB'])).toBeLessThan(Number(s['imgsDecodedMB']))
    expect(JSON.stringify(s)).not.toContain(scene.busy)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('the line that says who works tells when it went and came again in one run, and nothing before that', async () => {
  await hub.telemetry.set(true)
  await hub.telemetry.erase()
  const p = await open('desktop', scene.busy)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    const line = p.locator('.footer .working-for')
    await scene.say('-# ┣ read src/config.ts')
    await line.waitFor()
    // A run with no clock is known by its steps, each for 18 s (working.ts STEP_FRESH_MS): the next one comes later.
    await line.waitFor({ state: 'detached', timeout: 25_000 })
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'view'))
    expect(events().filter((e) => e.k === 'run-line')).toEqual([])
    await p.waitForTimeout(1500)
    await scene.say('-# ┣ read src/plugins.ts')
    await line.waitFor()
    await p.waitForTimeout(100)
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'run-line'))
  } finally {
    await p.context().close()
  }
  const [fault, ...more] = events().filter((e) => e.k === 'run-line')
  expect(more).toEqual([])
  expect(fault).toMatchObject({ s: 'back', v: 'thread' })
  expect(fault!.ms).toBeGreaterThanOrEqual(1400)
  expect(fault!.c).toBeGreaterThanOrEqual(10)
  expect(raw()).not.toContain(scene.busy)
}, 90_000)

// One that comes up with no press is known from here only.
test.skipIf(!ready)('a red note tells that it came up, by itself or after a press of his, and never its words', async () => {
  await hub.telemetry.set(true)
  await hub.telemetry.erase()
  const share = "That share didn't arrive. Please share it again.", full = 'The garden has no room for another channel.'
  const notes = () => events().flatMap(({ k, t, m, v, ...rest }) => (k === 'notice' ? [rest] : []))
  const p = await open('desktop', scene.plain), sent: string[] = []
  const refused = (route: string, error: string) => p.route(route, (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { error } }) : r.fallback()))
  // What the hub answers to something shared from another app that did not reach this one.
  const lost = () => p.evaluate((chat) => { for (const at of ['/share-again', `/c/${chat}`]) { location.hash = at; window.dispatchEvent(new Event('hashchange')) } }, scene.plain)
  p.on('request', (r) => { if (r.url().endsWith('/client/telemetry')) sent.push(r.postData() ?? '') })
  try {
    await lost()
    await p.locator('.snackbar.bad', { hasText: share }).waitFor()
    await refused('**/client/channels/*/messages', 'You cannot send messages here')
    await p.locator('.composer textarea').fill('Lunch at noon?')
    await p.keyboard.press('Enter')
    await p.locator('.send-failed').waitFor()
    await refused('**/client/guilds/*/channels', full)
    await p.locator('.channel-list .category-name').first().dispatchEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 })
    await p.getByText('Create Channel', { exact: true }).first().click()
    const card = p.getByRole('dialog', { name: 'Create Channel' })
    await card.getByPlaceholder('new-channel').fill('plans')
    await card.getByRole('button', { name: 'Create Channel' }).click()
    await p.locator(`.error-pill [data-words="${full.slice(0, -1)}"]`).waitFor() // A note of one sentence has no full stop.
    await p.waitForTimeout(3100)
    // A turn of the wheel is no press.
    await p.mouse.wheel(0, 40)
    await lost()
    await waitFor(async () => { await sendNow(p); return notes().length > 3 })
  } finally {
    await p.context().close()
  }
  expect(notes()).toEqual([{ s: 'self', c: noteNumber(share) }, { s: 'pressed', c: noteNumber('Can’t be sent: You can’t post here.') }, { s: 'pressed', c: noteNumber(full) }, { s: 'self', c: noteNumber(share) }])
  expect(sent.join()).toContain('"k":"notice"')
  for (const all of [sent.join(), raw()]) expect(all).not.toMatch(/share|arrive|post here|garden|room|Lunch|plans/)
}, 60_000)

test.skipIf(!ready)('erased on the hub, an open page drops what it had waiting and goes on recording', async () => {
  await hub.telemetry.set(true)
  const p = await open('desktop', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await sendNow(p)
    await waitFor(() => raw().length > 0)
    // Something he does waits on the page, unsent, when he erases from another device.
    await p.locator('.composer textarea').click()
    await hub.telemetry.erase()
    await p.waitForTimeout(500)
    await sendNow(p)
    await p.waitForTimeout(800)
    expect(raw()).toBe('')
    // What he does after the erase is recorded again.
    await p.locator('.composer textarea').click()
    await p.waitForTimeout(100)
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'tap'))
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('turned off on the hub, an open page stops at once', async () => {
  await hub.telemetry.set(true)
  const p = await open('desktop', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await sendNow(p)
    await p.waitForTimeout(300)
    const before = raw().length
    await hub.telemetry.set(false)
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === undefined))
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await p.waitForTimeout(500)
    expect(raw().length).toBe(before)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('the mark turns to failed when the hub refuses batches twice in a row, back once one is kept; offline is not a failure', async () => {
  await hub.telemetry.set(true)
  const p = await open('desktop', scene.plain)
  const mark = () => p.evaluate(() => document.documentElement.dataset['recording'] ?? null)
  try {
    await waitFor(async () => (await mark()) === 'on')
    // Unreachable: the batches wait, nothing has failed.
    await p.route('**/client/telemetry', (r) => (r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.continue()))
    for (let n = 0; n < 3; n++) {
      await p.locator('.composer textarea').click()
      await sendNow(p)
      await p.waitForTimeout(300)
    }
    expect(await mark()).toBe('on')
    await p.unroute('**/client/telemetry')
    // Refused once: still on (a hub restarting); twice in a row: failed.
    await p.route('**/client/telemetry', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"test"}' }) : r.continue()))
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await p.waitForTimeout(300)
    expect(await mark()).toBe('on')
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await waitFor(async () => (await mark()) === 'failed')
    // The next batch the hub keeps: on again, and what waited is kept.
    await p.unroute('**/client/telemetry')
    await p.locator('.composer textarea').click()
    await sendNow(p)
    await waitFor(async () => (await mark()) === 'on')
  } finally {
    await p.context().close()
  }
}, 60_000)

// A scroll is recorded only when it is his: one his wheel or finger began on that list, not one the
// page made itself after something else he did (a list kept at its end when he taps the box). Such
// a scroll landing after an erase was taken for something he did that the erase had missed.
test.skipIf(!ready)('a scroll is recorded when he scrolls a list, not when the page moves it', async () => {
  await hub.telemetry.set(true)
  await hub.telemetry.erase()
  const p = await open('desktop', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    const list = p.locator('.chat-history')
    // The scene's channel is short: room to scroll, standing in for a long one.
    await list.evaluate((el) => { const room = document.createElement('div'); room.style.height = '3000px'; el.prepend(room); el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(400)
    // He taps the box; the page then moves the list by itself.
    await p.locator('.composer textarea').click()
    await list.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 200) })
    await p.waitForTimeout(400)
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(400)
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'tap'))
    expect(events().filter((e) => e.k === 'scroll')).toEqual([])
    // His own wheel on the list is.
    const box = (await list.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.wheel(0, -300)
    await p.waitForTimeout(500)
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'scroll'))
  } finally {
    await p.context().close()
  }
}, 60_000)

const clip = (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '8', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch { return null }
})()
test.skipIf(!ready || !clip)('a film he plays tells how it ran, a jump left out, and that it stood still where it did', async () => {
  await hub.telemetry.set(true)
  await hub.telemetry.erase()
  const p = await open('desktop', scene.plain)
  try {
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'garden-party.webm', mimeType: 'video/webm', buffer: clip! })
    await p.locator('.composer textarea').first().fill('A film')
    await p.keyboard.press('Enter')
    const video = p.locator('.video-attachment video').last()
    await waitFor(() => video.evaluate((v) => (v as HTMLVideoElement).readyState >= 2))
    const ran = await video.evaluate(async (el) => {
      const v = el as HTMLVideoElement, on = (e: string) => new Promise((r) => v.addEventListener(e, r, { once: true })), wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      v.muted = true
      await v.play()
      const began = v.currentTime
      await wait(1500)
      const before = v.currentTime
      v.currentTime = 5
      await on('seeked')
      await wait(1000)
      // As the player says it when the film does not come fast enough.
      v.dispatchEvent(new Event('waiting'))
      await wait(400)
      v.dispatchEvent(new Event('playing'))
      const after = v.currentTime
      v.pause()
      await on('pause')
      return (before - began + after - 5) * 1000
    })
    await sendNow(p)
    await waitFor(() => events().some((e) => e.k === 'film'))
    const [film, ...more] = events().filter((e) => e.k === 'film')
    expect(more).toEqual([])
    expect(film).toMatchObject({ s: 'chat', took: { waits: 1, others: 0 } })
    const took = film!.took!
    expect(took['first']).toBeGreaterThanOrEqual(0)
    expect(Math.abs(took['film']! - ran)).toBeLessThan(400)
    expect(Math.abs(took['clock']! - took['film']!)).toBeLessThan(600)
    expect(took['waited']).toBeGreaterThanOrEqual(390)
    expect(took['shown']).toBeGreaterThan(15)
    expect(took).not.toHaveProperty('talk')
    expect(raw()).not.toContain('garden-party')
  } finally {
    await p.context().close()
  }
}, 60_000)
