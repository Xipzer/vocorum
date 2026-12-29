// The browser sends the hub's cookie for every page of the same site: a dev server on another port of the same host is one. Only
// the hub's own pages are signed in by it (src/auth.ts). In each engine: FOLD_ENGINE.
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import { chromium, firefox, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { SESSION_COOKIE } from '../src/auth.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { engine, executablePath, firefoxRun, ready, webDir, webkitEnv, webkitRun } from './fold-kit.ts'
import { startTestHub } from './helpers.ts'

// WebKit speaks https here only with GLib's part for it: the system's, or a folder with it named in GIO_EXTRA_MODULES.
const tls = engine !== 'webkit' || Boolean(process.env['GIO_EXTRA_MODULES']) || fs.existsSync('/usr/lib/x86_64-linux-gnu/gio/modules/libgiognutls.so')
const able = ready && tls

let t: Awaited<ReturnType<typeof startTestHub>>, hub: Hub, browser: Browser, page: Page, other: https.Server
let own = '', elsewhere = ''
// What was asked with `?by=…`, and whether that was somebody.
const asked = new Map<string, boolean>()

beforeAll(async () => {
  if (!able) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: ['localhost'], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir })
  await hub.start()
  const { auth } = hub, session = auth.session.bind(auth), anyone = auth.anyone.bind(auth)
  auth.anyone = async (req) => {
    const by = new URL(req.url ?? '/', 'http://x').searchParams.get('by')
    if (by) asked.set(by, session(req) !== null)
    return anyone(req)
  }
  own = `https://localhost:${hub.privateListener!.port}`
  const { key, cert } = hub.privateListener!.files
  other = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>dev</title><p>dev'))
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
  elsewhere = `https://localhost:${(other.address() as net.AddressInfo).port}`
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) as unknown as Browser : engine === 'firefox' ? await firefox.launch({ executablePath: firefoxRun }) : await chromium.launch({ executablePath, args: ['--ignore-certificate-errors'] })
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'allow' })
  const device = await hub.store.createDevice('desk', config.ownerUserId)
  const { token } = await hub.store.createSession(device.id, 600_000)
  await context.addCookies([{ name: SESSION_COOKIE, value: token, url: `${own}/`, secure: true, httpOnly: true, sameSite: 'Strict' }])
  page = await context.newPage()
}, 60_000)
afterAll(async () => {
  await browser?.close()
  other?.close()
  await hub?.stop()
  if (t) fs.rmSync(t.paths.root, { recursive: true, force: true })
})

/** Asks the hub in every way a page has, but the ones that leave the page. */
const ask = (p: Page, hub: string, who: string) => p.evaluate(async ([hub, who]) => {
  const at = (what: string) => `${hub}/client/state?by=${who}-${what}`
  const add = (tag: string, what: string, set: object = {}) => new Promise<void>((done) => {
    const el = Object.assign(document.createElement(tag), set, { src: at(what), onload: () => done(), onerror: () => done() })
    document.body.append(el)
    setTimeout(done, 4000)
  })
  await Promise.all([
    add('img', 'picture'), add('script', 'script'), add('iframe', 'frame'),
    fetch(at('fetch'), { mode: 'no-cors', credentials: 'include' }).catch(() => {}),
    new Promise<void>((done) => { const ws = new WebSocket(`${hub.replace('https', 'wss')}/client/events?by=${who}-socket`); ws.onopen = ws.onerror = ws.onclose = () => done() }),
  ])
}, [hub, who] as const)
const heard = (who: string) => Object.fromEntries([...asked].filter(([by]) => by.startsWith(`${who}-`)).map(([by, somebody]) => [by.slice(who.length + 1), somebody]))

test.skipIf(!able)('its own pages are signed in, whatever they ask with', async () => {
  await page.goto(`${own}/`)
  await page.locator('.app').waitFor()
  await ask(page, own, 'own')
  expect(heard('own')).toEqual({ picture: true, script: true, frame: true, fetch: true, socket: true })
  // Reloaded, and with the app's worker between: as before.
  if (engine === 'chromium') await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
  await page.reload()
  await page.locator('.app').waitFor()
  if (engine === 'chromium') expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await ask(page, own, 'worker')
  expect(heard('worker')).toEqual({ picture: true, script: true, frame: true, fetch: true, socket: true })
}, 60_000)

test.skipIf(!able)('a page on another port of the same host is nobody, though the browser sends the cookie along; a link of it opens the hub', async () => {
  await page.goto(`${elsewhere}/`)
  await ask(page, own, 'dev')
  const there = heard('dev')
  expect(Object.keys(there)).toEqual(expect.arrayContaining(['picture', 'fetch']))
  expect(Object.values(there).some(Boolean), JSON.stringify(there)).toBe(false)
  // A form that is sent, and one that only looks.
  await page.evaluate((to) => { const f = Object.assign(document.createElement('form'), { method: 'post', action: `${to}/client/state?by=dev-form` }); document.body.append(f); f.submit() }, own)
  await expect.poll(() => new URL(page.url()).origin).toBe(own)
  expect(heard('dev')['form'] ?? false).toBe(false)
  await page.goto(`${elsewhere}/`)
  await page.evaluate((to) => { const a = Object.assign(document.createElement('a'), { href: `${to}/client/state?by=dev-link` }); document.body.append(a); a.click() }, own)
  await expect.poll(() => heard('dev')['link']).toBe(true)
  await expect.poll(() => new URL(page.url()).origin).toBe(own)
  await page.waitForLoadState()
  await page.goto(`${own}/`)
  await page.locator('.app').waitFor()
}, 60_000)
