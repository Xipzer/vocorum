// Shared by the fold-defaults browser tests: a hub with the demo bot's workstation, paired
// windows at 1440x900 and 390x844, and stills for a before and after pair.
// FOLD_SHOTS=before|after takes the stills into $HUB_SCREENSHOTS and skips the assertions;
// "before" runs against a build without the proposal, given as FOLD_WEB.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, firefox, type Browser, type BrowserContext, type Locator, type Page, type Request, type Route, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import WebSocket from 'ws'
import { Hub } from '../src/hub.ts'
import type { HubExtensionFactory } from '../src/extensions.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, TAPS_APART, visit, vocorumLook } from './helpers.ts'

export const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
export const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
export const stage = process.env['FOLD_SHOTS'] === 'before' ? 'before' : process.env['FOLD_SHOTS'] === 'after' ? 'after' : null

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  return dirs.map((dir) => path.join(cache, dir, 'chrome-linux64/chrome')).find((bin) => fs.existsSync(bin))
}
export const executablePath = findChromium()
// FOLD_ENGINE=webkit runs the same windows in WebKit, the engine of the iPhone, iPad and Mac apps.
export const webkitRun = path.join(os.homedir(), '.cache/ms-playwright/webkit-2248/pw_run.sh')
// FOLD_ENGINE=firefox with VOCORUM_FIREFOX=<its program>: the browser most Linux computers come with. It plays no phone.
export const firefoxRun = process.env['VOCORUM_FIREFOX']
export const engine: 'chromium' | 'webkit' | 'firefox' = process.env['FOLD_ENGINE'] === 'webkit' && fs.existsSync(webkitRun) ? 'webkit' : process.env['FOLD_ENGINE'] === 'firefox' && firefoxRun ? 'firefox' : 'chromium'
// Without GStreamer's plugins WebKit's page crashes at the first sound, film or microphone.
const gst = path.join(os.homedir(), '.local/share/vocorum-toolchain/sysroot/usr/lib/x86_64-linux-gnu')
const gstHere = !process.env['GST_PLUGIN_PATH'] && fs.existsSync(path.join(gst, 'gstreamer-1.0'))
export const webkitEnv = { ...process.env, ...(gstHere && { LD_LIBRARY_PATH: gst, GST_PLUGIN_PATH: path.join(gst, 'gstreamer-1.0'), GST_REGISTRY: path.join(os.tmpdir(), 'webkit-gst-registry.bin') }) } as Record<string, string>
/** The engine of this run can open a call and play a film. A test of one is skipped where WebKit has no GStreamer plugins. */
export const calls = engine !== 'webkit' || Boolean(webkitEnv['GST_PLUGIN_PATH'])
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
  // Apple's web view makes no window on a phone or tablet: window.open gives nothing, and neither does a link to the
  // app's own address. A link to elsewhere is handed to the browser.
  await context.addInitScript(`window.open = () => null
    addEventListener('click', (e) => {
      const link = e.target instanceof Element && e.target.closest('a[target="_blank"]')
      if (link && link.origin === location.origin) e.preventDefault()
    })`)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.70', platform: 'ios', paired: true, signedOut: false, origin, device, pendingLink: null, features } }))
}
/** This machine's WebKit has no sound: asked for a microphone or for an output, its page ends. What is drawn is tested
 *  there, over an output that does nothing; what is heard, in Chromium. For any test that joins a call. */
export async function soundless(context: BrowserContext) {
  if (engine === 'webkit') await context.addInitScript(`(() => {
    const nothing = new Proxy(function () {}, { get: (_, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === 'state' ? 'suspended' : k === 'stream' ? null : nothing), apply: () => nothing, set: () => true })
    window.AudioContext = function () { return nothing }
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.reject(new Error('no microphone')), enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } })
  })()`)
}
/** This WebKit makes a finger with createTouch, and takes no `new Touch`: here it has both, and a test writes its fingers one way. */
const TOUCHES = `(() => {
  try { new Touch({ identifier: 1, target: document, clientX: 0, clientY: 0 }); return } catch {}
  const list = (t) => Array.isArray(t) ? document.createTouchList(...t) : t, Own = window.TouchEvent
  window.Touch = function ({ identifier, target, clientX = 0, clientY = 0 }) { return document.createTouch(window, target, identifier, clientX + scrollX, clientY + scrollY, clientX, clientY) }
  window.TouchEvent = new Proxy(Own, { construct: (_, [type, { touches = [], targetTouches = touches, changedTouches = [], ...init } = {}]) => new Own(type, { ...init, touches: list(touches), targetTouches: list(targetTouches), changedTouches: list(changedTouches) }) })
})()`
/** Its phone takes no wheel from the test's mouse either: there it is the event at the pointer, and the move it makes. */
const wheelOn = (p: Page) => { p.mouse.wheel = (x, y) => p.evaluate(`(() => {
  const x = ${x}, y = ${y}, at = [...document.querySelectorAll(':hover')].at(-1) ?? document.elementFromPoint(innerWidth / 2, innerHeight / 2)
  if (!at.dispatchEvent(new WheelEvent('wheel', { deltaX: x, deltaY: y, bubbles: true, cancelable: true, composed: true }))) return
  for (let el = at; el; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el), left = el.scrollLeft, top = el.scrollTop, moves = /auto|scroll/
    el.scrollBy({ left: moves.test(overflowX) ? x : 0, top: moves.test(overflowY) ? y : 0, behavior: 'instant' })
    if (el.scrollLeft !== left || el.scrollTop !== top) return
  }
})()`) }
/** What the app says before its keyboard moves: the keyboard's height on the screen (0: down). The page, opened as the app, moves its own layers. */
export const keyboardSaid = (height: number) => `(() => { const r = document.documentElement; r.dataset.kbAt = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', '${height}px'); r.style.setProperty('--kb-cover', '${height}px'); r.dataset.kb = ${height} ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) })()`
/** His own profile longer than any screen: a Bio of ninety lines. For what is about a card that scrolls. */
export const longProfile = (hub: Hub) => hub.store.setProfile(hub.options.config.ownerUserId, { bio: Array.from({ length: 90 }, (_, i) => i % 10).join('\n') })
/** The page's date stands still, and nothing else: what moves goes by the browser's own time. Playwright's clock takes `performance.now`
 *  and the time of a frame too, and counts them from the held date: a glide the app begins by them stands still, or is over in its first frame. */
export const holdDate = (p: Page, at: number) => p.addInitScript((at) => {
  const Real = Date
  globalThis.Date = new Proxy(Real, {
    construct: (_, args, as) => Reflect.construct(Real, args.length ? args : [at], as) as object,
    apply: () => new Real(at).toString(),
    get: (_, key) => key === 'now' ? () => at : Reflect.get(Real, key) as unknown,
  })
}, at)
export const appKeyboard = (p: Page, height: number) => p.evaluate(keyboardSaid(height))
/** The screen's status bar and home bar: the page's safe-area insets (env(safe-area-inset-*)), in px. A test window has none
 *  until it is given them, so what would lie under a bar is not seen. Chromium only. */
export async function safeArea(p: Page, insets: { top?: number; bottom?: number; left?: number; right?: number }) {
  const cdp = await p.context().newCDPSession(p)
  await (cdp.send as (method: string, params: object) => Promise<unknown>)('Emulation.setSafeAreaInsetsOverride', { insets })
}
/** The same bars in either engine, asked for before the page opens. WebKit, an iPad's own, has no such override:
 *  there the stylesheets arrive with the bars' sizes written where they ask for them. */
export async function screenBars(p: Page, { top, bottom }: { top: number; bottom: number }) {
  if (engine === 'chromium') return safeArea(p, { top, bottom })
  await p.context().route('**/*.css', async (route) => {
    const res = await route.fetch()
    const css = (await res.text()).replace(/env\(safe-area-inset-(top|bottom)(?:,[^()]*)?\)/g, (_, side) => `${side === 'top' ? top : bottom}px`)
    await route.fulfill({ response: res, body: css })
  })
}
type Bars = { top?: number; bottom?: number; left?: number; right?: number }
/** Bars that change while a page is open, as its window is turned or made smaller, in either engine: what asks for them arrives asking by names of
 *  ours, with these sizes until `turnBars` sets others. (Chromium's own override leaves a rule it has read before with the bars of then.)
 *  Before the page opens. */
export const namedBars = (p: Page, bars: Bars = {}) => p.context().route(/\.(css|js)(\?|$)/, async (route) => {
  const res = await route.fetch(), text = await res.text()
  await route.fulfill({ response: res, body: text.replace(/env\(safe-area-inset-(top|bottom|left|right)(?:, *[^()]*)?\)/g, (_, side: keyof Bars) => `var(--bar-${side}, ${bars[side] ?? 0}px)`) })
})
export const turnBars = (p: Page, bars: Bars) => p.evaluate(`(() => { ${(['top', 'bottom', 'left', 'right'] as const).map((side) => `document.documentElement.style.setProperty('--bar-${side}', '${bars[side] ?? 0}px')`).join('; ')} })()`)
/** Resolves once a page opened as the app runs with the keyboard lying over it (html[data-kb-overlay]), as on his devices. */
export const overlayOn = (p: Page) => p.waitForFunction("'kbOverlay' in document.documentElement.dataset")

/** `args`: extra switches for the browser (a display with no frame-rate cap, say). */
// WebKit: a test's own routes carry the session too. The kit's context route adds it to the app's
// requests, but a page's route answers first, and its continue() or fetch() would go out without it
// (the sign-in page, a write refused). Here continue() hands the request on to the kit's route
// (fallback, with the same overrides), and fetch() carries the session itself. Added after the kit's
// own routes, so those are as they were.
// A socket to the hub, for a WebKit window: the hub's end opened with the session (see carrySession),
// shaped as Playwright's WebSocketRoute.connectToServer() is, so a test's own socket route works as on
// Chromium. Frames go straight through unless a side has its own onMessage; watchSockets hears them.
type Frame = string | Buffer
// This Playwright does not say under which name the page opens its line: it is the one of its question for the state, asked
// beside it. Only the first line of a page has it, not one that comes back later.
const lines = new WeakMap<BrowserContext, { opened?: boolean; name?: string }>()
function named(context: BrowserContext, request: Request) {
  const name = request.headers()['x-vocorum-line']
  if (request.isNavigationRequest()) lines.set(context, {})
  else if (name && !lines.get(context)?.opened) lines.set(context, { name })
}
function hubSocket(client: WebSocketRoute, cookie: string, origin: string, context: BrowserContext, login = LOGIN) {
  const name = lines.get(context)?.name
  lines.set(context, { opened: true })
  const server = new WebSocket(client.url(), name && name !== 'app' ? [name] : [], { headers: { cookie, origin, 'tailscale-user-login': login } })
  const watchers = () => contextWatchers.get(context) ?? []
  let fromClient: ((frame: Frame) => void) | null = null, fromServer: ((frame: Frame) => void) | null = null
  let clientClosed: ((code?: number, reason?: string) => void) | null = null, serverClosed: ((code?: number, reason?: string) => void) | null = null
  const early: Frame[] = []
  const toServer = (frame: Frame) => { if (server.readyState === WebSocket.OPEN) server.send(frame); else if (server.readyState === WebSocket.CONNECTING) early.push(frame) }
  server.on('open', () => { for (const frame of early.splice(0)) server.send(frame) })
  server.on('message', (data, binary) => {
    const frame = binary ? (data as Buffer) : String(data)
    for (const w of watchers()) w.received?.(String(frame), client.url())
    if (fromServer) fromServer(frame)
    else client.send(frame)
  })
  client.onMessage((frame) => {
    for (const w of watchers()) w.sent?.(String(frame), client.url())
    if (fromClient) fromClient(frame)
    else toServer(frame)
  })
  client.onClose((code, reason) => { if (clientClosed) clientClosed(code, reason); else server.close() })
  server.on('error', () => server.terminate())
  server.on('close', (code, reason) => { if (serverClosed) serverClosed(code, String(reason)); else void client.close().catch(() => {}) })
  for (const w of watchers()) w.opened?.(client.url())
  return {
    client: { onMessage: (handler: (frame: Frame) => void) => { fromClient = handler }, onClose: (handler: (code?: number, reason?: string) => void) => { clientClosed = handler } },
    server: {
      url: () => client.url(),
      send: toServer,
      onMessage: (handler: (frame: Frame) => void) => { fromServer = handler },
      onClose: (handler: (code?: number, reason?: string) => void) => { serverClosed = handler },
      close: async () => { server.close() },
    },
  }
}

// What a test hears on a window's sockets to the hub: opened, frames sent and received. On Chromium
// Playwright's page events; on WebKit, where the kit routes those sockets (and Playwright then reports
// none), the kit's own end. One way for every test that watches the app's sockets.
type SocketWatch = { opened?: (url: string) => void; sent?: (payload: string, url: string) => void; received?: (payload: string, url: string) => void }
const contextWatchers = new WeakMap<BrowserContext, SocketWatch[]>()
export function watchSockets(page: Page, watch: SocketWatch) {
  if (engine !== 'webkit') {
    page.on('websocket', (ws) => {
      watch.opened?.(ws.url())
      ws.on('framesent', ({ payload }) => watch.sent?.(String(payload), ws.url()))
      ws.on('framereceived', ({ payload }) => watch.received?.(String(payload), ws.url()))
    })
    return
  }
  const all = contextWatchers.get(page.context()) ?? []
  all.push(watch)
  contextWatchers.set(page.context(), all)
}

const carried = new WeakSet<Page | BrowserContext>()
function carrySession(target: Page | BrowserContext, cookie: string, origin: string, login = LOGIN) {
  if (carried.has(target)) return
  carried.add(target)
  type Handler = Parameters<Page['route']>[1]
  const wrapped = new WeakMap<Handler, Handler>()
  const session = (route: Route) => new Proxy(route, {
    get(r, key) {
      if (key === 'continue') return (options?: Parameters<Route['fallback']>[0]) => r.fallback(options)
      if (key === 'fetch') return (options: Parameters<Route['fetch']>[0] = {}) => r.fetch({ ...options, headers: { ...(options.headers ?? r.request().headers()), cookie } })
      const value = Reflect.get(r, key, r)
      return typeof value === 'function' ? value.bind(r) : value
    },
  })
  const route = target.route.bind(target) as unknown as Page['route']
  const unroute = target.unroute.bind(target) as unknown as Page['unroute']
  const routeWebSocket = target.routeWebSocket.bind(target) as unknown as Page['routeWebSocket']
  Object.assign(target, {
    // A route for a few requests (`times`) answers those, then hands the rest on to the session route
    // itself: when Playwright retires it, WebKit can send a request already on its way to the hub
    // without the session ("Route is already handled" for the session route, then 401).
    route: (url: Parameters<Page['route']>[0], handler: Handler, options?: Parameters<Page['route']>[2]) => {
      let left = options?.times ?? Infinity
      const own = wrapped.get(handler) ?? ((r: Route, request: Parameters<Handler>[1]) => left-- > 0 ? handler(session(r), request) : r.fallback())
      wrapped.set(handler, own)
      return route(url, own, options && { ...options, times: undefined })
    },
    unroute: (url: Parameters<Page['unroute']>[0], handler?: Handler) => unroute(url, handler && (wrapped.get(handler) ?? handler)),
    // A test's own socket route: its connectToServer() reaches the hub with the session, as hubSocket does.
    routeWebSocket: (url: Parameters<Page['routeWebSocket']>[0], handler: Parameters<Page['routeWebSocket']>[1]) => routeWebSocket(url, (ws) => {
      let ends: ReturnType<typeof hubSocket> | null = null
      let heard: ((frame: Frame) => void) | null = null, closed: ((code?: number, reason?: string) => void) | null = null
      return handler(new Proxy(ws, {
        get(r, key) {
          if (key === 'connectToServer') return () => {
            if (!ends) {
              ends = hubSocket(r, cookie, origin, 'context' in target ? target.context() : target, login)
              if (heard) ends.client.onMessage(heard)
              if (closed) ends.client.onClose(closed)
            }
            return ends.server
          }
          if (key === 'onMessage') return (h: (frame: Frame) => void) => { heard = h; if (ends) ends.client.onMessage(h); else r.onMessage(h) }
          if (key === 'onClose') return (h: (code?: number, reason?: string) => void) => { closed = h; if (ends) ends.client.onClose(h); else r.onClose(h) }
          const value = Reflect.get(r, key, r)
          return typeof value === 'function' ? value.bind(r) : value
        },
      }) as WebSocketRoute)
    }),
  })
}

// Signs a window in with a paired device's session cookie (its device paired as `login`), as the kit's own
// windows are: for a test that opens its own context on the kit's browser (another person, a second
// device). On WebKit, which keeps the Secure cookie off plain http, the session rides on its requests,
// its sockets to the hub and its own routes, and on every page it opens.
export async function signedContext(context: BrowserContext, cookie: string, origin: string, login = LOGIN, on = engine) {
  if (on === 'webkit') {
    // A page or window closed while its request was on its way has nothing left to answer: that
    // request is dropped quietly, not raised as an error of whichever test runs next.
    await context.route((url) => url.protocol === 'http:', async (route) => {
      const response = await route.fetch({ headers: { ...route.request().headers(), cookie } }).catch(() => null)
      await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
    })
    // The hub's sockets, which no http route sees: the hub does the real upgrade with the session. (A
    // test's own socket route, on the page, answers first where it is used; see carrySession.)
    await context.routeWebSocket((url) => url.origin === origin.replace('http:', 'ws:'), (client) => void hubSocket(client, cookie, origin, context, login))
    carrySession(context, cookie, origin, login)
    context.on('request', (r) => named(context, r))
    for (const page of context.pages()) carrySession(page, cookie, origin, login)
    context.on('page', (page) => carrySession(page, cookie, origin, login))
  }
  const i = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
}

// A run that a test says over a socket of its own is not on the hub, and an overview the page asks for after it (it reads
// everything again once it is greeted) would take the run back. The overview says it too then, as a real hub's does.
export async function saidRuns(page: Page) {
  const runs = new Map<string, { id: string }>()
  await page.route('**/client/overview*', async (route) => {
    // A page closed meanwhile has nothing left to answer.
    const response = await route.fetch().catch(() => null)
    const body: { sessions: Array<{ id: string }> } | null = await response?.json().catch(() => null)
    if (!response || !body) return route.abort().catch(() => {})
    await route.fulfill({ response, json: { ...body, sessions: [...body.sessions.filter((s) => !runs.has(s.id)), ...runs.values()] } }).catch(() => {})
  })
  return <T extends { id: string }>(run: T) => { runs.set(run.id, run); return run }
}

// With motion reduced a jump or a glide is one cut, and what goes wrong on the way is never seen: a finger that
// ended the glide of Jump to present for good stayed hidden in every test of it. A page that is jumped,
// glided or drawn by a finger without motion on tells of it, and the file fails as it ends (stop).
const MOVES = `(() => {
  const tell = (what) => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) window.movedWithoutMotion(what) }
  const on = (e, selector) => e.target instanceof Element && e.target.closest(selector)
  let from
  addEventListener('click', (e) => { if (on(e, '.present-button, .present-bar')) tell('Jump to present') }, true)
  addEventListener('keydown', (e) => { if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key) && on(e, '.chat-history')) tell('a paging key in a chat') }, true)
  addEventListener('touchstart', (e) => { from = e.touches[0] }, { capture: true, passive: true })
  addEventListener('touchmove', (e) => { const t = e.touches[0]; if (from && t && Math.hypot(t.clientX - from.clientX, t.clientY - from.clientY) > 24 && on(e, '.app > .chat, .sidebar')) tell('a finger that draws a page or its list') }, { capture: true, passive: true })
})()`

type FoldOptions = { args?: string[]; /** The hub's own, where its address must be the same each time. */ port?: number; classicScrollbars?: boolean; /** Every page of this file has its motion on (`motion` of a page). */ motion?: true; /** What the hub is given besides its own. */ extensions?: HubExtensionFactory[]; /** Every page is a window of this many CSS pixels on a screen of this scale, drawn as such a screen does: lines and edges on whole pixels of it. (`scale` of a page enlarges the picture alone.) A browser at 125 % is both. */ glass?: { width: number; height: number; scale: number } }
export function startFold(options: FoldOptions = {}) {
  return launchFold(startDemoBot, options)
}

// First use starts before the first machine has connected.
export function startEmptyFold() {
  return launchFold(async () => null, {})
}

async function launchFold<T extends Awaited<ReturnType<typeof startDemoBot>> | null>(start: (hub: Hub) => Promise<T>, { args = [], classicScrollbars = false, motion: moves, extensions, port: at = 0, glass }: FoldOptions) {
  const t = await startTestHub()
  await t.hub.stop()
  let hub = new Hub({ paths: t.paths, config: t.config, port: at, webDir, ...(extensions && { extensions }) })
  await hub.start()
  const demo = await start(hub)
  // Headless Chromium normally hides even the hit targets of native scrollbars.
  const browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) : engine === 'firefox' ? await firefox.launch({ executablePath: firefoxRun }) : await chromium.launch({
    executablePath,
    // The bar over a page takes 87 of the window.
    args: glass ? [...args, `--force-device-scale-factor=${glass.scale}`, `--window-size=${glass.width},${glass.height + 87}`] : args,
    ...(classicScrollbars && { ignoreDefaultArgs: ['--hide-scrollbars'] }),
  })) as Browser
  const origin = `http://localhost:${hub.port}`
  const owner = hub.options.config.ownerUserId
  const cookies = new Map<string, string>()
  // What this file did on a page that had its motion reduced, though it moves (MOVES).
  const cut = new Set<string>()
  // A window opened as the app is measured only once it runs as the app does: with the keyboard lying over the page.
  const overlay = new WeakSet<Page>()
  // A signed-in window on its own paired device, with motion reduced as stills are taken.
  // `windows`: the page is told it is the Windows app (its title bar drawn), with the app's
  // bridge standing in for the Rust side and its events from the hub's own socket.
  // `ios`: the page is told it is the iPhone or iPad app (IOS_APP_FEATURES, or the features given).
  const page = async (size: Size = 'desktop', storage: Record<string, string | null> = {}, { touch = size === 'phone', windows = false, ios = false, locale, zone, scale, motion = moves }: { /** The time zone the device is in. */ zone?: string; touch?: boolean; windows?: boolean; ios?: boolean | string[]; /** Motion on, as his devices have it: for any test of a glide, a jump or a swipe (MOVES). 'reduced': on purpose without. */ motion?: true | 'reduced'; /** The device's language ('en-US'): what Auto time follows. */ locale?: string; /** Device pixels per CSS pixel (an iPhone's 3). */ scale?: number } = {}): Promise<Page> => {
    const phone = size === 'phone'
    const key = phone ? 'phone' : 'desktop'
    if (!cookies.has(key)) cookies.set(key, (await pairedDevice(hub, key)).cookie!)
    const cookie = cookies.get(key)!
    const device = phone || (typeof size === 'object' && size.width < 768) ? 'phone' : 'tablet'
    const context = await browser.newContext({
      // A size given to the page would take the screen's scale from it.
      viewport: glass && engine === 'chromium' ? null : glass ? { width: glass.width, height: glass.height } : size === 'desktop' ? { width: 1440, height: 900 } : phone ? { width: 390, height: 844 } : size,
      ...(touch && { isMobile: engine !== 'firefox', hasTouch: true }),
      serviceWorkers: 'block',
      reducedMotion: motion === true ? 'no-preference' : 'reduce',
      extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
      ...(locale && { locale }), ...(zone && { timezoneId: zone }),
      ...((scale ?? (engine === 'webkit' && glass?.scale)) && { deviceScaleFactor: scale ?? glass!.scale }),
      ...(windows && { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' }),
      // The app's web view says what the device is, as his do: what the page decides by the device (no title bar
      // on a handheld, no desktop updates) is then decided as on them, not as on the test machine's Linux.
      ...(ios && { userAgent: IOS_USER_AGENT[device] }),
    })
    if (motion !== 'reduced') {
      await context.exposeFunction('movedWithoutMotion', (what: string) => { cut.add(what) })
      await context.addInitScript(MOVES)
    }
    if (windows) await context.addInitScript(WINDOWS_APP)
    if (touch && engine === 'webkit') await context.addInitScript(TOUCHES)
    const features = ios === true ? IOS_APP_FEATURES : ios || []
    // WebKit keeps a Secure cookie off plain http, localhost too: there the session rides on each request instead.
    await signedContext(context, cookie, origin)
    // After the session's routes: the route added last answers first, so the app's own info is not fetched from the hub.
    if (ios) await iosApp(context, origin, device, features)
    // Times read in 24-hour, whatever the test machine's language, as the tests' expectations are written; a test of
    // the time format gives its own (timeFormat 'auto', '12' or '24').
    await context.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) if (v !== null) localStorage.setItem(k, v) }, { timeFormat: '24', ...storage })
    // The Vocorum look unless the test names a theme, or gives theme: null for a device with none saved (the default).
    if (!('theme' in storage)) await vocorumLook(context)
    const p = await context.newPage()
    if (engine === 'webkit') carrySession(p, cookie, origin)
    if (touch && engine === 'webkit') wheelOn(p)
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
    get hub() { return hub },
    demo,
    browser,
    origin,
    owner,
    page,
    go,
    /** As with every update: the hub stops in order, and another one starts on its data and its port. The demo's computer is back
     *  once what this gives is called (his are some 2.5 s after the hub). */
    async restart() {
      const { options, port } = hub, comes = demo?.leaves()
      await hub.stop()
      hub = new Hub({ ...options, port })
      await hub.start()
      return async () => { await comes?.() }
    },
    async stop() {
      await browser.close()
      await demo?.stop()
      await hub.stop()
      fs.rmSync(t.paths.root, { recursive: true, force: true })
      if (cut.size) throw new Error(`Tested with motion reduced, where his devices move: ${[...cut].join(', ')}. Start the fold, or open the page, with { motion: true }.`)
    },
  }
}
export type Fold = Awaited<ReturnType<typeof startFold>>

/** The first steps at a channel's start as he has them who opened "N more steps" (steps-fold.browser.test.ts): none is folded away. */
export const stepsOpen = ({ hub }: Pick<Fold, 'hub'>) => hub.store.setOpenList(hub.options.config.ownerUserId, 'steps', true)
/** New project at a channel's start: one of the first steps, and the line's own button once those are over. */
export const NEW_PROJECT = '.channel-start :is(.welcome-step, .start-project button):has-text("new project")'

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

/** A phone, from a chat to its list, whose first tile stands where Back stood: the press after this may be on that. */
export async function backToList(p: Page) {
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.waitForTimeout(TAPS_APART)
}
/** Where every element matching `selector` is drawn, as text, to compare before and after a change. */
/** Everything that moves has come to rest: no animation that ends still runs, and `sel` (what he is about to touch, or
 *  what is about to be measured) stands where it stood two frames ago. Waited for by a test whose page has its motion on.
 *  A countdown is no movement: its ring starts anew every second. What never comes to rest is said after half a minute. */
export const atRest = (p: Page, sel = '.sheet, [role="dialog"], .side-panel, .wait-panel') => p.evaluate(`(async (sel) => {
  const since = performance.now(), called = (a) => (a.animationName ?? a.transitionProperty) + ' on ' + (a.effect?.target?.getAttribute('class') ?? '')
  for (let last = '', still = 0; still < 2;) {
    await new Promise(requestAnimationFrame)
    const all = document.getAnimations().filter((a) => (a.pending || a.playState === 'running') && a.animationName !== 'stage-left' && Number.isFinite(a.effect?.getComputedTiming().endTime)), moving = all.length > 0
    if (performance.now() - since > 30_000) throw new Error('Never at rest: ' + (all.map(called).join(', ') || sel))
    const at = JSON.stringify([...document.querySelectorAll(sel)].map((el) => el.getBoundingClientRect()))
    still = !moving && at === last ? still + 1 : 0
    last = at
  }
})(${JSON.stringify(sel)})`)

export const places = (p: Page, selector: string) =>
  // The kit is type-checked without the DOM library (the browser tests are not): the page's document is untyped here.
  p.evaluate((sel) => [...(globalThis as unknown as { document: { querySelectorAll(s: string): Iterable<{ textContent: string | null; getBoundingClientRect(): { left: number; top: number; width: number; height: number } }> } }).document.querySelectorAll(sel)].map((el) => {
    const r = el.getBoundingClientRect()
    return `${(el.textContent ?? '').slice(0, 40)} @ ${Math.round(r.left)} ${Math.round(r.top)} ${Math.round(r.width)} ${Math.round(r.height)}`
  }), selector)
