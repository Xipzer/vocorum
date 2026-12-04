// Shared by the fold-defaults browser tests: a hub with the demo bot's workstation, paired
// windows at 1440x900 and 390x844, and stills for a before and after pair.
// FOLD_SHOTS=before|after takes the stills into $HUB_SCREENSHOTS and skips the assertions;
// "before" runs against a build without the proposal, given as FOLD_WEB.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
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
export const ready = Boolean(fs.existsSync(path.join(webDir, 'index.html')) && executablePath)
/** The assertions run; the stills are taken instead under FOLD_SHOTS. */
export const behaviour = ready && !stage
export const stills = ready && Boolean(stage)

export type Size = 'desktop' | 'phone' | { width: number; height: number }

export async function startFold() {
  const t = await startTestHub()
  await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const demo = await startDemoBot(hub)
  const browser: Browser = await chromium.launch({ executablePath })
  const origin = `http://localhost:${hub.port}`
  const owner = hub.options.config.ownerUserId
  const cookies = new Map<string, string>()
  // A signed-in window on its own paired device, with motion reduced as stills are taken.
  const page = async (size: Size = 'desktop', storage: Record<string, string> = {}, { touch = size === 'phone' }: { touch?: boolean } = {}): Promise<Page> => {
    const phone = size === 'phone'
    const key = phone ? 'phone' : 'desktop'
    if (!cookies.has(key)) cookies.set(key, (await pairedDevice(hub, key)).cookie!)
    const cookie = cookies.get(key)!
    const context = await browser.newContext({
      viewport: size === 'desktop' ? { width: 1440, height: 900 } : phone ? { width: 390, height: 844 } : size,
      ...(touch && { isMobile: true, hasTouch: true }),
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
    })
    const i = cookie.indexOf('=')
    await context.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    if (Object.keys(storage).length) await context.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, v) }, storage)
    const p = await context.newPage()
    p.setDefaultTimeout(10_000)
    return p
  }
  const go = async (p: Page, hash: string) => {
    await visit(p, `${origin}/${hash}`)
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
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
