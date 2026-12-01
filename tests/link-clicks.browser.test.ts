// Links in a message, in the desktop app: a left click (or Ctrl/Cmd-click) on a web link asks the
// window for a new one, which the app turns into the default browser (on_new_window in
// apps/desktop/src-tauri/src/lib.rs); a link to a channel here opens it in place. The page is told
// it is the Windows app, and records what it asks the app to run.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shell = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
// The web link's site is served here: a window that address opens must not need the internet. A
// route on the context does not reach a window opened by Ctrl-click, which went out to the real site.
const site = http.createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('notes'))
let WEB = ''
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser
let owner: TestDevice
let channelId = ''
let elsewhere = ''

// The app's bridge, standing in for the Rust side (as in title-bar.browser.test.ts), noting every command.
const bridge = `(() => {
  const callbacks = new Map(); let next = 1
  window.__invoked = []
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      window.__invoked.push(cmd)
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      return null
    },
  }
})()`

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  WEB = `http://127.0.0.1:${(site.address() as { port: number }).port}/release-notes`
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  channelId = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, type: 0, name: 'reading' })).id
  elsewhere = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, type: 0, name: 'elsewhere' })).id
  await t.hub.twin.simulateUserMessage({ channelId, userId: t.config.ownerUserId, content: `Notes at ${WEB} and more in <#${elsewhere}>` })
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
  site.close()
})

// The plugin's own click script called a command this window may not use, and swallowed the click.
test('the app leaves link clicks to the page and its new-window handler', () => {
  const lib = fs.readFileSync(path.join(shell, 'src/lib.rs'), 'utf8')
  expect(lib).toContain('tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build()')
  expect(lib).not.toContain('tauri_plugin_opener::init()')
  expect(lib).toMatch(/\.on_new_window\(move \|url, _\| \{\s*open_elsewhere\(/)
  const capability = JSON.parse(fs.readFileSync(path.join(shell, 'capabilities/main.json'), 'utf8')) as { permissions: string[] }
  expect(capability.permissions.filter((p) => p.startsWith('opener:'))).toEqual([])
})

check('a click on a web link asks for a new window with its address; a channel link opens in place', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0' })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(bridge)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`${owner.origin}/#/c/${channelId}`)
  const link = p.locator('.message a', { hasText: WEB })
  await link.waitFor()

  // A plain left click, then Ctrl-click (Cmd on a Mac): each a new window for the address, the app's way out.
  for (const modifiers of [[], ['ControlOrMeta']] as const) {
    const opened = context.waitForEvent('page')
    await link.click({ modifiers: [...modifiers] })
    const page = await opened
    await page.waitForURL(WEB)
    await page.close()
    expect(p.url()).toBe(`${owner.origin}/#/c/${channelId}`)
  }
  // Nothing asked the app to open it by a command the window may not use.
  expect(await p.evaluate(() => (window as unknown as { __invoked: string[] }).__invoked.filter((c) => c.includes('opener')))).toEqual([])

  // A link to a channel here: in place, no window.
  let windows = 0
  context.on('page', () => windows++)
  await p.locator('.message a.channel-chip', { hasText: 'elsewhere' }).click()
  await p.waitForURL(`**/#/c/${elsewhere}`)
  await p.locator('.chat-title', { hasText: 'elsewhere' }).waitFor()
  expect(windows).toBe(0)
  await context.close()
}, 60_000)
