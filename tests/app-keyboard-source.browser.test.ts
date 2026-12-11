// Inside the app the app is the one source of the keyboard's height: the page guesses nothing from
// window sizes there. On his landscape iPad WebKit reported the portrait height for a moment on a
// return from another app; a baseline kept with Math.max held it, and a keyboard 344pt tall that
// was not there was remembered (the box stood 344pt below the screen).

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
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

// The app's bridge, standing in for the Rust side.
const shell = `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(); let next = 1
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
      }
      return null
    },
  }
})()`

async function open(size: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ viewport: size, isMobile: true, hasTouch: true, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.66', platform: 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'tablet', pendingLink: null, features: ['keyboard', 'keyboard-overlay', 'viewport'] } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${general}`)
  await page.locator('.composer textarea').waitFor()
  return page
}

test.skipIf(!ready)('landscape iPad in the app: a moment of the portrait height on return leaves no keyboard height behind', async () => {
  const p = await open({ width: 1376, height: 1032 })
  try {
    await p.evaluate(() => localStorage.removeItem('vocorum.keyboard-height.1376'))
    // Away: the window reports the portrait height for a moment, then the real one.
    await p.setViewportSize({ width: 1376, height: 1376 })
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await p.waitForTimeout(100)
    await p.setViewportSize({ width: 1376, height: 1032 })
    // A field focused with the app saying no keyboard (a hardware keyboard): nothing is remembered.
    await p.locator('.composer textarea').focus()
    await p.evaluate(() => window.visualViewport?.dispatchEvent(new Event('resize')))
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => localStorage.getItem('vocorum.keyboard-height.1376'))).toBe(null)
    // The app says a keyboard of 420: that is what is remembered.
    await p.evaluate(() => { const r = document.documentElement; r.dataset['kb'] = 'open'; r.style.setProperty('--kb-height', '420px'); window.dispatchEvent(new Event('vocorum:viewport')) })
    await expect.poll(() => p.evaluate(() => localStorage.getItem('vocorum.keyboard-height.1376'))).toBe('420')
  } finally { await p.context().close() }
}, 60_000)
