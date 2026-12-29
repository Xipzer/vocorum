// Windows on the made-up hub of Help, each paired as a device of its own: a computer, an iPhone and an iPad. The tests go the walks in
// them, and the films are taken there (help-film.ts).
import net from 'node:net'
import { webkit } from 'playwright-webkit'
import { chromium, type Browser } from 'playwright-core'
import { LOGIN } from '../scripts/demo-hub.ts'
import { engine as ENGINE, executablePath, IOS_USER_AGENT, iosApp, screenBars, signedContext, webkitEnv, webkitRun } from './fold-kit.ts'
import { hasAll } from './help-walk-kit.ts'
import { startHelpHub } from './help-hub.ts'
import { fillLife } from './help-life.ts'
import { TestDevice } from './helpers.ts'

export const SCREENS = ['computer', 'iPhone', 'iPad'] as const
export type Screen = (typeof SCREENS)[number]
const SIZE = { computer: { width: 1440, height: 900 }, iPhone: { width: 440, height: 956 }, iPad: { width: 1194, height: 834 } }

/** A hub made for a film or a walk asks nobody outside this computer: each would fetch every film of Help anew, thousands a day. */
const connect = net.Socket.prototype.connect
export let refused = 0
net.Socket.prototype.connect = function (this: net.Socket, ...all: unknown[]) {
  const to = (Array.isArray(all[0]) ? all[0][0] : all[0]) as { host?: string; path?: string } | string | number, host = typeof to === 'object' ? to.host : typeof all[1] === 'string' ? all[1] : undefined
  if (!host || /^(?:localhost|127\.[\d.]+|::1)$/.test(host) || (typeof to === 'object' && to.path)) return connect.apply(this, all as never)
  refused++
  process.nextTick(() => this.destroy(new Error(`no test asks ${host}`)))
  return this
} as typeof connect

export async function startHelpWindows(engine: typeof ENGINE) {
  const hub = await startHelpHub(), origin = `http://localhost:${hub.hub.port}`, cookies = {} as Record<Screen, string>
  const browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) as unknown as Browser : await chromium.launch({ executablePath })
  // The iPhone first, so that it is the first of the other devices.
  for (const device of ['iPhone', 'iPad', 'computer'] as const) {
    const paired = new TestDevice(hub.hub, { 'tailscale-user-login': LOGIN })
    await paired.pair(await hub.hub.store.createPairing({ computer: 'Desktop', iPhone: 'iPhone', iPad: 'iPad' }[device]))
    cookies[device] = paired.cookie!
  }
  /** `first`: runs in every page of it before the app does. */
  async function open(device: Screen, { size = SIZE[device], scale = 1, moves = false, app = true, first }: { /** In the app, not the browser of a phone. */ app?: boolean; size?: { width: number; height: number }; scale?: number; moves?: boolean; first?: string } = {}) {
    const touch = device !== 'computer', kind = device === 'iPhone' ? 'phone' : 'tablet'
    const context = await browser.newContext({
      viewport: size, deviceScaleFactor: scale, serviceWorkers: 'block', bypassCSP: Boolean(first), reducedMotion: moves ? 'no-preference' : 'reduce',
      extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, ...(touch && { isMobile: true, hasTouch: true, userAgent: IOS_USER_AGENT[kind] }),
    })
    if (first) await context.addInitScript(first)
    await signedContext(context, cookies[device], origin, LOGIN, engine)
    if (touch && app) await iosApp(context, origin, kind)
    await hasAll(context)
    await fillLife(context, hub)
    const p = await context.newPage()
    p.setDefaultTimeout(10_000)
    if (touch && engine === 'chromium') await screenBars(p, kind === 'phone' ? { top: 59, bottom: 34 } : { top: 24, bottom: 20 })
    return p
  }
  const go = async (p: Awaited<ReturnType<typeof open>>, hash: string) => {
    await p.goto(`${origin}/${hash}`)
    await p.locator('.app > .chat .message').first().waitFor()
  }
  /** The page of a topic, come to by way of the thread whose agent works. */
  async function topic(p: Awaited<ReturnType<typeof open>>, id: string) {
    await go(p, `#/c/${hub.busy.id}`)
    await p.goto(`${origin}/#/x/help/${id}`)
    await p.locator('.help-words h1').waitFor()
    await p.waitForTimeout(250)
  }
  return { hub, origin, pages: () => browser.contexts().flatMap((c) => c.pages()), open, go, topic, stop: async () => { await browser.close(); await hub.stop() } }
}
