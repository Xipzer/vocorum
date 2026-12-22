// Taps felt in the hand go to the app's own haptics where it has them ("haptics" in its info),
// since iOS's WebKit ignores navigator.vibrate: a long press, the send choices, the voice note's
// lock, a swipe past its point. Elsewhere navigator.vibrate. The shared controls (a switch, a choice,
// a slider's mark, a reaction, an emoji, a copy) give their own, and one switch turns them all off.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  for (let i = 0; i < 3; i++) await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `Note ${i}` } })
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

// The app's bridge, standing in for the Rust side: events from the hub's own socket, and every
// haptic command written down.
const shell = `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(); let next = 1
  window.__taps = []; window.__buzz = []
  navigator.vibrate = (p) => { window.__buzz.push(p); return true }
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'haptic' || cmd === 'haptic_prepare') { window.__taps.push(cmd + ':' + args.kind); return null }
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      return null
    },
  }
})()`

async function open(features: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.60', platform: 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'phone', pendingLink: null, features } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${general}`)
  await page.locator('.message', { hasText: 'Note 2' }).waitFor()
  // This hub has no agent. The line about it under the last message is shorter once the hub has answered, and the
  // rows above move by its difference: a finger already down would then hold another place, and a press ends unfelt.
  await page.locator('.nobody-answers', { hasNotText: 'Checking the hub computer.' }).waitFor()
  return page
}
const hold = async (page: Page, selector: string) => {
  // The hub's word that no agent is connected can come just now and push the row away from under the finger.
  await page.waitForFunction((sel) => {
    const w = window as unknown as { __row?: string; __same?: number }
    const at = JSON.stringify([...document.querySelectorAll(sel)].at(-1)?.getBoundingClientRect())
    w.__same = at === w.__row ? (w.__same ?? 0) + 1 : 0
    w.__row = at
    return w.__same > 5
  }, selector, { polling: 100 })
  const r = (await page.locator(selector).last().boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + 40, y: r.y + r.height / 2 }] })
  await page.waitForTimeout(700)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test.skipIf(!ready)('in the app with haptics: a long press on a message taps through the app, not navigator.vibrate', async () => {
  const page = await open(['haptics'])
  try {
    await hold(page, '.message')
    await page.locator('.sheet-layer').waitFor()
    expect(await page.evaluate(() => (window as unknown as { __taps: string[] }).__taps)).toEqual(['haptic_prepare:medium', 'haptic:medium'])
    expect(await page.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz)).toEqual([])
  } finally { await page.context().close() }
}, 60_000)

const feedback = (page: Page) => page.evaluate(() => (window as unknown as { __taps: string[] }).__taps.filter((cmd) => cmd.startsWith('haptic:')))

test.skipIf(!ready)('an upload, a local send, then one delivery tap even when the socket beats the response', async () => {
  const page = await open(['haptics'])
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  try {
    const input = page.locator('.composer textarea')
    await input.fill('A sample attachment')
    await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'example.txt', mimeType: 'text/plain', buffer: Buffer.from('Sample') })
    await expect.poll(() => feedback(page)).toEqual(['haptic:soft'])
    await page.route('**/client/channels/*/messages', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const response = await route.fetch()
      await held
      await route.fulfill({ response })
    })
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    await page.getByRole('button', { name: 'Send', exact: true }).tap()
    const expected = ['haptic:soft', 'haptic:light', 'haptic:success']
    await expect.poll(() => feedback(page)).toEqual(expected)
    release()
    await posted
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await feedback(page)).toEqual(expected)
  } finally { release(); await page.context().close() }
}, 30_000)

test.skipIf(!ready)('a refused send never feels delivered', async () => {
  const page = await open(['haptics'])
  try {
    await page.route('**/client/channels/*/messages', (route) => route.request().method() === 'POST' ? route.fulfill({ status: 400, json: { message: 'Message refused' } }) : route.fallback())
    await page.locator('.composer textarea').fill('Keep this text for retry')
    await page.getByRole('button', { name: 'Send', exact: true }).tap()
    await expect.poll(() => feedback(page)).toEqual(['haptic:light', 'haptic:error'])
  } finally { await page.context().close() }
}, 30_000)

test.skipIf(!ready)('without the app haptics: the same long press uses navigator.vibrate', async () => {
  const page = await open([])
  try {
    await hold(page, '.message')
    await page.locator('.sheet-layer').waitFor()
    expect(await page.evaluate(() => (window as unknown as { __taps: string[] }).__taps)).toEqual([])
    expect(await page.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz.length)).toBe(1)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('in the app: a reaction, a copy, an emoji, a switch, a choice and a slider are each felt once; turned off in Accessibility, nothing is', async () => {
  const page = await open(['haptics'])
  try {
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } }) })
    const taps = async (run: () => Promise<unknown>) => {
      await page.waitForTimeout(300)
      const from = (await feedback(page)).length
      await run()
      await page.waitForTimeout(300)
      return (await feedback(page)).slice(from)
    }
    const row = page.locator('.message', { has: page.locator('.reaction') })
    const menu = async () => { await hold(page, '.message'); await page.locator('.sheet-layer').waitFor(); await page.waitForTimeout(400) }
    await menu()
    expect(await taps(async () => { await page.locator('.sheet-quick').first().tap(); await row.locator('.reaction').first().waitFor() }), 'a reaction from the sheet').toEqual(['haptic:light'])
    expect(await taps(() => row.locator('.reaction').first().tap()), 'the reaction pressed again').toEqual(['haptic:light'])
    await menu()
    expect(await taps(() => page.getByRole('menuitem', { name: 'Copy Text' }).tap()), 'a copy').toEqual(['haptic:light'])
    await page.locator('.composer .emoji-button').tap()
    await page.locator('.emoji-drawer').waitFor()
    expect(await taps(() => page.locator('.emoji-drawer .emoji-cell, .emoji-drawer [role=gridcell], .emoji-drawer .emoji-grid button').first().tap()), 'an emoji for the box').toEqual(['haptic:selection'])
    await page.locator('.composer textarea').fill('')
    const accessibility = async () => {
      if (await page.locator('.chat-header .menu').locator('visible=true').count()) await page.locator('.chat-header .menu').first().tap()
      await page.locator('.sidebar').getByRole('button', { name: 'Settings', exact: true }).tap()
      // On a phone his profile comes first, with Settings at its foot.
      await page.locator('.profile-dock').getByRole('button', { name: 'Settings', exact: true }).tap()
      await page.getByRole('button', { name: 'Accessibility', exact: true }).first().tap()
      await page.getByRole('switch', { name: 'Haptics' }).waitFor()
    }
    await page.keyboard.press('Escape')
    await accessibility()
    const other = page.locator('.settings-radio:not(.on)').first()
    expect(await taps(() => other.tap()), 'a choice').toEqual(['haptic:selection'])
    const slider = page.locator('.settings-slider input').first()
    expect(await taps(() => slider.evaluate((el: HTMLInputElement) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; for (const v of [el.max, el.max]) { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) } })), 'a mark reached, then the same mark').toEqual(['haptic:selection'])
    expect(await taps(() => page.getByRole('switch', { name: 'Reduce motion' }).tap()), 'a switch').toEqual(['haptic:light'])
    expect(await taps(async () => { await page.getByRole('switch', { name: 'Haptics' }).tap(); await page.getByRole('switch', { name: 'Reduce motion' }).tap() }), 'turned off').toEqual([])
    expect(await taps(() => page.getByRole('switch', { name: 'Haptics' }).tap()), 'turned on again').toEqual(['haptic:light'])
  } finally { await page.context().close() }
}, 60_000)
