import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hubPaths, initHub } from '../src/config.ts'
import { Hub, type HubOptions } from '../src/hub.ts'
import { choose } from '../src/night-copy.ts'
import { SoftAuthenticator } from './authenticator.ts'
import { ownTmp } from './run-tmp.ts'
import type { Browser, BrowserContext, BrowserType, Locator, Page, Route } from 'playwright-core'

/** The tests were written on the Vocorum look, the default before Discord's Dark: a device of `context` shows it
 * until a theme is saved there. A test of the default look leaves this out. */
export const vocorumLook = (context: BrowserContext) => context.addInitScript(() => { if (localStorage.getItem('theme') === null) localStorage.setItem('theme', 'vocorum') })

/** A device with a network, also where the tests run without one but their own: there a browser says that it is offline, and a page
 *  opened as the app, or by another name than the hub's own computer has, gives that as the reason when it does not reach the hub. */
export const withNetwork = (target: Page | BrowserContext) => target.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true }))

export const LOGIN = 'owner@example.com'

export async function startTestHub({ tailscaleLogin = LOGIN, push, extensions, gatewayIdentifyTimeoutMs }: { tailscaleLogin?: string | null; push?: HubOptions['push']; extensions?: HubOptions['extensions']; gatewayIdentifyTimeoutMs?: number } = {}) {
  ownTmp()
  // As in offline-setup.ts, for one that a script starts.
  process.env['VOCORUM_THEIR_KIMAKI'] ??= '/nonexistent'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-test-'))
  const paths = hubPaths(root)
  const config = initHub(paths, { tailscaleLogin })
  // For its backup a hub runs its own program once more, ten minutes after its start. Here that is the test.
  choose(paths, 'off')
  const webDir = path.join(root, 'web')
  fs.mkdirSync(webDir)
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>hub</title>')
  const hub = new Hub({ paths, config, port: 0, webDir, push, extensions, gatewayIdentifyTimeoutMs })
  await hub.start()
  return {
    hub,
    paths,
    config,
    origin: () => `http://localhost:${hub.port}`,
    async cleanup() {
      // this.hub: a test may have restarted it.
      await this.hub.stop()
      // Windows keeps a just-closed database locked for a moment.
      fs.rmSync(root, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 10 : 0 })
    },
  }
}

// A browser on a paired device: Tailscale header, same-origin, session cookie.
/** The Talk bot of this hub is only a name: it is taken to be in every talk, and to hear. */
export const talkBotHears = (hub: Hub) => void (hub.twin.voice!.listens = () => true)

export class TestDevice {
  cookie: string | null = null
  readonly authenticator = new SoftAuthenticator()

  constructor(
    private readonly hub: Hub,
    private readonly headers: Record<string, string> = { 'tailscale-user-login': LOGIN },
  ) {}

  get origin() {
    return `http://localhost:${this.hub.port}`
  }

  get tailscaleLogin() {
    return this.headers['tailscale-user-login']!
  }

  async fetch(pathname: string, init: RequestInit & { json?: unknown } = {}) {
    const headers: Record<string, string> = { ...this.headers, origin: this.origin, ...(init.headers as Record<string, string>) }
    if (this.cookie) headers['cookie'] = this.cookie
    let body = init.body
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(init.json)
    }
    const response = await fetch(`${this.hub.localUrl}${pathname}`, { ...init, headers, body })
    const setCookie = response.headers.get('set-cookie')
    if (setCookie) this.cookie = setCookie.split(';')[0]!
    return response
  }

  async json<T = any>(pathname: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    const response = await this.fetch(pathname, init)
    const text = await response.text()
    if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} -> ${response.status} ${text}`)
    return (text ? JSON.parse(text) : undefined) as T
  }

  async pair(code: string) {
    const { challengeId, options } = await this.json('/client/auth/register/options', { method: 'POST', json: { code } })
    return this.json('/client/auth/register/verify', { method: 'POST', json: { challengeId, response: this.authenticator.register(options, this.origin) } })
  }

  async login() {
    const { challengeId, options } = await this.json('/client/auth/login/options', { method: 'POST', json: {} })
    return this.json('/client/auth/login/verify', { method: 'POST', json: { challengeId, response: this.authenticator.authenticate(options, this.origin) } })
  }
}

export async function pairedDevice(hub: Hub, name = 'phone') {
  const device = new TestDevice(hub)
  const code = await hub.store.createPairing(name)
  await device.pair(code)
  return device
}

// A device of another member of the hub's server (not its owner), with a login of its own.
export async function memberDevice(hub: Hub, username: string) {
  const userId = await hub.twin.createUser({ username })
  await hub.twin.addGuildMember({ userId, guildId: hub.options.config.guildId })
  const login = `${username}@example.test`
  await hub.store.setProfile(userId, { tailscaleLogin: login })
  await hub.refreshLogins()
  const device = new TestDevice(hub, { 'tailscale-user-login': login })
  await device.pair(await hub.store.createPairing(username, { userId }))
  return { userId, device }
}

// "fetch" keeps connections and may take one of a hub that has stopped for a new hub on the same port: the request then ends
// with ECONNRESET. After a restart it begins with none.
export async function forgetConnections() {
  // Newer versions of Node keep the same one under two names.
  const keys = Object.getOwnPropertySymbols(globalThis).filter((symbol) => symbol.description?.startsWith('undici.globalDispatcher.'))
  const old = new Set(keys.map((key) => Reflect.get(globalThis, key) as { constructor: new () => object; destroy(): Promise<void> }))
  const [one] = old
  if (!one) return
  const fresh = new one.constructor()
  for (const key of keys) Reflect.set(globalThis, key, fresh)
  await Promise.all([...old].map((dispatcher) => dispatcher.destroy()))
}

// Its time is counted on the monotonic clock: the wall clock can be set forward under a test (a
// time sync), which would take that much off every wait.
export async function waitFor<T>(fn: () => T | Promise<T>, { timeout = 10_000 } = {}): Promise<NonNullable<T>> {
  const deadline = performance.now() + timeout
  for (;;) {
    const value = await fn()
    if (value) return value as NonNullable<T>
    if (performance.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}

// A thread's row in the channel list, by name. A channel lists only its working, waiting, unread or
// open threads (LIST-009); the rest are behind its "N older" row, which is labelled "N older threads
// in #channel" while folded and becomes an unlabelled "Hide older" once unfolded. This waits for the
// list, then unfolds only when the row is not listed: the given channel's older row, or else each
// folded one in turn until the row shows. An unfolded channel is never clicked again, as that folds it.
export async function listedThread(page: Page, name: string, { channel, timeout = 10_000 }: { channel?: string; timeout?: number } = {}): Promise<Locator> {
  const row = page.locator('.sidebar .channel[data-thread-row][data-nav]', { hasText: name }).first()
  const folded = page.locator(channel ? `.sidebar .channel.older[aria-label$=" in #${channel}"], .sidebar .channel.older[aria-label*=" in #${channel}:"]` : '.sidebar .channel.older[aria-label]').first()
  await row.or(folded).first().waitFor({ timeout })
  while (!(await row.count()) && (await folded.count())) await folded.click()
  await row.waitFor({ timeout })
  return row
}

/** The hub's answer to a routed state read as one whole, to be read or changed: asked for as an app does that holds
 *  nothing (src/state-pieces.ts), it is not in pieces. */
export const wholeState = async (route: Route) => route.fetch({ headers: { ...(await route.request().allHeaders()), 'x-vocorum-state': '' } })

// A test that changes state needs the whole snapshot on every request. A hub
// checkpoint describes the original sections, not the fixture's replacements.
// Timing-only routes and tests of the real reconnect protocol do not use this.
export async function rewriteState(target: Page | BrowserContext, edit: (state: Awaited<ReturnType<Hub['api']['state']>>) => unknown) {
  await target.route('**/client/state', async route => {
    try {
      const response = await wholeState(route)
      const body = response.ok() ? await response.json().catch(() => null) : null
      if (!Array.isArray(body?.channels) || !Array.isArray(body.threads)) {
        await route.fulfill({ response })
        return
      }
      delete body.checkpoint
      await route.fulfill({ response, json: edit(body) })
    } catch (error) {
      // Some tests close a context with a state request still in flight.
      if (!/has been disposed|context disposed|has been closed/.test(String(error))) throw error
    }
  })
}

/** Of a walk through many cases, the `n` whose turn it is in a round before a release: each holds up everybody's work by its
 *  minutes. VOCORUM_ROUND is one number for a round, and stays the same until one has passed, so what was red is looked at
 *  again. Everywhere else, and in the night's full run, all of them. */
export function inTurn<T>(cases: readonly T[], n: number): readonly T[] {
  const round = Number(process.env['VOCORUM_ROUND'] || NaN)
  if (Number.isNaN(round) || cases.length <= n) return cases
  return Array.from({ length: n }, (_, i) => cases[(round * n + i) % cases.length]!)
}

/** A page of the app that is no chat, for the hub's owner. */
export const NO_CHAT = '#/x/terminal'

export const visit = (page: { goto(url: string): Promise<unknown> }, url: string) => page.goto(url)

// Browser tests never reach the internet. Chromium starts with no way out: names other than this
// computer's do not resolve and everything else goes to a proxy nobody answers. A page asking for
// an outside address fails at once, instead of loading it or hanging while the network is down.
// Each such address is noted and fails the test that asked, unless the test declared it with
// expectOutside. A test that needs an outside page stubs it with its own route (a route answers
// before the browser looks for the address), or serves it on 127.0.0.1 when a window opened from
// a click must load it: a route does not reach the first load of a window opened by Ctrl-click.
const NO_NAMES = 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
// Names a test maps to this computer itself (hub.home.arpa) stay reachable, past the proxy.
const mappedHere = new Set<string>()

function offlineArgs(args: string[]): string[] {
  const rules = args.filter((a) => a.startsWith('--host-resolver-rules=')).map((a) => a.slice('--host-resolver-rules='.length))
  for (const m of rules.join(',').matchAll(/MAP\s+(\S+)\s+127\.0\.0\.1/g)) mappedHere.add(m[1]!)
  const bypass = mappedHere.size ? [`--proxy-bypass-list=${[...mappedHere].join(';')}`] : []
  return [...args.filter((a) => !a.startsWith('--host-resolver-rules=')), `--host-resolver-rules=${[...rules, NO_NAMES].join(', ')}`, '--proxy-server=http://127.0.0.1:9', ...bypass]
}
const CUT_OFF = /ERR_NAME_NOT_RESOLVED|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/
const outside: string[] = []
let expected: Array<string | RegExp> = []

export function isOutside(url: string): boolean {
  const u = URL.parse(url)
  return !!u && /^(https?|wss?):$/.test(u.protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && !mappedHere.has(u.hostname)
}

// Outside addresses this test means to ask for and see fail: a URL prefix or a pattern.
export function expectOutside(...urls: Array<string | RegExp>) {
  expected.push(...urls)
}

function noteOutside(url: string) {
  if (!isOutside(url)) return
  outside.push(url)
  console.error(`A browser test asked for an outside address, which was blocked: ${url}`)
}

type Watchable = { on(event: 'requestfailed', fn: (r: { url(): string; failure(): { errorText: string } | null }) => void): unknown; on(event: 'page', fn: (p: { on(event: 'websocket', fn: (ws: { url(): string }) => void): unknown }) => void): unknown }

// Patches playwright-core's chromium.launch, and the contexts its browsers make, for this test file.
/** The browsers this file started, for the picture of one that stands still (hang-watch.ts). */
export const launched = new Set<import('playwright-core').Browser>()

export async function keepBrowsersOffline() {
  const { chromium } = await import('playwright-core')
  const type = Object.getPrototypeOf(chromium) as { launch: typeof chromium.launch; offline?: true }
  if (type.offline) return
  type.offline = true
  const launch = type.launch
  type.launch = async function (this: typeof chromium, options = {}) {
    const browser = await launch.call(this, { ...options, args: offlineArgs(options.args ?? []) })
    launched.add(browser)
    browser.once('disconnected', () => launched.delete(browser))
    const proto = Object.getPrototypeOf(browser) as { newContext: typeof browser.newContext; offline?: true }
    if (!proto.offline) {
      proto.offline = true
      const newContext = proto.newContext
      proto.newContext = async function (this: typeof browser, contextOptions) {
        const context = await newContext.call(this, contextOptions)
        const watched = context as unknown as Watchable
        watched.on('requestfailed', (r) => {
          if (CUT_OFF.test(r.failure()?.errorText ?? '')) noteOutside(r.url())
        })
        watched.on('page', (p) => p.on('websocket', (ws) => noteOutside(ws.url())))
        return context
      }
    }
    return browser
  }
}

// A failure that comes with load is proven without loading the machine: SLOW_PAGE=8 slows the main
// thread of every Chromium page a test opens eight times, and of each frame of another origin in it
// (CDP's CPU throttling), as a starved machine
// slows the page while the test's own commands still arrive on time. The unchanged test must fail
// that way, and the fixed one pass at 8 and at 20, run alone:
//   SLOW_PAGE=8 node_modules/.bin/vitest run --maxWorkers=1 tests/<file>
// Never with busy loops beside the run: those starve every other run on the machine as well.
export async function slowPages(rate = Number(process.env['SLOW_PAGE'])) {
  if (!(rate > 1)) return
  const { chromium } = await import('playwright-core')
  const type = Object.getPrototypeOf(chromium) as { launch: typeof chromium.launch; slowed?: true }
  if (type.slowed) return
  type.slowed = true
  const launch = type.launch
  type.launch = async function (this: typeof chromium, options) {
    const browser = await launch.call(this, options)
    const proto = Object.getPrototypeOf(browser) as { newContext: typeof browser.newContext; slowed?: true }
    if (proto.slowed) return browser
    proto.slowed = true
    const newContext = proto.newContext
    proto.newContext = async function (this: typeof browser, contextOptions) {
      const context = await newContext.call(this, contextOptions)
      const pages = Object.getPrototypeOf(context) as { newPage: BrowserContext['newPage']; slowed?: true }
      if (pages.slowed) return context
      pages.slowed = true
      const newPage = pages.newPage
      pages.newPage = async function (this: BrowserContext) {
        const page = await newPage.call(this)
        // Only Chromium has the throttle; another engine's pages are as they were.
        if (this.browser()?.browserType().name() !== 'chromium') return page
        await (await this.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate })
        // A frame of another origin (a Workspace page) runs in a process of its own, which the page's
        // throttle does not reach. A frame in the page's own process has no session: nothing to do.
        const slowFrame = (frame: Parameters<BrowserContext['newCDPSession']>[0]) => {
          this.newCDPSession(frame).then((own) => own.send('Emulation.setCPUThrottlingRate', { rate })).catch(() => {})
        }
        page.on('frameattached', slowFrame)
        page.on('framenavigated', (frame) => { if (frame !== page.mainFrame()) slowFrame(frame) })
        return page
      }
      return context
    }
    return browser
  }
}

// A page names the answer it has (web/src/held-answers.ts), and the hub then says "same" in one word. A test that asks in
// the page's place (route.fetch) wants what the hub would say to one that has nothing: it reads it, and hands on its own.
// What the page asks for itself goes on as it is. For every page of either engine, whoever makes it.
type Routed = { route: BrowserContext['route']; unroute: BrowserContext['unroute']; whole?: true }
type Handler = Parameters<BrowserContext['route']>[1]
const handlers = new WeakMap<Handler, Handler>()
const askWhole = (route: Route) => {
  const proto = Object.getPrototypeOf(route) as { fetch: Route['fetch']; whole?: true }
  if (proto.whole) return
  proto.whole = true
  const { fetch } = proto
  proto.fetch = function (this: Route, options: Parameters<Route['fetch']>[0] = {}) {
    const headers = options.headers ?? this.request().headers()
    return fetch.call(this, 'x-vocorum-had' in headers ? { ...options, headers: { ...headers, 'x-vocorum-had': '' } } : options)
  } as Route['fetch']
}
const routesWhole = (of: BrowserContext | Page) => {
  const proto = Object.getPrototypeOf(of) as Routed
  if (proto.whole) return
  proto.whole = true
  const { route, unroute } = proto
  proto.route = function (this: BrowserContext, url, handler, options) {
    const own = handlers.get(handler) ?? ((at, request) => (askWhole(at), handler(at, request)))
    handlers.set(handler, own)
    return route.call(this, url, own, options)
  }
  proto.unroute = function (this: BrowserContext, url, handler) {
    return unroute.call(this, url, handler && (handlers.get(handler) ?? handler))
  }
}
export async function answersWhole() {
  const { chromium } = await import('playwright-core'), { webkit } = await import('playwright-webkit')
  for (const type of [chromium, webkit as unknown as BrowserType]) {
    const proto = Object.getPrototypeOf(type) as Pick<BrowserType, 'launch' | 'launchPersistentContext'> & { whole?: true }
    if (proto.whole) continue
    proto.whole = true
    const { launch, launchPersistentContext } = proto
    const watched = (context: BrowserContext) => {
      routesWhole(context)
      context.pages().forEach(routesWhole)
      context.on('page', routesWhole)
      return context
    }
    proto.launch = async function (this: BrowserType, options) {
      const browser = await launch.call(this, options), made = Object.getPrototypeOf(browser) as { newContext: Browser['newContext']; whole?: true }
      if (made.whole) return browser
      made.whole = true
      const { newContext } = made
      made.newContext = async function (this: Browser, options) {
        return watched(await newContext.call(this, options))
      }
      return browser
    }
    proto.launchPersistentContext = async function (this: BrowserType, folder, options) {
      return watched(await launchPersistentContext.call(this, folder, options))
    }
  }
}

// A hub in a test is reached as Tailscale Serve would put it: every request carries the device's
// Tailscale login (the tests give it with extraHTTPHeaders). Chromium sends no extra headers with an
// audio worklet's module script, so on a hub that checks the login /voice-worklet.js was refused and
// capture fell to listen-only without a word. Here such a request gets the login that the same
// device (its cookie) sent with its other requests, as Serve would add it. A worklet script a hub
// still refuses is kept for the test to fail on (takeRefusedWorklets).
const loginOf = new Map<string, string>()
const refused: string[] = []
export async function serveLikeTailscale() {
  const http = await import('node:http')
  const proto = http.Server.prototype as { emit: (event: string, ...args: unknown[]) => boolean; likeServe?: true }
  if (proto.likeServe) return
  proto.likeServe = true
  const emit = proto.emit
  proto.emit = function (this: unknown, event: string, ...args: unknown[]) {
    if (event === 'request') {
      const [req, res] = args as [import('node:http').IncomingMessage, import('node:http').ServerResponse]
      const cookie = req.headers.cookie
      const login = req.headers['tailscale-user-login']
      if (cookie && typeof login === 'string') loginOf.set(cookie, login)
      if (req.url?.split('?')[0] === '/voice-worklet.js') {
        if (login === undefined && cookie && loginOf.has(cookie)) req.headers['tailscale-user-login'] = loginOf.get(cookie)!
        res.once('finish', () => { if (res.statusCode >= 400) refused.push(`${req.headers.host}${req.url} ${res.statusCode}`) })
      }
    }
    return emit.call(this, event, ...args)
  }
}

// Worklet scripts a hub refused since the last call (each one a call that went listen-only); clears.
export function takeRefusedWorklets(): string[] {
  return refused.splice(0)
}

// The outside addresses asked for since the last call that the test did not declare; clears both.
export function takeOutside(): string[] {
  const unexpected = outside.filter((url) => !expected.some((e) => (typeof e === 'string' ? url.startsWith(e) : e.test(url))))
  outside.length = 0
  expected = []
  return unexpected
}

// Older messages asked for without moving the view: a real click would scroll the button into view first. The list
// can have asked by itself a moment before, for what it keeps ready above the reader (useMessageHistory.ts).
export const askOlder = (list: Locator) => waitFor(async () => {
  const button = list.locator('[aria-label="Load earlier messages"]')
  if (await button.count()) return button.dispatchEvent('click', undefined, { timeout: 1000 }).then(() => true, () => false)
  return await list.getAttribute('data-prepending') !== null || !(await list.locator('.history-edge, .history-skeleton').count())
})

// The text a block shows, as a person reads it. WebKit's innerText ends a block in a newline that
// Chromium's does not; this reads both the same.
export const shownText = async (target: Locator) => (await target.innerText()).trim()
export const shownTexts = async (targets: Locator) => (await targets.allInnerTexts()).map((t) => t.trim())
// As it is heard: a count or a time shows a sign and figures, and its words are for a screen reader (web/src/Tally.tsx).
export const heardTexts = (targets: Locator) => targets.evaluateAll((all: any[]): string[] => all.map((el) => {
  const copy = el.ownerDocument.createElement('div')
  copy.append(el.cloneNode(true))
  for (const one of copy.querySelectorAll('.tally')) one.replaceWith(` ${one.querySelector('.visually-hidden').textContent} `)
  return copy.textContent.replace(/\s+/g, ' ').trim()
}))
export const heardText = async (target: Locator) => (await heardTexts(target))[0]
/** And as it is seen: its figures, and what stands with them. */
export const seenText = (tally: Locator) => shownText(tally.locator(':scope > span[aria-hidden]'))

// Sets the wall clock forward by `ms`, as a time sync does: Date.now() reads that much later until
// the returned function is called. The monotonic clock (performance.now, timers) is not touched.
export function wallClockForward(ms: number): () => void {
  const real = Date.now
  Date.now = () => real.call(Date) + ms
  return () => {
    Date.now = real
  }
}

// Sets the wall clock back by `ms` right after it is first read, as a time sync can between the
// start of a job and its end: the first Date.now() reads true, every later one `ms` earlier.
export function wallClockBackOnceRead(ms: number): () => void {
  const real = Date.now
  let read = false
  Date.now = () => real.call(Date) - (read ? ms : ((read = true), 0))
  return () => {
    Date.now = real
  }
}

// What leaves the page by web/src/outside.ts, kept as addresses in `window.opened` and not opened. A
// script for addInitScript or evaluate.
export const KEEP_OUTSIDE = `window.opened = []; HTMLAnchorElement.prototype.click = new Proxy(HTMLAnchorElement.prototype.click, {
  apply: (click, link) => !link.isConnected && (link.target === '_blank' || link.origin !== location.origin) ? void window.opened.push(link.href) : Reflect.apply(click, link, []),
})`

/** Between two taps in one place that are meant as two: a second one within 400 ms of Back is the second tap of a double one
 *  and nobody's (leadsAway in web/src/layers.ts). */
export const TAPS_APART = 450
/** The bytes a press on Save gives in the iPhone and iPad app: the file handed to iOS's share sheet, not a download. */
export async function sharedFile(p: Page, press: () => Promise<unknown>) {
  await p.evaluate(() => {
    Reflect.set(globalThis, 'sharedFile', new Promise<number[]>((given) => Object.assign(Navigator.prototype, {
      canShare: () => true,
      share: async ({ files }: { files: File[] }) => given(Array.from(new Uint8Array(await files[0]!.arrayBuffer()))),
    })))
  })
  await press()
  return Buffer.from(await p.evaluate(() => Reflect.get(globalThis, 'sharedFile') as Promise<number[]>))
}

/** This person's tips (src/tips.ts) as if none was shown to him yet, or off, on the page that is open as well. */
export async function tips(p: Page, on = true) {
  const status = await p.evaluate(async (on) => (await fetch('/client/tips', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) })).status, on)
  if (status !== 204) throw new Error(`tips: ${status}`)
  await p.waitForTimeout(300)
}

/** A thread's Board as a hub from before December 2026 kept it, carried by this message of a bot's: hidden from the
 *  chat, the thread left on its last other message, and its document in the Workspace. */
export async function oldBoard(hub: Hub, carrier: { id: string; channelId: string }, { title = 'Status', markdown = 'Local evidence', v = 1, machine = 'fixture', attachment = `9${carrier.id}`, at = '2026-12-01T10:00:00.000Z' } = {}) {
  await hub.events.flush()
  const { id, channelId: thread } = carrier
  await hub.store.db.batch([
    { sql: 'INSERT INTO panels VALUES(?,?,?,?,?) ON CONFLICT(thread) DO UPDATE SET v=excluded.v', args: [thread, machine, 'bot', id, v] },
    { sql: 'INSERT INTO panel_versions VALUES(?,?,?,?,?,?)', args: [thread, v, title, markdown, at, attachment] },
  ])
  const last = await hub.twin.prisma.message.findFirst({ where: { channelId: thread, id: { not: id } }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], select: { id: true } })
  await hub.twin.prisma.channel.updateMany({ where: { id: thread, lastMessageId: id }, data: { lastMessageId: last?.id ?? null } })
  await hub.boards.init()
  await hub.boards.documents()
}

/** The hub lets this page in no more, and tells it nothing: said here, since in WebKit the session goes with every request. */
export async function signedOut(p: Page) {
  await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  await p.route(/\/client\/state(\?|$)/, (r) => r.fulfill({ status: 401, json: { error: 'Not signed in' } }))
}
