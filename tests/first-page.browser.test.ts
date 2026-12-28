// The pages the hub draws itself (src/first-page.ts) have the picture of the app's first screens, from the same numbers (src/first-drawing.ts):
// the same devices in the same places, the same signs and the colours of its Dark and its Light.

import http from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { APART_HEADERS, DARK, LIGHT, movedPage, noAccessPage, refusalPage } from '../src/first-page.ts'
import { addPage } from '../src/add-computer-page.ts'
import { enrolPage } from '../src/private-listener.ts'
import { weakInk } from './contrast-kit.ts'
import { behaviour, engine, IOS_USER_AGENT, startFold, type Fold } from './fold-kit.ts'
import { LOGIN } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 120_000)
afterAll(async () => { await f?.stop() })
const check = test.skipIf(!behaviour)

const PHONE = { userAgent: IOS_USER_AGENT.phone, viewport: { width: 440, height: 956 }, hasTouch: true, ...(engine === 'chromium' && { isMobile: true }) }
const SETUP = { appUrl: 'https://studio.example.net:47443', fingerprint: 'AB:CD:12:34', hostsLine: '203.0.113.7 studio.home.arpa', code: 'ABCDEFGHJK', appLink: 'vocorum://pair?c=x' }
const LINES = { unix: `command -v curl >/dev/null && sh install.sh --join 100.64.0.9:47080/${'3f9a07c2'.repeat(8)}`, windows: `powershell -File install.ps1 -Join 100.64.0.9:47080/${'3f9a07c2'.repeat(8)}` }
const AGENTS = { windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', linux: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0' }
const noAccess = noAccessPage(IOS_USER_AGENT.phone), stopped = refusalPage('Nothing answers on port 3000 on the agent machine: the site is stopped', '', '', 'there')
const moved = movedPage('https://a-computer-with-a-long-name.example-network.example.net:47443', 'http://203.0.113.7:47480/')

// Each device from the middle of the V, in widths of its tile, with what is drawn in it.
const devices = (p: Page, tile: string, device: string) => p.evaluate(([tile, device]) => {
  const at = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, wide: r.width } }, v = at(document.querySelector(tile!)!)
  return [...document.querySelectorAll(device!)].map((el) => { const d = at(el.localName === 'g' ? el.querySelector('circle')! : el); return { x: (d.x - v.x) / v.wide, y: (d.y - v.y) / v.wide, sign: el.querySelector('path')!.getAttribute('d') } })
}, [tile, device])

check('the hub’s own pages have the app’s picture, and its Dark or Light as the device is', async () => {
  for (const [scheme, colours] of [['dark', DARK], ['light', LIGHT]] as const) {
    const ctx = await f.browser.newContext({ ...PHONE, colorScheme: scheme, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
    await ctx.addInitScript((theme) => localStorage.setItem('theme', theme), scheme)
    await ctx.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
    const app = await ctx.newPage(), own = await ctx.newPage()
    await app.goto(`${f.origin}/`)
    await app.locator('.first .stage').waitFor()
    await own.setContent(noAccess)
    const drawn = await devices(own, '.picture rect', '.picture g'), wanted = await devices(app, '.v-tile', '.stage-device')
    expect(drawn).toHaveLength(5)
    // This one wears what is the matter with it.
    expect(drawn.slice(0, 4).map((d) => d.sign)).toEqual(wanted.slice(0, 4).map((d) => d.sign))
    for (const [i, d] of drawn.entries()) expect(Math.hypot(d.x - wanted[i]!.x, d.y - wanted[i]!.y), `${scheme}: device ${i}`).toBeLessThan(0.02)
    const inks = (p: Page) => p.evaluate((names) => Object.fromEntries(names.map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim()])), [...Object.keys(colours), 'warn'])
    expect(await inks(own), scheme).toEqual({ ...colours, warn: await app.evaluate(() => { const at = getComputedStyle(document.documentElement); return at.getPropertyValue('--warn-text').trim() }) })
    const { warn: _, ...theirs } = await inks(app)
    // A phone's cards are lit a little more in the app's Light, where they stand on white.
    expect({ ...theirs, group: colours.group, 'group-line': colours['group-line'] }, scheme).toEqual(colours)
    expect(await own.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(await app.evaluate(() => getComputedStyle(document.body).backgroundColor))
    await ctx.close()
  }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('they fit a phone and a computer, and every word on them can be read', async () => {
  for (const colorScheme of ['dark', 'light'] as const) for (const viewport of [PHONE.viewport, { width: 320, height: 568 }, { width: 640, height: 300 }, { width: 768, height: 1024 }, { width: 1280, height: 820 }]) {
    const p = await f.browser.newPage({ viewport, colorScheme })
    for (const [name, html] of [['no access', noAccess], ['a stopped site', stopped], ['a new address', moved], ['setup', enrolPage({ ...SETUP, userAgent: IOS_USER_AGENT.phone })], ['another computer', addPage(LINES, AGENTS.windows).html], ['another computer, asked by a phone', addPage(LINES, IOS_USER_AGENT.phone).html]] as const) {
      await p.setContent(html.replace(/<img[^>]*>/g, ''))
      expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name}, ${colorScheme}, ${viewport.width}`).toBe(0)
      expect((await weakInk(p)).map((w) => `${w.ratio} "${w.what}"`), `${name}, ${colorScheme}, ${viewport.width}`).toEqual([])
    }
    await p.close()
  }
}, 60_000)

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const installers = [{ platform: 'darwin-universal', version: '0.3.0', file: 'Vocorum_0.3.0_universal.dmg', size: 20 * 1_048_576, sha256: 'ab'.repeat(32) }]

check('an iPad, which calls itself a Mac, gets the steps of an iPad; each page has one green button, the first', async () => {
  const green = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.button')].filter((el) => el.checkVisibility() && getComputedStyle(el).backgroundColor === 'rgb(2, 132, 73)').map((el) => el.textContent))
  const shown = async (more: object, setup: Partial<Parameters<typeof enrolPage>[0]>) => {
    const ctx = await f.browser.newContext(more), p = await ctx.newPage()
    await p.setContent(enrolPage({ ...SETUP, installers, ...setup }).replace(/<img[^>]*>/g, ''))
    const words = await p.evaluate(() => document.body.innerText), first = await p.evaluate(() => [...document.querySelectorAll('.button')].find((el) => el.checkVisibility())!.textContent), greens = await green(p)
    expect(greens).toEqual([first])
    await ctx.close()
    return { words, first }
  }
  const pad = await shown({ viewport: { width: 834, height: 1194 }, hasTouch: true, ...(engine === 'chromium' && { isMobile: true }) }, { userAgent: MAC })
  // An app is there only for who built it: its button comes after the steps.
  expect(pad.first).toBe('Download the profile')
  expect(pad.words).toContain('Open in the Vocorum app')
  expect(pad.words).toContain('Certificate Trust Settings')
  expect(pad.words).not.toMatch(/Download for Mac|Keychain Access/)
  const mac = await shown({ viewport: { width: 1280, height: 820 } }, { userAgent: MAC })
  expect(mac.first).toBe('Download for Mac')
  expect(mac.words).toContain('Keychain Access')
  expect(mac.words.match(/Set up this device/g)).toHaveLength(1)
  const p = await f.browser.newPage()
  await p.setContent(moved)
  expect(await green(p)).toEqual(['https://a-computer-with-a-long-name.example-network.example.net:47443'])
  await p.close()
  // With neither the app nor a code, the profile is the first thing to press.
  expect((await shown(PHONE, { userAgent: PHONE.userAgent, appLink: null, code: null })).first).toBe('Download the profile')
}, 60_000)

check('on a computer the picture stays beside the long page; a refusal is whole under its own rules', async () => {
  const p = await f.browser.newPage({ viewport: { width: 1280, height: 820 } }), said: string[] = []
  p.on('console', (m) => said.push(m.text()))
  await p.setContent(enrolPage({ ...SETUP, installers, userAgent: MAC }).replace(/<img[^>]*>/g, ''))
  const at = () => p.evaluate(() => { const r = [...document.querySelectorAll('.picture')].find((el) => el.checkVisibility())!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, scrolled: scrollY } })
  await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  const end = await at()
  expect(end.scrolled).toBeGreaterThan(200)
  expect(end.top).toBeGreaterThan(0)
  expect(end.bottom).toBeLessThan(820)
  said.length = 0
  await p.route('**/refused', (r) => r.fulfill({ status: 403, headers: APART_HEADERS, body: noAccessPage(MAC) }))
  await p.goto('http://refused.example/refused')
  expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).toMatch(/^rgb\((18, 18, 20|243, 243, 244)\)$/)
  expect((await at()).bottom).toBeGreaterThan(200)
  expect(said.filter((s) => /Content.Security.Policy/i.test(s))).toEqual([])
  await p.close()
}, 60_000)

check('another computer gets the line for its own system, and one press copies all of it', async () => {
  const server = http.createServer((req, res) => {
    const { html, policy } = addPage(LINES, req.headers['user-agent'] ?? '')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy }).end(html)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    for (const [name, says] of [['windows', LINES.windows], ['mac', LINES.unix], ['linux', LINES.unix]] as const) {
      const ctx = await f.browser.newContext({ userAgent: AGENTS[name], viewport: { width: 1280, height: 820 }, colorScheme: 'dark' }), p = await ctx.newPage()
      await p.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/add`)
      await p.evaluate(() => { document.addEventListener('copy', () => { (window as unknown as { copied: string }).copied = String(getSelection()) }) })
      await p.getByRole('button', { name: 'Copy the line' }).filter({ visible: true }).click()
      await p.getByRole('button', { name: 'Copied' }).waitFor()
      expect(await p.evaluate(() => (window as unknown as { copied: string }).copied.trim())).toBe(says)
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/add-page-${name}.png` })
      await ctx.close()
    }
  } finally { server.close() }
}, 60_000)
