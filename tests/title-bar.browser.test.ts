// The desktop app's title strip on Windows, as Discord's: one surface with the rail and the list under it,
// the place's mark and name in 14px medium, window controls 36px wide and muted.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser
let owner: TestDevice
let channelId = ''

// The app's bridge, standing in for the Rust side: the page is told it is the Windows app, and
// its events come from the hub's own socket.
const bridge = `(() => {
  const callbacks = new Map(); let next = 1
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events'); window.__ws = ws
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'window_control') (window.__windowActions ??= []).push(args.action)
      if (cmd === 'window_title' || cmd === 'set_focus') (window.__calls ??= []).push([cmd, performance.now()])
      if (cmd === 'set_focus') { if (window.__ws?.readyState === 1) window.__ws.send(JSON.stringify({ op: 'focus', d: args.focus })); return null }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      return null
    },
  }
})()`

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  channelId = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, type: 0, name: 'harbour-private' })).id
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

check('the Windows title strip reads as one surface with the columns under it, as Discord\'s', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0' })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(bridge)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`${owner.origin}/#/c/${channelId}`)
  const bar = p.locator('.titlebar')
  await bar.locator('.titlebar-place', { hasText: t.config.guildName }).waitFor()
  const look = await p.evaluate(() => {
    const css = (s: string) => getComputedStyle(document.querySelector(s)!)
    const bar = document.querySelector('.titlebar')!.getBoundingClientRect()
    return {
      height: bar.height,
      strip: css('.titlebar').backgroundColor, rail: css('.sidebar .rail').backgroundColor, list: css('.side-main').backgroundColor,
      title: [css('.titlebar-place').fontSize, css('.titlebar-place').fontWeight],
      mark: (() => { const r = document.querySelector('.titlebar-place > :first-child')!.getBoundingClientRect(); return [r.width, r.height] })(),
      controls: [...document.querySelectorAll('.titlebar-controls button')].map((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height, getComputedStyle(b).color]),
      muted: getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim(),
    }
  })
  expect(look.height).toBe(32)
  // No colour step between the strip, the rail and the channel list.
  expect(look.strip).toBe(look.rail)
  expect(look.strip).toBe(look.list)
  // The place's 16px mark beside its name in 14px medium.
  expect(look.title).toEqual(['14px', '500'])
  expect(look.mark).toEqual([16, 16])
  // Minimise, maximise and close: 36px wide, in the muted text colour until hovered.
  expect(look.controls.map(([w, h]) => [w, h])).toEqual([[36, 32], [36, 32], [36, 32]])
  const muted = await p.evaluate((c) => { const d = document.createElement('i'); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v }, look.muted)
  for (const [, , color] of look.controls) expect(color).toBe(muted)
  await context.close()
}, 60_000)

check('full-screen server settings own the window controls and restore the chat title on Escape', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1600, height: 900 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36' })
  try {
    const k = owner.cookie!.indexOf('=')
    await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    await context.addInitScript(bridge)
    const p = await context.newPage()
    p.setDefaultTimeout(5000)
    await p.goto(`${owner.origin}/#/c/${channelId}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).first().click()
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    await layer.locator('.settings-close').waitFor()
    // The opening scale moves both edges until the modal reaches its resting bounds.
    await layer.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)) })
    expect(await p.locator('.titlebar-place').isVisible()).toBe(false)
    expect(await p.locator('.window-tools').isVisible()).toBe(false)
    for (const pane of ['.settings-side', '.settings-main']) expect((await layer.locator(pane).boundingBox())!.y).toBe(0)
    await p.mouse.click(480, 16)
    await p.mouse.click(480, 16, { button: 'right' })
    await layer.getByRole('button', { name: 'Close', exact: true }).click({ button: 'right' })
    for (const action of ['Minimise', 'Maximise', 'Close']) await layer.getByRole('button', { name: action, exact: true }).click()
    expect(await p.evaluate(() => (window as unknown as { __windowActions: string[] }).__windowActions)).toEqual(['drag', 'menu', 'menu', 'minimize', 'toggle_maximize', 'close'])
    await p.keyboard.press('Escape')
    await layer.waitFor({ state: 'detached' })
    await p.locator('.titlebar-place').waitFor()
    expect(await p.locator('#root').getAttribute('aria-hidden')).toBeNull()
  } finally { await context.close() }
}, 30_000)

check('a dialog shades the bar with all that is on it, and the window can still be moved', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' })
  try {
    const k = owner.cookie!.indexOf('=')
    await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    await context.addInitScript(bridge)
    const p = await context.newPage()
    p.setDefaultTimeout(5000)
    await p.goto(`${owner.origin}/#/c/${channelId}`)
    await p.locator('.titlebar-place').waitFor()
    // How bright the brightest thing on the bar's right end is: its icons, not its ground.
    const bright = async () => {
      const { data } = await sharp(await p.screenshot({ clip: { x: 900, y: 0, width: 300, height: 32 } })).greyscale().raw().toBuffer({ resolveWithObject: true })
      return Math.max(...data)
    }
    const plain = await bright()
    for (const [open, shown] of [
      [() => p.getByRole('button', { name: 'Open settings' }).first().click(), '.settings-scrim'],
      [() => p.keyboard.press('Control+k'), '.overlay'],
    ] as const) {
      await open()
      await p.locator(shown).waitFor()
      await expect.poll(bright, { message: shown }).toBeLessThan(plain * 0.6)
      await p.mouse.click(480, 16)
      expect(await p.evaluate(() => (window as unknown as { __windowActions: string[] }).__windowActions.at(-1))).toBe('drag')
      await p.keyboard.press('Escape')
      await p.locator(shown).waitFor({ state: 'detached' })
      await expect.poll(bright).toBe(plain)
    }
  } finally { await context.close() }
}, 30_000)

check('the app is told the window title and the chat in front once the page stands still, not in the middle of a move', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(bridge)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`${owner.origin}/#/c/${channelId}`)
  await p.locator('.titlebar').waitFor()
  await p.waitForTimeout(1500)
  // A 400 ms move runs; the title changes as it starts.
  const [started, ended] = await p.evaluate(async () => {
    const w = window as unknown as { __calls: Array<[string, number]> }
    w.__calls = []
    const a = document.body.animate([{ opacity: 1 }, { opacity: 0.99 }], 400)
    const t0 = performance.now()
    document.title = `Moving ${t0}`
    await a.finished
    return [t0, performance.now()]
  })
  await p.waitForTimeout(300)
  const calls = await p.evaluate(() => (window as unknown as { __calls: Array<[string, number]> }).__calls)
  const title = calls.find(([c]) => c === 'window_title')
  expect(title, 'the title is sent').toBeTruthy()
  expect(title![1]).toBeGreaterThanOrEqual(ended - 20)
  expect(started).toBeLessThan(ended)
  await context.close()
}, 60_000)

check('the web view\'s own menu comes only where he types, on what he marked and on a link outside', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' })
  try {
    const k = owner.cookie!.indexOf('=')
    await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    await context.addInitScript(bridge)
    const p = await context.newPage()
    p.setDefaultTimeout(5000)
    await p.goto(`${owner.origin}/#/c/${channelId}`)
    await p.locator('.titlebar-place').waitFor()
    await p.locator('.composer textarea, .composer [contenteditable="true"]').first().waitFor()
    // Nobody but the page decides last: the window's listener has run once this one, added after it, is asked.
    const shows = (at: string) => p.evaluate((at) => new Promise<boolean>((done) => {
      const el = at === 'marked' ? document.querySelector('#said')! : document.querySelector(at)!
      const marked = getSelection()!
      marked.removeAllRanges()
      if (at === 'marked') marked.selectAllChildren(el)
      window.addEventListener('contextmenu', (e) => { done(!e.defaultPrevented); e.preventDefault() }, { once: true })
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    }), at)
    await p.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="extra"><a id="out" href="https://example.com">x</a><a id="in" href="#/c/1">y</a><input id="word"><input id="tick" type="checkbox"><p id="said" style="user-select:text">words</p></div>'))
    for (const at of ['.titlebar', '.messages', '.composer', '#in', '#tick', '#said', 'body']) expect(await shows(at), at).toBe(false)
    for (const at of ['.composer textarea, .composer [contenteditable="true"]', '#word', '#out', 'marked']) expect(await shows(at), at).toBe(true)
  } finally { await context.close() }
}, 30_000)
