// The chat background in the built PWA (headless Chromium): Settings > Appearance has a Dot
// pattern switch and a Background gradient switch on every theme, each saved on this device.
// Until he chooses, the Vocorum theme shows its gradient and no dots, and every other theme
// neither; with both on the gradient is the layer over the dots.
// Stills (1440x900 at 2x) of a thread with messages go to $HUB_SCREENSHOTS.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let page: Page

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' })
  page = await context.newPage()
  page.setDefaultTimeout(8_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(`http://localhost:${hub.port}`)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await openThread()
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const dialog = () => page.getByRole('dialog', { name: 'Settings' })
const openThread = async () => {
  await page.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).first().click()
  await page.locator('section.chat .message', { hasText: 'Fix the footer that goes missing' }).first().waitFor()
}
const openAppearance = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'User settings' }).click()
  await dialog().getByRole('button', { name: 'Appearance', exact: true }).click()
  await dialog().locator('.settings-head').getByRole('heading', { name: 'Appearance' }).waitFor()
}
const closeSettings = async () => {
  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'detached' })
}
const dots = () => dialog().getByRole('switch', { name: 'Dot pattern' })
const gradient = () => dialog().getByRole('switch', { name: 'Background gradient' })
const checked = async (s: ReturnType<typeof dots>) => (await s.getAttribute('aria-checked')) === 'true'

// The chat's backdrop layers, top first: 'gradient' (the corner glow), 'dots' (the grid) or 'none'.
// The bottom layer only carries the fill colour, so it is left out.
const layers = () => page.locator('section.chat:has(.chat-header)').first().evaluate((e) => {
  const image = getComputedStyle(e).backgroundImage
  const parts: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < image.length; i++) {
    if (image[i] === '(') depth++
    else if (image[i] === ')') depth--
    else if (image[i] === ',' && depth === 0) { parts.push(image.slice(from, i).trim()); from = i + 1 }
  }
  parts.push(image.slice(from).trim())
  return parts.slice(0, -1).map((p) => (p === 'none' ? 'none' : p.includes('at 100% 0%') ? 'gradient' : p.includes('at 1px 1px') ? 'dots' : p))
})
const still = async (name: string) => { await page.mouse.move(0, 0); await page.screenshot({ path: path.join(shots, `chat-bg-${name}.png`) }) }

test.skipIf(!ready)('chat background: Vocorum shows its gradient until he chooses; each switch on its own, kept across a reload, gradient over dots', async () => {
  await still(process.env['CHAT_BG_BEFORE'] ? 'before' : 'default')
  expect(await layers()).toEqual(['gradient', 'none'])
  expect(await page.evaluate(() => [document.documentElement.dataset['dots'], document.documentElement.dataset['gradient']])).toEqual([undefined, undefined])

  await openAppearance()
  await dialog().getByRole('heading', { name: 'Chat background' }).waitFor()
  expect([await checked(dots()), await checked(gradient())]).toEqual([false, true])
  await dialog().getByRole('heading', { name: 'Chat background' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shots, 'chat-bg-appearance.png') })

  // Dots on: both layers, the gradient on top.
  await dots().click()
  await expect.poll(() => checked(dots())).toBe(true)
  expect(await checked(gradient())).toBe(true)
  await closeSettings()
  await expect.poll(layers).toEqual(['gradient', 'dots'])
  await still('dots-gradient')

  // Gradient off: the dots stay. It is his choice now, kept as "off".
  await openAppearance()
  await gradient().click()
  await expect.poll(() => checked(gradient())).toBe(false)
  expect(await checked(dots())).toBe(true)
  await closeSettings()
  await expect.poll(layers).toEqual(['none', 'dots'])
  await still('dots-only')

  // Kept on this device, and applied before any app script runs.
  await page.reload()
  await page.locator('section.chat .chat-header').waitFor()
  await expect.poll(layers).toEqual(['none', 'dots'])
  const bare = await page.context().newPage()
  await bare.route('**/assets/*.js', (r) => r.abort())
  await bare.goto(page.url())
  expect(await bare.evaluate(() => [document.documentElement.dataset['dots'], document.documentElement.dataset['gradient']])).toEqual(['on', 'off'])
  await bare.close()

  // Dots off too: a flat chat.
  await openAppearance()
  await dots().click()
  await expect.poll(() => checked(dots())).toBe(false)
  await closeSettings()
  await expect.poll(layers).toEqual(['none', 'none'])
  await still('flat')

  // The gradient back on.
  await openAppearance()
  await gradient().click()
  await expect.poll(() => checked(gradient())).toBe(true)
  await closeSettings()
  await expect.poll(layers).toEqual(['gradient', 'none'])
  await page.evaluate(() => localStorage.removeItem('chatGradient'))
  await page.reload()
  await page.locator('section.chat .chat-header').waitFor()
})

test.skipIf(!ready)('chat background: another theme starts flat with the same two switches; a choice holds in every theme', async () => {
  await openAppearance()
  await dialog().getByRole('radiogroup', { name: 'Theme' }).getByText('OG', { exact: true }).click()
  await dialog().getByRole('heading', { name: 'Chat background' }).waitFor()
  // Not chosen yet, so the switches follow the theme just picked.
  await expect.poll(async () => [await checked(dots()), await checked(gradient())]).toEqual([false, false])
  await closeSettings()
  const chat = page.locator('section.chat:has(.chat-header)').first()
  expect(await chat.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(26, 26, 30)')
  expect(await layers()).toEqual(['none', 'none'])
  await still('og-flat')

  // Opened under this theme, both switches read off; turned on, both show.
  await openAppearance()
  expect([await checked(dots()), await checked(gradient())]).toEqual([false, false])
  await dots().click()
  await gradient().click()
  await expect.poll(async () => [await checked(dots()), await checked(gradient())]).toEqual([true, true])
  await closeSettings()
  await expect.poll(layers).toEqual(['gradient', 'dots'])
  await still('og-dots-gradient')

  // Back on Vocorum the choice is the same one; cleared, Vocorum's own gradient returns.
  await openAppearance()
  await dialog().getByRole('radiogroup', { name: 'Theme' }).getByText('Vocorum', { exact: true }).click()
  await closeSettings()
  await expect.poll(layers).toEqual(['gradient', 'dots'])
  await page.evaluate(() => { localStorage.removeItem('chatGradient'); localStorage.removeItem('chatDots') })
  await page.reload()
  await page.locator('section.chat .chat-header').waitFor()
  await expect.poll(layers).toEqual(['gradient', 'none'])
})
