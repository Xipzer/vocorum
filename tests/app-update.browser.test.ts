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
async function open(auto: boolean, before?: (page: Page) => Promise<void>, says = FAILED) {
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  await before?.(page)
  await page.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async (cmd, args) => {
    window.calls.push([cmd, args])
    if (cmd === 'check_app_update') return { version: '9.9.9', notes: ${JSON.stringify(NOTES)} }
    if (cmd === 'install_app_update') throw ${JSON.stringify(says)}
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
  const button = page.getByRole('button', { name: 'Update to version 9.9.9', exact: true })
  await button.waitFor()
  // Beside the window buttons, never under them.
  const [mine, minimise] = await Promise.all([button.boundingBox(), page.getByRole('button', { name: 'Minimise', exact: true }).boundingBox()])
  expect(mine!.x + mine!.width).toBeLessThanOrEqual(minimise!.x)

  // The press on it is the update.
  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Vocorum updates', exact: true })
  await dialog.getByText(FAILED, { exact: true }).waitFor()
  expect(await installs(page)).toHaveLength(1)
  // What there is stays said, and he may try again.
  await dialog.getByText('Update available', { exact: true }).waitFor()
  await dialog.getByText('Version 9.9.9.', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Update now', exact: true }).click()
  await expect.poll(() => installs(page)).toHaveLength(2)
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await dialog.waitFor({ state: 'hidden' })

  // Installed, or no longer offered: the app says so and the button goes.
  waiting = null
  await page.evaluate(() => window.dispatchEvent(new Event('vocorum-update')))
  await button.waitFor({ state: 'detached' })
  waiting = '9.9.9'
})

// Up to 0.2.115 an app calls the row of its menu "Restart to update".
for (const name of ['Restart to update', 'Update now']) check(`an app that says "Choose ${name}" is quoted without it, as the button stands beside the words`, async () => {
  const page = await open(false, undefined, `The update didn't install. Choose ${name} to try again.`)
  await page.getByRole('button', { name: 'Update to version 9.9.9', exact: true }).click()
  await page.getByRole('dialog', { name: 'Vocorum updates', exact: true }).getByText(/^The update didn't install\.?$/).waitFor()
  await page.close()
})

check('an update he cancelled leaves the page as it was, also when the app tries by itself later', async () => {
  const page = await open(true, (p) => p.clock.install(), 'The update was cancelled and stays ready.')
  await page.getByRole('button', { name: 'Update to version 9.9.9', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Vocorum updates', exact: true }), again = dialog.getByRole('button', { name: 'Update now', exact: true })
  const asBefore = async () => {
    await expect.poll(() => again.isEnabled()).toBe(true)
    await dialog.getByText('Update available', { exact: true }).waitFor()
    expect(await page.locator('.error-pill, .error-row').count()).toBe(0)
    expect(await page.getByText(/cancelled|didn.t install/).count()).toBe(0)
  }
  await expect.poll(() => installs(page)).toHaveLength(1)
  await page.clock.runFor(2000)
  await asBefore()
  await page.clock.runFor('07:00')
  await expect.poll(() => installs(page)).toHaveLength(2)
  await asBefore()
  await again.click()
  await expect.poll(() => installs(page)).toHaveLength(3)
  await page.close()
})

check('the key that starts the update, held, starts it once', async () => {
  const page = await open(false)
  const button = page.getByRole('button', { name: 'Update to version 9.9.9', exact: true })
  await button.waitFor()
  await button.focus()
  // Enter held: the dialog opens with the keyboard in it, and the repeats press nothing there.
  await page.keyboard.down('Enter')
  const dialog = page.getByRole('dialog', { name: 'Vocorum updates', exact: true }), again = dialog.getByRole('button', { name: 'Update now', exact: true })
  await dialog.getByText(FAILED, { exact: true }).waitFor()
  await expect.poll(() => again.isEnabled()).toBe(true)
  await again.focus()
  for (let i = 0; i < 8; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(40) }
  await page.keyboard.up('Enter')
  expect(await installs(page)).toHaveLength(1)
  // A new press on it installs.
  await page.keyboard.press('Enter')
  await expect.poll(() => installs(page)).toHaveLength(2)
})

check('with automatic updates on, a waiting update installs after five minutes untouched, never sooner', async () => {
  const page = await open(true, (p) => p.clock.install())
  await page.getByRole('button', { name: 'Update to version 9.9.9', exact: true }).waitFor()
  await page.clock.runFor('04:00')
  await page.keyboard.press('Shift')
  await page.clock.runFor('04:00')
  expect(await installs(page)).toEqual([])
  await page.clock.runFor('02:00')
  await expect.poll(() => installs(page)).toEqual([{ quiet: true }])
})

// The five minutes are counted on the page's monotonic clock, not Date.now: his wall clock
// stepping forward (a time sync) does not install while he is still at the keyboard.
check('with automatic updates on, a wall clock step does not cut the five untouched minutes short', async () => {
  const page = await open(true, (p) => p.clock.install())
  await page.getByRole('button', { name: 'Update to version 9.9.9', exact: true }).waitFor()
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
  await page.getByRole('button', { name: 'Update to version 9.9.9', exact: true }).waitFor()
  await page.clock.runFor('12:00')
  expect(await installs(page)).toEqual([])
})
