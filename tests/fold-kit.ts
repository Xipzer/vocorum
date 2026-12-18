// Shared by the fold-defaults browser tests: a hub with the demo bot's workstation, paired
// windows at 1440x900 and 390x844, and stills for a before and after pair.
// FOLD_SHOTS=before|after takes the stills into $HUB_SCREENSHOTS and skips the assertions;
// "before" runs against a build without the proposal, given as FOLD_WEB.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { Hub } from '../src/hub.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

export const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
export const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
export const stage = process.env['FOLD_SHOTS'] === 'before' ? 'before' : process.env['FOLD_SHOTS'] === 'after' ? 'after' : null

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  return dirs.map((dir) => path.join(cache, dir, 'chrome-linux64/chrome')).find((bin) => fs.existsSync(bin))
}
const executablePath = findChromium()
// FOLD_ENGINE=webkit runs the same windows in WebKit, the engine of the iPhone, iPad and Mac apps.
const webkitRun = path.join(os.homedir(), '.cache/ms-playwright/webkit-2248/pw_run.sh')
export const engine: 'chromium' | 'webkit' = process.env['FOLD_ENGINE'] === 'webkit' && fs.existsSync(webkitRun) ? 'webkit' : 'chromium'
export const ready = Boolean(fs.existsSync(path.join(webDir, 'index.html')) && executablePath)
/** The assertions run; the stills are taken instead under FOLD_SHOTS. */
export const behaviour = ready && !stage
export const stills = ready && Boolean(stage)

export type Size = 'desktop' | 'phone' | { width: number; height: number }

const WINDOWS_APP = `(() => {
  const callbacks = new Map(); let next = 1
  // The app's second scheme (workspace.rs), standing in: a frame the page asks for there loads from the
  // hub's Workspace origin, which the page has told the app.
  let workspace = null
  const setAttribute = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (name, value) {
    const scheme = name === 'src' && workspace !== null && this instanceof HTMLIFrameElement ? ['hubws://localhost/', 'https://hubws.invalid/'].find((s) => String(value).startsWith(s)) : undefined
    return setAttribute.call(this, name, scheme ? workspace + String(value).slice(scheme.length - 1) : value)
  }
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      if (cmd === 'workspace_origin') workspace = args.origin
      return null
    },
  }
})()`

// The iPhone and iPad app, standing in: the page is told it is the app and what the app can do. With
// 'keyboard-overlay' the page runs as it does on his devices (html[data-kb-overlay]: the keyboard lies
// over the page and the message box is moved by a transform), which a plain browser window never does.
// With 'workspace' it frames Workspace pages through the app's second scheme, as the app does.
export const IOS_APP_FEATURES = ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'workspace']
/** How a phone's or a touch tablet's window is opened: as a browser, or as the iPhone and iPad app. */
export type AppMode = { ios?: boolean }
/** A test of a phone or iPad surface runs once in each: the mode's name for its title, and what to give `page`. */
export const MODES: ReadonlyArray<readonly [string, AppMode]> = [['a browser', {}], ['the app', { ios: true }]]
/** Every page of `context` is told it is the iPhone or iPad app: the app's bridge standing in, and what the app says of itself. */
/** What the iPhone and iPad app's web view calls itself: an iPhone, and an iPad as a Mac (told apart by touch). */
export const IOS_USER_AGENT = {
  phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  tablet: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
} as const
export async function iosApp(context: BrowserContext, origin: string, device: 'phone' | 'tablet', features: string[] = IOS_APP_FEATURES) {
  await context.addInitScript(WINDOWS_APP)
  // An iPhone and an iPad report five touch points (Chromium's touch stand-in, one): how an iPad, which calls itself a
  // Mac, is told apart from one.
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 }))
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.70', platform: 'ios', paired: true, signedOut: false, origin, device, pendingLink: null, features } }))
}
/** What the app says before its keyboard moves: the keyboard's height on the screen (0: down). The page, opened as the app, moves its own layers. */
export const appKeyboard = (p: Page, height: number) =>
  p.evaluate(`(() => { const r = document.documentElement; r.dataset.kbAt = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', '${height}px'); r.style.setProperty('--kb-cover', '${height}px'); r.dataset.kb = ${height} ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) })()`)
/** The screen's status bar and home bar: the page's safe-area insets (env(safe-area-inset-*)), in px. A test window has none
 *  until it is given them, so what would lie under a bar is not seen. Chromium only. */
export async function safeArea(p: Page, insets: { top?: number; bottom?: number; left?: number; right?: number }) {
  const cdp = await p.context().newCDPSession(p)
  await (cdp.send as (method: string, params: object) => Promise<unknown>)('Emulation.setSafeAreaInsetsOverride', { insets })
}
/** Resolves once a page opened as the app runs with the keyboard lying over it (html[data-kb-overlay]), as on his devices. */
export const overlayOn = (p: Page) => p.waitForFunction("'kbOverlay' in document.documentElement.dataset")

/** `args`: extra switches for the browser (a display with no frame-rate cap, say). */
export async function startFold({ args = [], classicScrollbars = false }: { args?: string[]; classicScrollbars?: boolean } = {}) {
  const t = await startTestHub()
  await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const demo = await startDemoBot(hub)
  // Headless Chromium normally hides even the hit targets of native scrollbars.
  const browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({
    executablePath, args,
    ...(classicScrollbars && { ignoreDefaultArgs: ['--hide-scrollbars'] }),
  })) as Browser
  const origin = `http://localhost:${hub.port}`
  const owner = hub.options.config.ownerUserId
  const cookies = new Map<string, string>()
  // A window opened as the app is measured only once it runs as the app does: with the keyboard lying over the page.
  const overlay = new WeakSet<Page>()
  // A signed-in window on its own paired device, with motion reduced as stills are taken.
  // `windows`: the page is told it is the Windows app (its title bar drawn), with the app's
  // bridge standing in for the Rust side and its events from the hub's own socket.
  // `ios`: the page is told it is the iPhone or iPad app (IOS_APP_FEATURES, or the features given).
  const page = async (size: Size = 'desktop', storage: Record<string, string> = {}, { touch = size === 'phone', windows = false, ios = false, locale }: { touch?: boolean; windows?: boolean; ios?: boolean | string[]; /** The device's language ('en-US'): what Auto time follows. */ locale?: string } = {}): Promise<Page> => {
    const phone = size === 'phone'
    const key = phone ? 'phone' : 'desktop'
    if (!cookies.has(key)) cookies.set(key, (await pairedDevice(hub, key)).cookie!)
    const cookie = cookies.get(key)!
    const device = phone || (typeof size === 'object' && size.width < 768) ? 'phone' : 'tablet'
    const context = await browser.newContext({
      viewport: size === 'desktop' ? { width: 1440, height: 900 } : phone ? { width: 390, height: 844 } : size,
      ...(touch && { isMobile: true, hasTouch: true }),
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
      ...(locale && { locale }),
      ...(windows && { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' }),
      // The app's web view says what the device is, as his do: what the page decides by the device (no title bar
      // on a handheld, no desktop updates) is then decided as on them, not as on the test machine's Linux.
      ...(ios && { userAgent: IOS_USER_AGENT[device] }),
    })
    if (windows) await context.addInitScript(WINDOWS_APP)
    const features = ios === true ? IOS_APP_FEATURES : ios || []
    // WebKit keeps a Secure cookie off plain http, localhost too: there the session rides on each request instead.
    if (engine === 'webkit')
      await context.route((url) => url.protocol === 'http:', async (route) => {
        // A page or window closed while its request was on its way has nothing left to answer: that
        // request is dropped quietly, not raised as an error of whichever test runs next.
        const response = await route.fetch({ headers: { ...route.request().headers(), cookie } }).catch(() => null)
        await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
      })
    // After the one above: the route added last answers first, so the app's own info is not fetched from the hub.
    if (ios) await iosApp(context, origin, device, features)
    const i = cookie.indexOf('=')
    await context.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    // Times read in 24-hour, whatever the test machine's language, as the tests' expectations are written; a test of
    // the time format gives its own (timeFormat 'auto', '12' or '24').
    await context.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, v) }, { timeFormat: '24', ...storage })
    const p = await context.newPage()
    p.setDefaultTimeout(10_000)
    if (features.includes('keyboard-overlay')) overlay.add(p)
    return p
  }
  const go = async (p: Page, hash: string) => {
    await visit(p, `${origin}/${hash}`)
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    if (overlay.has(p)) await overlayOn(p)
  }
  return {
    hub,
    demo,
    browser,
    origin,
    owner,
    page,
    go,
    async stop() {
      await browser.close()
      await demo.stop()
      await hub.stop()
      fs.rmSync(t.paths.root, { recursive: true, force: true })
    },
  }
}
export type Fold = Awaited<ReturnType<typeof startFold>>

/** A still for the pair, `${stage}-${name}.png`, with where `anchor` was drawn (a guide line in the pair). The screenshot shows no cursor. */
export async function still(p: Page, name: string, anchor?: Locator, { pointer }: { pointer?: { x: number; y: number } } = {}) {
  if (!stage) return
  fs.mkdirSync(shots, { recursive: true })
  // The pointer goes out of the way, unless where it rests is part of the moment (the pair draws it there).
  if (!pointer) await p.mouse.move(0, 0).catch(() => {})
  await p.waitForTimeout(400)
  await p.screenshot({ path: path.join(shots, `${stage}-${name}.png`) })
  const box = anchor && (await anchor.first().boundingBox().catch(() => null))
  fs.writeFileSync(path.join(shots, `${stage}-${name}.json`), JSON.stringify({ anchor: box ?? null, pointer: pointer ?? null }))
}

/** Where every element matching `selector` is drawn, as text, to compare before and after a change. */
export const places = (p: Page, selector: string) =>
  // The kit is type-checked without the DOM library (the browser tests are not): the page's document is untyped here.
  p.evaluate((sel) => [...(globalThis as unknown as { document: { querySelectorAll(s: string): Iterable<{ textContent: string | null; getBoundingClientRect(): { left: number; top: number; width: number; height: number } }> } }).document.querySelectorAll(sel)].map((el) => {
    const r = el.getBoundingClientRect()
    return `${(el.textContent ?? '').slice(0, 40)} @ ${Math.round(r.left)} ${Math.round(r.top)} ${Math.round(r.width)} ${Math.round(r.height)}`
  }), selector)
