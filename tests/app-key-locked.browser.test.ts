// The app's system keeps its sign-in key back (a locked Mac after an update, a password window nobody
// answered): the card says what to do on this device in place of "Can't reach the hub", its one button
// has the app ask the system again at once, and it goes by itself. In Chromium and in WebKit. A stand-in for the
// app's native side; no hub, no app.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { withNetwork } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const webkitPath = path.join(cache, 'webkit-2248/pw_run.sh')
const built = fs.existsSync(path.join(webDir, 'index.html'))
const engines = [['Chromium', Boolean(executablePath), () => chromium.launch({ executablePath })], ['WebKit', fs.existsSync(webkitPath), () => webkit.launch({ executablePath: webkitPath })]] as const
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }

let server: http.Server
let platform = 'macos'
let answer: { status: number; body: unknown }
const LOCKED = { status: 502, body: { error: 'The system key store does not give the device key now: x (keychain status -25308)', reason: 'key-locked' } }
const WITHHELD = { status: 502, body: { error: 'The system key store does not give the device key now: x (keychain status -128)', reason: 'key-withheld' } }

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x').pathname
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url === '/app/info') return json({ version: '9.9.8', platform, paired: true, signedOut: false, origin: 'https://hub.example', device: 'Test', pendingLink: null, update: null })
    if (url.startsWith('/client/')) return json(answer.body, answer.status)
    const file = path.join(webDir, url === '/' ? 'index.html' : url)
    if (!file.startsWith(webDir) || !fs.existsSync(file)) return void res.writeHead(404).end()
    res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream')
    fs.createReadStream(file).pipe(res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})
afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

describe.each(engines)('in %s', (engine, there, launch) => {
  const check = test.skipIf(!built || !there)
  let browser: Browser | undefined
  beforeAll(async () => { if (built && there) browser = (await launch()) as Browser })
  afterAll(() => browser?.close())

  async function open(size = { width: 1200, height: 800 }) {
    const context = await browser!.newContext({ serviceWorkers: 'block', viewport: size })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await withNetwork(page)
    await page.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async (cmd) => { window.calls.push(cmd); return null } }`)
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
    return page
  }
  const asked = (page: Awaited<ReturnType<typeof open>>) => page.evaluate(() => (window as unknown as { calls: string[] }).calls.filter((c) => c === 'sign_in').length)

  check('a key the Mac keeps back is said as such, with one button that asks the Mac again', async () => {
    platform = 'macos'
    answer = LOCKED
    const page = await open()
    const card = page.locator('.hub-unreachable')
    await card.getByRole('heading', { name: 'Unlock your Mac' }).waitFor()
    const words = (await card.textContent()) ?? ''
    expect(words).toContain('goes on by itself')
    expect(words).not.toContain('Always Allow')
    expect(words).not.toMatch(/reach the hub|key store|keychain status/)
    expect(await card.getByRole('button').allTextContents()).toEqual(['Try again'])
    expect(await asked(page)).toBe(0)
    if (process.env['KEY_SHOTS']) await page.screenshot({ path: path.join(process.env['KEY_SHOTS'], `mac-${engine}.png`) })
    await card.getByRole('button').click()
    await expect.poll(() => asked(page)).toBe(1)
    // Then the hub really is away: the card says that again, and its button leaves the key alone.
    answer = { status: 502, body: { error: "Can't reach the hub. Check the connection and try again.", reason: null } }
    await card.getByRole('heading', { name: "Can't reach the hub" }).waitFor()
    await card.getByText('Check this device is on your network. It tries again by itself.').waitFor()
    await card.getByRole('button').click()
    await page.locator('.retry-status', { hasText: 'Trying again' }).waitFor()
    expect(await asked(page)).toBe(1)
    await page.context().close()
  }, 40_000)

  check('a key the Mac did not give is not said to be a locked Mac', async () => {
    platform = 'macos'
    answer = WITHHELD
    const page = await open()
    const card = page.locator('.hub-unreachable')
    await card.getByRole('heading', { name: 'Vocorum needs its sign-in key' }).waitFor()
    const words = (await card.textContent()) ?? ''
    expect(words).toContain('choose Always Allow')
    expect(words).toContain('quit and reopen Vocorum')
    expect(words).not.toMatch(/unlock|reach the hub|key store|keychain status/i)
    if (process.env['KEY_SHOTS']) await page.screenshot({ path: path.join(process.env['KEY_SHOTS'], `withheld-${engine}.png`) })
    await card.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(() => asked(page)).toBe(1)
    await page.context().close()
  }, 40_000)

  check('the card goes as the app says that the key may be there, not by its own clock', async () => {
    platform = 'macos'
    answer = LOCKED
    const page = await open()
    const card = page.locator('.hub-unreachable')
    await card.getByRole('heading', { name: 'Unlock your Mac' }).waitFor()
    // A try has just failed: the next by the clock is 5 s away.
    await card.getByText('Trying again in 4 s').waitFor()
    await card.getByText('Trying again in 5 s').waitFor()
    answer = { status: 200, body: { signedIn: false, device: null, open: false, local: false } }
    await page.evaluate(() => window.dispatchEvent(new Event('vocorum:hub-fresh')))
    await page.locator('.hub-unreachable[data-gone]').waitFor({ timeout: 3000 })
    expect(await asked(page)).toBe(0)
    await page.context().close()
  }, 40_000)

  check('on Linux it is the keyring, on any other device the device', async () => {
    for (const [system, title, said] of [['linux', 'Unlock your keyring', WITHHELD], ['ios', 'Unlock this device', LOCKED]] as const) {
      platform = system
      answer = said
      const page = await open({ width: 390, height: 844 })
      await page.locator('.hub-unreachable').getByRole('heading', { name: title }).waitFor()
      if (process.env['KEY_SHOTS']) await page.screenshot({ path: path.join(process.env['KEY_SHOTS'], `${system}-${engine}.png`) })
      await page.context().close()
    }
  }, 40_000)

  check('a hub whose certificate changed: the app can be paired again from the card, and is left in peace there', async () => {
    platform = 'macos'
    // As an app up to 0.2.98 says it: in words only.
    answer = { status: 502, body: { error: "The hub's certificate has changed since this app was paired. If you didn't change the hub, don't continue. Otherwise pair the app again.", reason: null } }
    const page = await open()
    const card = page.locator('.hub-unreachable')
    await card.getByRole('heading', { name: 'Your hub’s certificate has changed' }).waitFor()
    if (process.env['KEY_SHOTS']) await page.screenshot({ path: path.join(process.env['KEY_SHOTS'], `certificate-${engine}.png`) })
    await card.getByRole('button', { name: 'Add this device again' }).click()
    await page.getByRole('heading', { name: 'Add this device' }).waitFor()
    expect(await page.getByRole('button', { name: 'Sign in' }).count()).toBe(0)
    // Not the card's own farewell, a tick with "Connected": nothing is.
    expect(await card.count()).toBe(0)
    if (process.env['KEY_SHOTS']) await page.screenshot({ path: path.join(process.env['KEY_SHOTS'], `again-${engine}.png`) })
    // Pressed by mistake: back to the card.
    await page.locator('.login-card').getByRole('button', { name: 'Back' }).click()
    await card.getByRole('button', { name: 'Add this device again' }).click()
    await page.getByRole('button', { name: 'Enter code' }).click()
    // Longer than the clock of the card: nothing takes the page he types in away.
    await page.waitForTimeout(8000)
    expect(await card.count()).toBe(0)
    await page.context().close()
  }, 40_000)
})
