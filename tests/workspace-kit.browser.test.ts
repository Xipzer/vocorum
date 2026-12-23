// The Workspace starter kit (web/workspace-kit), as the built dist serves it: the sample page in a
// sandboxed iframe without allow-same-origin, on a content host with the Workspace's CSP, inside a
// stand-in host page that answers the bridge. Checks that nothing breaks the CSP, nothing is
// fetched beyond /kit/v1, the table sorts, both charts draw, the bridge posts the expected
// messages, and the kit's colours are the app's tokens (dark, or OG when the host says so).
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const kitDir = path.join(root, 'web/dist/workspace-kit')
const samplePath = path.join(root, 'web/workspace-kit/sample.html')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(kitDir, 'manifest.json')))
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"
const SANDBOX = 'allow-scripts allow-forms allow-modals'
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain' }

type Message = { jsonrpc: string; id?: string | number; method?: string; params?: Record<string, unknown> }

// The Workspace stand-in: frames the sample, keeps every message the page posts in window.got and
// answers requests as a host would. ?theme= is the theme it reports.
const HOST = (content: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Host</title></head><body style="margin:0">
<iframe id="item" sandbox="${SANDBOX}" src="${content}/sample.html" style="width:100%;height:2200px;border:0"></iframe>
<script>
  window.got = []
  const theme = new URLSearchParams(location.search).get('theme') || 'dark'
  const frame = document.getElementById('item')
  addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) return
    const m = event.data
    window.got.push(m)
    if (m.id === undefined || !m.method) return
    const result = m.method === 'ui/initialize'
      ? { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '0' }, hostCapabilities: {}, hostContext: { theme, displayMode: 'inline' } }
      : {}
    event.source.postMessage({ jsonrpc: '2.0', id: m.id, result }, '*')
  })
</script></body></html>`

let hostServer: http.Server, contentServer: http.Server, browser: Browser
let hostOrigin = '', contentOrigin = ''
const served: string[] = []

function contentHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x').pathname
  served.push(url)
  res.setHeader('content-security-policy', CSP)
  // An opaque-origin page loads module scripts and fonts with CORS, so the content host allows any origin.
  res.setHeader('access-control-allow-origin', '*')
  const file = url === '/sample.html' ? samplePath : url.startsWith('/kit/') ? path.join(kitDir, url.slice('/kit/'.length)) : ''
  if (!file || !file.startsWith(url === '/sample.html' ? samplePath : kitDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return void res.writeHead(404).end()
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream')
  fs.createReadStream(file).pipe(res)
}

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(kitDir, 'manifest.json'))) return
  contentServer = http.createServer(contentHandler)
  await new Promise<void>((resolve) => contentServer.listen(0, '127.0.0.1', resolve))
  contentOrigin = `http://localhost:${(contentServer.address() as AddressInfo).port}`
  hostServer = http.createServer((req, res) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/host.html') return void res.writeHead(404).end()
    res.setHeader('content-type', 'text/html').end(HOST(contentOrigin))
  })
  await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
  hostOrigin = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`
  browser = await chromium.launch({ executablePath })
})

afterAll(async () => {
  await browser?.close()
  for (const server of [hostServer, contentServer]) await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

type Watch = { requests: string[]; console: string[]; errors: string[] }

async function newContext(colorScheme: 'light' | 'dark', viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ colorScheme, viewport, serviceWorkers: 'block' })
  // In every frame: keep CSP violations the page reports, for the test to read.
  await context.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { cspViolations: string[] }).cspViolations = seen
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.effectiveDirective} ${event.blockedURI}`))
  })
  return context
}

function watch(page: Page): Watch {
  const seen: Watch = { requests: [], console: [], errors: [] }
  page.on('request', (request) => seen.requests.push(request.url()))
  page.on('console', (message) => seen.console.push(`${message.type()}: ${message.text()}`))
  page.on('pageerror', (error) => seen.errors.push(String(error)))
  return seen
}

async function openHosted(context: BrowserContext, theme = 'dark', applied = theme) {
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const seen = watch(page)
  await page.goto(`${hostOrigin}/host.html?theme=${theme}`)
  let frame: Frame | undefined
  await expect.poll(() => (frame = page.frames().find((f) => f.url().startsWith(`${contentOrigin}/sample.html`)))).toBeTruthy()
  await frame!.locator('#bars svg').waitFor()
  await expect.poll(() => frame!.evaluate(() => document.documentElement.dataset['theme'] ?? '')).toBe(applied)
  return { page, frame: frame!, seen }
}

const got = (page: Page) => page.evaluate(() => (window as unknown as { got: Message[] }).got)
const firstColumn = (frame: Frame) => frame.locator('#runs tbody tr td:first-child').allInnerTexts()

check('the sample runs in a sandboxed iframe under the content CSP: no violations, nothing fetched beyond /kit/v1', async () => {
  // The system asks for light; the kit ignores it (the app has no light theme).
  const context = await newContext('light')
  const { page, frame, seen } = await openHosted(context)

  // Sandboxed without allow-same-origin: an opaque origin with no cookies or storage.
  expect(await frame.evaluate(() => window.origin)).toBe('null')
  expect(await frame.evaluate(() => { try { return typeof localStorage.length } catch { return 'blocked' } })).toBe('blocked')

  // The bundled font, not a system face.
  expect(await frame.evaluate(async () => { await document.fonts.ready; return document.fonts.check('15px "Inter Variable"') && [...document.fonts].some((face) => face.family.includes('Inter Variable') && face.status === 'loaded') })).toBe(true)

  await page.waitForLoadState('networkidle')
  expect(seen.errors).toEqual([])
  expect(await frame.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations)).toEqual([])
  expect(seen.console.filter((line) => /Content Security Policy|Refused to/i.test(line))).toEqual([])
  const outside = seen.requests.filter((url) => url !== `${hostOrigin}/host.html?theme=dark` && url !== `${contentOrigin}/sample.html` && !url.startsWith(`${contentOrigin}/kit/v1/`))
  expect(outside).toEqual([])
  expect(seen.requests).toEqual(expect.arrayContaining([`${contentOrigin}/kit/v1/kit.css`, `${contentOrigin}/kit/v1/kit.js`, `${contentOrigin}/kit/v1/fonts/inter-latin-wght.woff2`]))
  expect(served.filter((url) => url !== '/sample.html' && !url.startsWith('/kit/v1/'))).toEqual([])

  // The CSP is really there: the page may not fetch, even from its own host.
  await frame.evaluate(() => fetch('/kit/v1/kit.css').catch(() => null))
  await expect.poll(() => frame.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations)).toEqual([expect.stringMatching(/^connect-src /)])
  await context.close()
})

check('a sortable table sorts on a header click: numbers by value, words by name, both ways', async () => {
  const context = await newContext('dark')
  const { frame } = await openHosted(context)
  expect(await firstColumn(frame)).toEqual(['hub', 'web', 'bot', 'desktop', 'api', 'docs'])

  const duration = frame.getByRole('button', { name: 'Duration (s)', exact: true })
  await duration.click()
  // A number column starts with the largest; "1,204" is a number.
  expect(await firstColumn(frame)).toEqual(['desktop', 'bot', 'api', 'hub', 'web', 'docs'])
  expect(await frame.locator('#runs th').nth(3).getAttribute('aria-sort')).toBe('descending')
  await duration.click()
  expect(await firstColumn(frame)).toEqual(['docs', 'web', 'hub', 'api', 'bot', 'desktop'])
  expect(await frame.locator('#runs th').nth(3).getAttribute('aria-sort')).toBe('ascending')

  await frame.getByRole('button', { name: 'Service', exact: true }).click()
  expect(await firstColumn(frame)).toEqual(['api', 'bot', 'desktop', 'docs', 'hub', 'web'])
  expect(await frame.locator('#runs th[aria-sort]').count()).toBe(1)
  // Number cells sit right, in tabular figures.
  expect(await frame.locator('#runs td.vk-num').first().evaluate((cell) => [getComputedStyle(cell).textAlign, getComputedStyle(cell).fontVariantNumeric])).toEqual(['right', 'tabular-nums'])
  await context.close()
})

check('both charts draw in the theme colours and show a tooltip on hover', async () => {
  const context = await newContext('dark')
  const { frame } = await openHosted(context)

  // Bars: 7 days x 2 series, in series 1 and 2's colours, with a legend.
  const bars = frame.locator('#bars rect.vk-chart-bar')
  await expect.poll(() => bars.count()).toBe(14)
  const fills = await bars.evaluateAll((rects) => [...new Set(rects.map((rect) => getComputedStyle(rect).fill))])
  expect(fills).toEqual(['rgb(0, 210, 255)', 'rgb(255, 46, 136)'])
  expect(await frame.locator('#bars .vk-chart-legend').innerText()).toMatch(/Passed\s+Failed/)
  for (const height of await bars.evaluateAll((rects) => rects.map((r) => (r as SVGRectElement).getBBox().height))) expect(height).toBeGreaterThan(0)
  expect(await frame.locator('#bars text.vk-chart-axis').allTextContents()).toEqual(expect.arrayContaining(['0', 'Mon', 'Sun']))

  // Hover over Thursday's group: the tooltip names the day and both values.
  const box = (await frame.locator('#bars svg').boundingBox())!
  const thursday = (await bars.nth(3).boundingBox())!
  await frame.page().mouse.move(thursday.x + thursday.width / 2, box.y + box.height / 2)
  const barTip = frame.locator('#bars .vk-chart-tip')
  await barTip.waitFor()
  expect(await barTip.innerText()).toMatch(/^Thu\s+Passed\s+14\s+Failed\s+1$/)

  // Lines: two paths through seven points each.
  const lines = frame.locator('#lines path.vk-chart-line')
  expect(await lines.count()).toBe(2)
  for (const d of await lines.evaluateAll((paths) => paths.map((p) => p.getAttribute('d') ?? ''))) expect(d.match(/[ML]/g)).toHaveLength(7)
  expect(await lines.evaluateAll((paths) => paths.map((p) => [getComputedStyle(p).stroke, getComputedStyle(p).fill]))).toEqual([['rgb(0, 210, 255)', 'none'], ['rgb(255, 46, 136)', 'none']])
  expect(await frame.locator('#lines circle.vk-chart-point').count()).toBe(14)
  const lineBox = (await frame.locator('#lines svg').boundingBox())!
  const last = (await frame.locator('#lines circle.vk-chart-point').nth(6).boundingBox())!
  await frame.page().mouse.move(last.x + last.width / 2, lineBox.y + lineBox.height / 2)
  const lineTip = frame.locator('#lines .vk-chart-tip')
  await lineTip.waitFor()
  expect(await lineTip.innerText()).toMatch(/^Sun\s+Median\s+4\.2\s+Slowest\s+9$/)
  // The tooltip stays inside the chart.
  const tip = (await lineTip.boundingBox())!
  expect(tip.x).toBeGreaterThanOrEqual(lineBox.x - 1)
  expect(tip.x + tip.width).toBeLessThanOrEqual(lineBox.x + lineBox.width + 1)
  await context.close()
})

check('the bridge posts the handshake, actions and messages to the parent, and does nothing without one', async () => {
  const context = await newContext('dark')
  const { page, frame } = await openHosted(context)
  await expect.poll(async () => (await got(page)).map((m) => m.method)).toEqual(['ui/initialize', 'ui/notifications/initialized'])
  const [init] = await got(page)
  expect(init).toMatchObject({ jsonrpc: '2.0', method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'Deploy dashboard' } } })

  await frame.getByRole('button', { name: 'Deploy main', exact: true }).click()
  await frame.getByRole('button', { name: 'Ask about the slow deploy', exact: true }).click()
  await frame.getByRole('textbox', { name: 'Branch' }).fill('fix/uploads')
  await frame.getByRole('combobox', { name: 'Service' }).selectOption('web')
  await frame.getByRole('radio', { name: 'Tonight, 02:00' }).check()
  await frame.getByRole('textbox', { name: 'Note' }).fill('Retry the upload fix')
  await frame.getByRole('checkbox', { name: 'Run migrations first' }).check()
  await frame.getByRole('button', { name: 'Schedule', exact: true }).click()
  await frame.getByRole('button', { name: 'Roll back', exact: true }).click()

  await expect.poll(async () => (await got(page)).slice(2).map(({ method, params }) => ({ method, params }))).toEqual([
    { method: 'vocorum/action', params: { name: 'deploy', data: { branch: 'main' } } },
    { method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: 'Why did the 14:20 deploy take 9 minutes?' }] } },
    { method: 'vocorum/action', params: { name: 'schedule', data: { branch: 'fix/uploads', service: 'web', when: 'tonight', note: 'Retry the upload fix', migrate: 'yes' } } },
    { method: 'vocorum/action', params: { name: 'rollback', data: { to: 'previous' } } },
  ])
  // Every request is JSON-RPC with its own id, and the page heard each answer.
  const ids = (await got(page)).filter((m) => m.id !== undefined).map((m) => m.id)
  expect(new Set(ids).size).toBe(ids.length)
  await expect.poll(() => frame.locator('#result').innerText()).toBe('Sent to the agent.')

  // Over 2 KB of data is refused in the page and never posted.
  const before = (await got(page)).length
  expect(await frame.evaluate(() => (window as unknown as { vk: { send(n: string, d: unknown): Promise<unknown> } }).vk.send('big', { text: 'x'.repeat(3000) }))).toEqual({ ok: false, error: 'The data is over 2 KB.' })
  expect((await got(page)).length).toBe(before)
  await context.close()

  // Opened on its own, with no Workspace around it: the buttons answer "nobody listening", nothing throws.
  const alone = await newContext('dark')
  const page2 = await alone.newPage()
  const seen = watch(page2)
  await page2.goto(`${contentOrigin}/sample.html`)
  await page2.locator('#bars svg').waitFor()
  await page2.getByRole('button', { name: 'Deploy main', exact: true }).click()
  await expect.poll(() => page2.locator('#result').innerText()).toBe('No Workspace is listening.')
  expect(await page2.evaluate(() => (window as unknown as { vk: { message(t: string): Promise<unknown> } }).vk.message('hello'))).toEqual({ ok: false, error: 'No Workspace is listening.' })
  expect(seen.errors).toEqual([])
  await alone.close()
})

// The custom properties a CSS block sets, with var() references resolved against `base`.
function tokens(css: string, selector: string, base: Record<string, string> = {}): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block`)
  const block = css.slice(start, css.indexOf('\n}', start))
  const own = Object.fromEntries([...block.matchAll(/^\s*--([a-z0-9-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!.trim()]))
  const all = { ...base, ...own }
  const resolve = (value: string): string => value.replace(/var\(--([a-z0-9-]+)\)/g, (_, name: string) => resolve(all[name] ?? ''))
  return Object.fromEntries(Object.entries(all).map(([name, value]) => [name, resolve(value)]))
}

// What the sample's v1 shares with the app. Not its shadow: v1 keeps the one it was served with (v3's: themes.test.ts).
const SHARED = ['bg-0', 'bg-1', 'bg-2', 'bg-3', 'bg-4', 'fill-hover', 'fill-selected', 'fill-press', 'line', 'line-strong', 'line-card', 'line-raised', 'text-strong', 'text', 'text-muted', 'text-faint', 'text-quiet', 'pink', 'cyan', 'accent', 'accent-rgb', 'accent-ink', 'link', 'ok', 'warn', 'danger', 'danger-text', 'success-button', 'button-ring', 'r-inline', 'r-control', 'r-card', 'r-float']
const normal = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase()
const kitValues = (frame: Frame) => frame.evaluate((names) => Object.fromEntries(names.map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(`--vk-${name}`)])), SHARED)

check("the kit's colours are the app's tokens: dark by default and for any other ask, OG when the host says so, never the system's light", async () => {
  const app = tokens(fs.readFileSync(path.join(root, 'web/src/styles/01-tokens-base.css'), 'utf8'), ':root')
  const og = tokens(fs.readFileSync(path.join(root, 'web/src/theme-discord-dark.css'), 'utf8'), ":root[data-theme='dark']", app)
  for (const name of SHARED) expect(app[name], name).toBeTruthy()

  // The system asks for light throughout; the kit has no light scheme and ignores it.
  const context = await newContext('light')
  for (const theme of ['dark', 'light']) {
    const hosted = await openHosted(context, theme, 'dark')
    const values = await kitValues(hosted.frame)
    for (const name of SHARED) expect(normal(values[name]!), `--vk-${name} (host says ${theme})`).toBe(normal(app[name]!))
    // The page itself takes them: its background and text are the app's chat surface and text.
    expect(await hosted.frame.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color])).toEqual(['rgb(13, 13, 16)', 'rgb(227, 227, 233)'])
  }

  const ogPage = await openHosted(context, 'og')
  const ogValues = await kitValues(ogPage.frame)
  for (const name of SHARED) expect(normal(ogValues[name]!), `--vk-${name} (OG)`).toBe(normal(og[name]!))
  await context.close()

  // No host: dark, whatever the system prefers.
  for (const scheme of ['dark', 'light'] as const) {
    const ctx = await newContext(scheme)
    const page = await ctx.newPage()
    await page.goto(`${contentOrigin}/sample.html`)
    await page.locator('#bars svg').waitFor()
    const values = await kitValues(page.mainFrame())
    for (const name of SHARED) expect(normal(values[name]!), `--vk-${name} (no host, system ${scheme})`).toBe(normal(app[name]!))
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark')
    await ctx.close()
  }
})

check('the manifest names every version and file the build put in dist, with their sha256', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(kitDir, 'manifest.json'), 'utf8')) as { latest: string; versions: Array<{ version: string; files: Array<{ path: string; bytes: number; sha256: string }> }> }
  expect(manifest.latest).toBe(manifest.versions.at(-1)!.version)
  expect(manifest.versions.map((v) => v.version)).toEqual(fs.readdirSync(kitDir).filter((name) => /^v\d+$/.test(name)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))))
  const v1 = manifest.versions.find((v) => v.version === 'v1')!
  expect(v1.files.map((f) => f.path)).toEqual(expect.arrayContaining(['kit.css', 'kit.js', 'fonts/inter-latin-wght.woff2', 'fonts/LICENSE-Inter.txt']))
  for (const { version, files } of manifest.versions) {
    for (const file of files) {
      const data = fs.readFileSync(path.join(kitDir, version, file.path))
      expect([data.length, crypto.createHash('sha256').update(data).digest('hex')], file.path).toEqual([file.bytes, file.sha256])
    }
  }
})

// Pictures of the sample for review, when asked for: WSKIT_SHOTS=<folder>.
test.skipIf(!process.env['WSKIT_SHOTS'] || !executablePath)('screenshots of the sample at 1440 and 390', async () => {
  const dir = process.env['WSKIT_SHOTS']!
  fs.mkdirSync(dir, { recursive: true })
  for (const width of [1440, 390]) {
    const context = await newContext('dark', { width, height: 900 })
    const page = await context.newPage()
    await page.goto(`${contentOrigin}/sample.html`)
    await page.locator('#lines svg').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: path.join(dir, `sample-${width}.png`), fullPage: true })
    await context.close()
  }
})
