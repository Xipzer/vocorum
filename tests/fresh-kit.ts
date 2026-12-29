// A hub with its own copy of the built page, and the app's side of a move to a new build (web/src/fresh.ts), for the tests of it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { engine, signedContext, webkitEnv, webkitRun } from './fold-kit.ts'
import { Hub } from '../src/hub.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
export const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

export async function startFresh() {
  const t = await startTestHub()
  await t.hub.stop()
  // The hub serves a copy of the build, so the test can put a "new build" in its place.
  const webDir = path.join(t.paths.root, 'web-under-test')
  fs.cpSync(built, webDir, { recursive: true })
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const demo = await startDemoBot(hub)
  const browser: Browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) as unknown as Browser : await chromium.launch({ executablePath })

  // The app's side, played in the page: its commands, its event channel (HELLO and CLOSED, so a
  // test can drop and restore the connection) and /app/info with the features it names. Its window can be hidden, also while
  // the page loads anew: a page nobody sees gets no frame and hears of no size until it is shown again.
  async function inApp(name: string, features: string[], { refuseFirst = false, computer = false, height = 844, seq = 7, mute = false, clock = false }: { /** Of the channel over the chat no message ever comes. */ mute?: boolean; /** Its clock can be turned on by hand (page.clock). */ clock?: boolean; refuseFirst?: boolean; computer?: boolean; height?: number; /** The build that waits in the app; 0: none yet. */ seq?: number } = {}) {
    const owner = await pairedDevice(hub, name)
    const ctx = await browser.newContext({ viewport: computer ? { width: 1280, height } : { width: 390, height }, hasTouch: !computer, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    await signedContext(ctx, owner.cookie!, owner.origin)
    await ctx.addInitScript(`(() => {
      const callbacks = new Map(); let next = 1, channel = null, index = 0
      const kept = (key) => { try { return sessionStorage.getItem(key) } catch { return null } }
      let unseen = kept('test:hidden') === 'yes', later = []
      const frame = window.requestAnimationFrame.bind(window), drop = window.cancelAnimationFrame.bind(window)
      let held = -1
      window.requestAnimationFrame = (cb) => unseen ? (later.push([held, () => frame(cb)]), held--) : frame(cb)
      window.cancelAnimationFrame = (id) => { later = later.filter(([one]) => one !== id); drop(id) }
      for (const name of ['ResizeObserver', 'IntersectionObserver']) {
        const Real = window[name]
        window[name] = class extends Real { constructor(cb, options) { super((all, me) => unseen ? later.push([0, () => cb(all, me)]) : cb(all, me), options) } }
      }
      Object.defineProperties(document, { visibilityState: { configurable: true, get: () => (unseen ? 'hidden' : 'visible') }, hidden: { configurable: true, get: () => unseen }, hasFocus: { configurable: true, value: () => !unseen } })
      window.badges = []
      const badge = (n) => { window.badges.push(n ?? 0); return Promise.resolve() }
      Object.defineProperties(navigator, { setAppBadge: { value: badge }, clearAppBadge: { value: badge } })
      window.hideApp = (on) => {
        unseen = on
        sessionStorage.setItem('test:hidden', on ? 'yes' : 'no')
        document.dispatchEvent(new Event('visibilitychange'))
        if (!on) for (const [, run] of later.splice(0)) run()
      }
      window.emitApp = (t) => channel && callbacks.get(channel)?.({ index: index++, message: { t, d: null } })
      window.__TAURI_INTERNALS__ = {
        transformCallback: (cb) => { callbacks.set(next, cb); return next++ },
        unregisterCallback: (id) => callbacks.delete(id),
        invoke: async (cmd, args) => {
          if (cmd === 'events_subscribe') { channel = args.channel.id; setTimeout(() => window.emitApp('HELLO'), 0) }
          if (cmd === 'ui_pending') return Number(kept('test:seq') ?? ${seq}) || null
          if (cmd === 'ui_caught') return kept('test:caught') === 'yes'
          if (cmd === 'ui_apply') {
            const attempt = Number(sessionStorage.getItem('applied') ?? 0) + 1
            sessionStorage.setItem('applied', String(attempt))
            if (${refuseFirst} && attempt === 1) throw new Error('could not read the ready bundle')
          }
          return null
        },
      }
    })()`)
    await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.50', platform: computer ? 'macos' : 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'Test', pendingLink: null, features } }))
    if (mute) await ctx.route(`**/client/channels/${demo.thread.parentId}/messages**`, () => {})
    const page = await ctx.newPage()
    if (clock) await page.clock.install()
    let loads = 0
    page.on('load', () => loads++)
    await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
    await page.locator('.messages .message').first().waitFor()
    loads = 0
    const applied = () => page.evaluate(() => Number(sessionStorage.getItem('applied') ?? 0))
    // The connection drops and comes back: the page asks the app whether a new interface is ready.
    const reconnect = async () => {
      await page.evaluate(() => { const w = window as unknown as { emitApp: (t: string) => void }; w.emitApp('CLOSED'); w.emitApp('HELLO') })
      await page.waitForTimeout(500)
    }
    const hidden = async (on: boolean) => {
      await page.evaluate((on) => (window as unknown as { hideApp: (on: boolean) => void }).hideApp(on), on)
      await page.waitForTimeout(300)
    }
    const resumed = async (hiddenMs = 60_000) => {
      await page.evaluate((hiddenMs) => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs } })), hiddenMs)
      await page.waitForTimeout(500)
    }
    // The app has fetched another build.
    const fetched = (seq: number) => page.evaluate((seq) => sessionStorage.setItem('test:seq', String(seq)), seq)
    return { ctx, page, owner, loads: () => loads, applied, reconnect, hidden, resumed, fetched }
  }

  const stop = async () => {
    await browser.close()
    await demo.stop()
    await hub.stop()
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
  return { hub, demo, browser, webDir, inApp, stop }
}
export type Fresh = Awaited<ReturnType<typeof startFresh>>
export type InApp = Awaited<ReturnType<Fresh['inApp']>>
