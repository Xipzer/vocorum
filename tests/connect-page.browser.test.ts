// The page a link to connect opens (pages/connect.html), as GitHub serves it: at its own address, with nothing else there.
import crypto from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { connectLink } from '../src/connect.ts'
import { CONNECT_PAGE, connectPageLink } from '../src/connect-words.ts'
import { FILE, withSums } from '../scripts/connect-page.ts'
import { engine, executablePath, ready, webkitEnv, webkitRun } from './fold-kit.ts'

const page = fs.readFileSync(FILE, 'utf8')
let b: Browser
beforeAll(async () => { if (ready) b = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) : await chromium.launch({ executablePath: executablePath! })) as Browser }, 60_000)
afterAll(async () => { await b?.close() })
const made = (name: string, ago = 0) => connectLink({ peer: 'ab'.repeat(32), secret: crypto.randomBytes(32).toString('base64url'), madeAt: Date.now() - ago, relay: 'https://relay.example.com/', name })
async function open(address: string, more: object = {}) {
  const c = await b.newContext({ colorScheme: 'dark', viewport: { width: 440, height: 760 }, ...more }), p = await c.newPage(), asked: string[] = [], wrong: string[] = []
  await c.route('**/*', (r) => { asked.push(r.request().url()); return r.request().url().startsWith(CONNECT_PAGE) ? r.fulfill({ contentType: 'text/html; charset=utf-8', body: page }) : r.fulfill({ status: 404, body: '' }) })
  p.on('console', (m) => wrong.push(m.text()))
  p.on('pageerror', (e) => wrong.push(String(e)))
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { (window as any).copied = t } } }))
  await p.goto(address)
  return { p, asked, wrong, title: p.getByRole('heading'), yes: p.getByRole('link', { name: 'Open in Vocorum' }), close: () => c.close() }
}
/** The app comes up over the page. */
const away = `Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`

test('its policy lets in this style and this script alone, and nothing from elsewhere', () => {
  expect(page).toBe(withSums(page))
  expect(page).toContain("content=\"default-src 'none'; ")
  // Every address in it is one to press, or names a kind of drawing.
  expect([...page.matchAll(/https?:\/\/[^"' )]+/g)].map((m) => m[0]).filter((a) => a !== 'http://www.w3.org/2000/svg')).toEqual(['https://github.com/Xipzer/vocorum'])
  expect(page).not.toMatch(/fetch\(|XMLHttp|sendBeacon|WebSocket|Storage|cookie|<iframe|<img/)
})

test.skipIf(!ready)('it says who asks, opens the app, and asks nobody for anything', async () => {
  const link = made('Sam'), at = await open(connectPageLink(link))
  try {
    expect(await at.title.innerText()).toBe('Sam wants to connect')
    expect(await at.yes.getAttribute('href')).toBe(link)
    await at.p.evaluate(() => document.addEventListener('click', (e) => e.preventDefault()))
    const paste = at.p.getByText('Vocorum did not ask you?')
    expect(await paste.isVisible()).toBe(false)
    await at.yes.click()
    // An old app says nothing, and no page is told: what helps then comes after the press.
    await paste.waitFor()
    await at.p.getByRole('button', { name: 'Copy Link' }).click()
    expect(await at.p.evaluate(() => (window as any).copied)).toBe(link)
    // Once the app has come up the letters leave the address, and the page stays as it is.
    expect(await at.p.evaluate(() => location.hash.length)).toBeGreaterThan(90)
    await at.p.evaluate(away)
    expect([at.p.url(), await at.p.title()]).toEqual([CONNECT_PAGE, 'Connect in Vocorum'])
    expect(await at.title.innerText()).toBe('Sam wants to connect')
    expect(await at.p.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length, JSON.stringify(history.state)])).toEqual(['', 0, 0, 'null'])
    expect(at.asked.filter((a) => !a.startsWith(CONNECT_PAGE))).toEqual([])
    expect(at.wrong).toEqual([])
  } finally { await at.close() }
})

test.skipIf(!ready)('looked at in another tab first it keeps what it was opened with', async () => {
  const link = made('Sam'), at = await open(connectPageLink(link))
  try { await at.p.evaluate(away); expect(at.p.url()).toBe(connectPageLink(link)) } finally { await at.close() }
})

test.skipIf(!ready)('a link that is over, cut or missing says what to do, and another one in the same tab counts', async () => {
  const at = await open(connectPageLink(made('Sam', 25 * 3_600_000)))
  const go = (hash: string) => at.p.evaluate((h) => { location.hash = h }, hash), letters = made('Robin').slice('vocorum://connect/'.length)
  try {
    expect(await at.title.innerText()).toBe('This link has expired')
    expect(at.p.url()).toBe(CONNECT_PAGE)
    for (const [hash, says] of [[letters.slice(0, 95), 'This link is not whole'], [letters, 'Robin wants to connect'], ['x', 'This link is not whole'], [`${letters}&from=mail`, 'Robin wants to connect']] as const) {
      await go(hash)
      await expect.poll(() => at.title.innerText()).toBe(says)
      expect(await at.yes.count()).toBe(says.startsWith('Robin') ? 1 : 0)
    }
    await at.p.goto('about:blank'); await at.p.goto(CONNECT_PAGE)
    expect(await at.title.innerText()).toBe('Connect in Vocorum')
    expect(await at.p.getByText('Open this page again from the link in your message.').isVisible()).toBe(true)
  } finally { await at.close() }
})

test.skipIf(!ready).each([['<img src=x onerror=alert(1)>', 'img src=x onerror=alert(1) wants to connect'], ['Sam\u202Eevil\n\u0000 ', 'Samevil wants to connect'], ['李雷', '李雷 wants to connect'], ['', 'Somebody wants to connect']])('a name is only a name: %j', async (name, says) => {
  const at = await open(connectPageLink(made(name)))
  try { expect(await at.title.innerText()).toBe(says); expect(await at.p.locator('img').count()).toBe(0) } finally { await at.close() }
})

test.skipIf(!ready)('it fits a small phone, a phone on its side and a computer, and the words fit the hand', async () => {
  for (const [width, height, touch] of [[320, 568, true], [844, 390, true], [1280, 720, false]] as const) {
    const at = await open(connectPageLink(made('Sam')), { viewport: { width, height }, hasTouch: touch, isMobile: false })
    try {
      expect(await at.p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
      expect(await at.p.locator('.button:visible').evaluateAll((all) => all.map((e) => (e as HTMLElement).offsetHeight))).toEqual([40, 40])
      if (process.env['HUB_SCREENSHOTS']) await at.p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/page-${width}.png` })
    } finally { await at.close() }
  }
})
