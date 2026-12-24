// The desktop app's update button and dialog, in the built UI with a stand-in for the
// app's native side: no hub, no app, nothing installed.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const FAILED = "The update didn't install. Vocorum will try again later."
const NOTES = '- Attachments arrive.\n- The long freezes are fixed.'

let server: http.Server, browser: Browser, context: BrowserContext
// What the app would say is waiting; a test changes it.
let waiting: string | null = '9.9.9'
// A page of the app whose "Update automatically" switch is `auto`. It keeps what the
// page asked of the app in window.calls.
async function open(auto: boolean, before?: (page: Page) => Promise<void>) {
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  await before?.(page)
  await page.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async (cmd, args) => {
    window.calls.push([cmd, args])
    if (cmd === 'check_app_update') return { version: '9.9.9', notes: ${JSON.stringify(NOTES)} }
    if (cmd === 'install_app_update') throw ${JSON.stringify(FAILED)}
    return cmd === 'auto_update' ? ${auto} : cmd === 'take_update_check' || cmd === 'window_maximized' ? false : null
  } }`)
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  return page
}
const installs = (page: Page) => page.evaluate(() => (window as unknown as { calls: [string, unknown][] }).calls.filter(([cmd]) => cmd === 'install_app_update').map(([, args]) => args))

beforeAll(async () => {
  if (!executablePath) return
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x').pathname
    const json = (body: unknown) => res.setHeader('content-type', 'application/json').end(JSON.stringify(body))
    if (url === '/app/info') return json({ version: '9.9.8', platform: 'windows', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, update: waiting })
    if (url.startsWith('/client/')) return json({ signedIn: false, device: null })
    const file = path.join(webDir, url === '/' ? 'index.html' : url)
    if (!file.startsWith(webDir) || !fs.existsSync(file)) return void res.writeHead(404).end()
    res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream')
    fs.createReadStream(file).pipe(res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ executablePath })
  context = await browser.newContext({ serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0' })
})

afterAll(async () => {
  await browser?.close()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

check('a waiting update shows in the title bar, and a failed install leaves the dialog usable', async () => {
  const page = await open(false)
  const button = page.getByRole('button', { name: 'Version 9.9.9 is ready. Restart to update.', exact: true })
  await button.waitFor()
  // Beside the window buttons, never under them.
  const [mine, minimise] = await Promise.all([button.boundingBox(), page.getByRole('button', { name: 'Minimise', exact: true }).boundingBox()])
  expect(mine!.x + mine!.width).toBeLessThanOrEqual(minimise!.x)

  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Vocorum updates', exact: true })
  await dialog.getByText('Version 9.9.9 is ready to install.', { exact: true }).waitFor()
  await expect.poll(() => dialog.getByRole('listitem').allInnerTexts()).toEqual(['Attachments arrive.', 'The long freezes are fixed.'])

  await dialog.getByRole('button', { name: 'Restart to update', exact: true }).click()
  await dialog.getByText(FAILED, { exact: true }).waitFor()
  // What changed stays to be read, and he may try again.
  await expect.poll(() => dialog.getByRole('button', { name: 'Restart to update', exact: true }).isEnabled()).toBe(true)
  expect(await dialog.getByRole('listitem').count()).toBe(2)
  await dialog.getByRole('button', { name: 'Later', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  // Installed, or no longer offered: the app says so and the button goes.
  waiting = null
  await page.evaluate(() => window.dispatchEvent(new Event('vocorum-update')))
  await button.waitFor({ state: 'detached' })
  waiting = '9.9.9'
})

check('the key that opens the update dialog, held, does not restart the app to update', async () => {
  const page = await open(false)
  const button = page.getByRole('button', { name: 'Version 9.9.9 is ready. Restart to update.', exact: true })
  await button.waitFor()
  await button.focus()
  // Enter held: the dialog opens with the keyboard on Restart to update, and the repeats do not press it.
  await page.keyboard.down('Enter')
  const restart = page.getByRole('dialog', { name: 'Vocorum updates', exact: true }).getByRole('button', { name: 'Restart to update', exact: true })
  await restart.waitFor()
  await expect.poll(() => restart.evaluate((el) => el === document.activeElement)).toBe(true)
  for (let i = 0; i < 8; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(40) }
  await page.keyboard.up('Enter')
  expect(await installs(page)).toEqual([])
  // A new press on it installs.
  await page.keyboard.press('Enter')
  await expect.poll(() => installs(page)).toHaveLength(1)
})

check('with automatic updates on, a waiting update installs after five minutes untouched, never sooner', async () => {
  const page = await open(true, (p) => p.clock.install())
  await page.getByRole('button', { name: 'Version 9.9.9 is ready. Restart to update.', exact: true }).waitFor()
  await page.clock.runFor('04:00')
  await page.keyboard.press('Shift')
  await page.clock.runFor('04:00')
  expect(await installs(page)).toEqual([])
  await page.clock.runFor('02:00')
  await expect.poll(() => installs(page)).toEqual([{ quiet: true }])
})

// The five minutes are counted on the page's monotonic clock (Date.now sweep, 20 Dec): his wall clock
// stepping forward (a time sync) does not install while he is still at the keyboard.
check('with automatic updates on, a wall clock step does not cut the five untouched minutes short', async () => {
  const page = await open(true, (p) => p.clock.install())
  await page.getByRole('button', { name: 'Version 9.9.9 is ready. Restart to update.', exact: true }).waitFor()
  await page.clock.runFor('04:00')
  await page.keyboard.press('Shift')
  await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 10 * 60_000)
  await page.clock.runFor('01:30')
  expect(await installs(page)).toEqual([])
  // The check runs each minute: five more reach the first one past five untouched minutes.
  await page.clock.runFor('05:00')
  await expect.poll(() => installs(page)).toEqual([{ quiet: true }])
})

check('with automatic updates off, a waiting update waits for the person', async () => {
  const page = await open(false, (p) => p.clock.install())
  await page.getByRole('button', { name: 'Version 9.9.9 is ready. Restart to update.', exact: true }).waitFor()
  await page.clock.runFor('12:00')
  expect(await installs(page)).toEqual([])
})
