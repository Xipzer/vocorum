// The kit's picture viewer (web/src/kit-viewer.ts, served as /kit/v<N>/viewer.js), in a sandboxed
// frame under the Workspace's CSP as the hub serves pages: a dense picture opens on a tap and zooms
// INTO its own pixels by the wheel, a double click or tap, and two fingers; it moves by a drag;
// Escape, a tap beside it and a swipe down close it. Kit v2 on (and so a Briefing); v1 is served
// immutable and stays as it was.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { webkit } from 'playwright-webkit'
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const kitDir = path.join(root, 'web/dist/workspace-kit')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const engine = process.env['KIT_VIEWER_ENGINE'] ?? 'chromium'
const webkitPath = fs.existsSync(path.join(cache, 'webkit-2248/pw_run.sh')) ? path.join(cache, 'webkit-2248/pw_run.sh') : undefined
const ok = Boolean(executablePath) && fs.existsSync(path.join(kitDir, 'manifest.json'))
const check = test.skipIf(!ok)
// As the hub writes it (src/workspace-items.ts): the kit's origin named too, since WebKit does not
// match 'self' from a sandboxed frame's opaque origin.
const CSP = (kits: string) => `default-src 'none'; script-src 'self' 'unsafe-inline' blob: ${kits}; style-src 'self' 'unsafe-inline' ${kits}; img-src 'self' data: blob: ${kits}; font-src 'self' data: ${kits}; connect-src 'none'`
const SANDBOX = 'allow-scripts allow-forms allow-modals'
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain' }

type Message = { jsonrpc: string; id?: string | number; method?: string; params?: Record<string, unknown> }

// The Workspace stand-in: frames the sample, keeps every message the page posts in window.got and
// answers requests as a host would. ?theme= is the theme it reports.
const HOST = (content: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Host</title></head><body style="margin:0">
<iframe id="item" sandbox="${SANDBOX}" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>
<script>
  window.got = []
  const theme = new URLSearchParams(location.search).get('theme') || 'dark'
  const frame = document.getElementById('item')
  frame.src = '${content}/page-' + (new URLSearchParams(location.search).get('v') || 'v1') + '.html'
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

// A page with a dense picture: 2400 px of small numbered text, drawn as a data: URL (pages have no
// network), shown 600 px wide, so at its fit the text cannot be read. And a small icon in a link,
// which is left alone.
const PAGE = (v: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/kit/${v}/kit.css"><script type="module" src="/kit/${v}/kit.js"></script></head>
<body class="vk"><main class="vk-page"><h1>Pictures</h1>
<a href="#x"><img id="icon" alt="icon" width="16" height="16"></a>
<img id="dense" alt="Dense screenshot" style="width:600px;max-width:100%">
<img id="second" alt="Second" style="width:300px">
</main>
<script>
  const c = document.createElement('canvas'); c.width = 2400; c.height = 1600
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 2400, 1600); g.fillStyle = '#000'; g.font = '12px sans-serif'
  for (let y = 14; y < 1600; y += 14) g.fillText('Row ' + y + ' the quick brown fox jumps over the lazy dog 0123456789 '.repeat(4), 4, y)
  document.getElementById('dense').src = c.toDataURL('image/png')
  const d = document.createElement('canvas'); d.width = 16; d.height = 16; document.getElementById('icon').src = d.toDataURL()
  const e = document.createElement('canvas'); e.width = 800; e.height = 600; e.getContext('2d').fillRect(0, 0, 800, 600); document.getElementById('second').src = e.toDataURL()
</script></body></html>`

let hostServer: http.Server, contentServer: http.Server, browser: Browser
let hostOrigin = '', contentOrigin = ''
const served: string[] = []

function contentHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x').pathname
  served.push(url)
  res.setHeader('content-security-policy', CSP(contentOrigin))
  // An opaque-origin page loads module scripts and fonts with CORS, so the content host allows any origin.
  res.setHeader('access-control-allow-origin', '*')
  const page = /^\/page-(v\d+)\.html$/.exec(url)
  if (page) return void res.setHeader('content-type', 'text/html').end(PAGE(page[1]!))
  const file = url.startsWith('/kit/') ? path.join(kitDir, url.slice('/kit/'.length)) : ''
  if (!file || !file.startsWith(kitDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return void res.writeHead(404).end()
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
  // KIT_VIEWER_ENGINE=webkit runs the same in WebKit (the iPhone's engine; no two-finger input there).
  browser = engine === 'webkit' ? ((await webkit.launch({ executablePath: webkitPath })) as unknown as Browser) : await chromium.launch({ executablePath })
})

afterAll(async () => {
  await browser?.close()
  for (const server of [hostServer, contentServer]) await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})


async function open(v: 'v1' | 'v2' | 'v3', phone = false) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 } : { viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${hostOrigin}/host.html?v=${v}`)
  let frame: Frame | undefined
  await expect.poll(() => (frame = page.frames().find((f) => f.url().startsWith(`${contentOrigin}/page-`)))).toBeTruthy()
  await frame!.locator('#dense.vk-zoomable').waitFor()
  return { context, page, frame: frame!, errors }
}
// How the picture is drawn now: its width on screen against its own, and whether it is open.
const drawn = (frame: Frame) => frame.evaluate(() => {
  const img = document.querySelector<HTMLImageElement>('.vk-viewer img')
  if (!img) return null
  const r = img.getBoundingClientRect()
  return { ratio: r.width / img.naturalWidth, scale: r.width / img.offsetWidth, left: r.left, top: r.top, caption: document.querySelector('.vk-viewer-caption')!.textContent }
})
// Two fingers through the browser's own touch input (CDP), as on a phone: apart by `by` px.
async function pinch(page: Page, x: number, y: number, by: number) {
  const cdp = await page.context().newCDPSession(page)
  const at = (d: number) => [{ x: x - 40 - d / 2, y, id: 1 }, { x: x + 40 + d / 2, y, id: 2 }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at((by * i) / 10) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

for (const v of ['v2', 'v3'] as const) {
  check(`kit ${v}, desktop: a dense picture opens on a click, zooms to its own pixels by the wheel and a double click, moves by a drag, closes by Escape and a click beside it`, async () => {
    const { context, frame, page, errors } = await open(v)
    // A picture in a link is not taken over.
    expect(await frame.locator('#icon').evaluate((i) => i.classList.contains('vk-zoomable'))).toBe(false)
    await frame.locator('#dense').click()
    await frame.locator('.vk-viewer').waitFor()
    const fit = (await drawn(frame))!
    expect(fit.scale).toBeCloseTo(1, 2)
    expect(fit.ratio).toBeLessThan(0.6)
    expect(fit.caption).toBe('Dense screenshot (1 of 2)')
    // The wheel zooms about the pointer.
    const box = (await frame.locator('.vk-viewer img').boundingBox())!
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -200)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeGreaterThan(2)
    // As far as its own pixels and beyond, never past twice them, or four times its fit where that is more.
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -400)
    await expect.poll(async () => (await drawn(frame))!.ratio).toBeGreaterThanOrEqual(1)
    const most = (await drawn(frame))!
    expect(Math.min(most.ratio / 2, most.scale / 4)).toBeLessThanOrEqual(1.005)
    // A drag moves it; the click that ends a drag does not close it.
    const before = (await drawn(frame))!
    await page.mouse.move(640, 450)
    await page.mouse.down()
    await page.mouse.move(540, 380, { steps: 5 })
    await page.mouse.up()
    const after = (await drawn(frame))!
    expect(Math.round(after.left - before.left)).toBe(-100)
    expect(await frame.locator('.vk-viewer').count()).toBe(1)
    // A double click: back to the fit; again: its own pixels, at the point clicked.
    await page.mouse.dblclick(640, 450)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeCloseTo(1, 2)
    await page.mouse.dblclick(640, 450)
    await expect.poll(async () => (await drawn(frame))!.ratio).toBeCloseTo(1, 1)
    // Escape closes, focus goes back to the picture; a click beside it closes too.
    await page.keyboard.press('Escape')
    await expect.poll(() => frame.locator('.vk-viewer').count()).toBe(0)
    await frame.locator('#second').click()
    await expect.poll(async () => (await drawn(frame))?.caption).toBe('Second (2 of 2)')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(async () => (await drawn(frame))?.caption).toBe('Dense screenshot (1 of 2)')
    await page.mouse.click(20, 450)
    await expect.poll(() => frame.locator('.vk-viewer').count()).toBe(0)
    expect(errors).toEqual([])
    await context.close()
  })

  // WebKit has no two-finger input to drive here: a tap and a double tap.
  test.skipIf(!ok || engine !== 'webkit')(`kit ${v}, phone in WebKit: a tap opens the picture, a double tap goes to its own pixels and back`, async () => {
    const { context, frame, page, errors } = await open(v, true)
    await frame.locator('#dense').tap()
    await frame.locator('.vk-viewer').waitFor()
    expect((await drawn(frame))!.scale).toBeCloseTo(1, 2)
    await page.touchscreen.tap(195, 422)
    await page.touchscreen.tap(195, 422)
    await expect.poll(async () => (await drawn(frame))!.ratio).toBeCloseTo(1, 1)
    await page.touchscreen.tap(195, 422)
    await page.touchscreen.tap(195, 422)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeCloseTo(1, 2)
    expect(errors).toEqual([])
    await context.close()
  })

  test.skipIf(!ok || engine === 'webkit')(`kit ${v}, phone: two fingers zoom the picture (not the page) to its own pixels, a double tap goes there and back, a swipe down closes`, async () => {
    const { context, frame, page, errors } = await open(v, true)
    await frame.locator('#dense').tap()
    await frame.locator('.vk-viewer').waitFor()
    expect((await drawn(frame))!.scale).toBeCloseTo(1, 2)
    await pinch(page, 195, 422, 300)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeGreaterThan(3)
    // The page itself is not zoomed.
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1)
    // Two more pinches reach its own pixels (here a 2400 px picture fitted to about 360 px).
    await pinch(page, 195, 422, 300)
    await pinch(page, 195, 422, 300)
    await expect.poll(async () => (await drawn(frame))!.ratio).toBeGreaterThanOrEqual(1)
    // A double tap: back to the fit, then to its own pixels.
    await page.touchscreen.tap(195, 422)
    await page.touchscreen.tap(195, 422)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeCloseTo(1, 2)
    await page.waitForTimeout(400)
    await page.touchscreen.tap(195, 422)
    await page.touchscreen.tap(195, 422)
    await expect.poll(async () => (await drawn(frame))!.ratio).toBeCloseTo(1, 1)
    await page.touchscreen.tap(195, 422)
    await page.touchscreen.tap(195, 422)
    await expect.poll(async () => (await drawn(frame))!.scale).toBeCloseTo(1, 2)
    await page.waitForTimeout(400)
    // A short drag that ends where a tap then lands is not a double tap.
    {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 400 }] })
      for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: 400 + i * 10 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.touchscreen.tap(195, 440)
      await page.waitForTimeout(350)
      expect((await drawn(frame))!.scale).toBeCloseTo(1, 2)
    }
    // A swipe down at its fit closes it, a slow one too (v2 is served as it was, with a limit of 0.8 s).
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 300 }] })
    for (let i = 1; i <= 6; i++) {
      if (v !== 'v2') await page.waitForTimeout(160)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: 300 + i * 30 }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => frame.locator('.vk-viewer').count()).toBe(0)
    expect(errors).toEqual([])
    await context.close()
  })
}

check('kit v1 stays as it was: its pictures are not taken over', async () => {
  const v1 = await browser.newContext()
  const page = await v1.newPage()
  await page.goto(`${hostOrigin}/host.html?v=v1`)
  let f: Frame | undefined
  await expect.poll(() => (f = page.frames().find((x) => x.url().startsWith(`${contentOrigin}/page-`)))).toBeTruthy()
  await f!.locator('#dense').waitFor()
  await f!.waitForFunction(() => (window as unknown as { vk?: unknown }).vk)
  expect(await f!.locator('#dense').evaluate((i) => i.classList.contains('vk-zoomable'))).toBe(false)
  await f!.locator('#dense').click()
  expect(await f!.locator('.vk-viewer').count()).toBe(0)
  await v1.close()
})

check("the kit's viewer and its gestures are the app's pinch.ts and kit-viewer.ts with their types taken out", async () => {
  // @ts-expect-error a plain ES module without types
  const { kitShared, FROZEN } = await import('../scripts/kit-shared.mjs')
  for (const [file, text] of Object.entries(kitShared() as Record<string, string>)) expect(fs.readFileSync(file, 'utf8'), file).toBe(text)
  // Published versions are never regenerated: their files stay as they were served.
  for (const [file, sum] of Object.entries(FROZEN as Record<string, string>)) {
    const bytes = fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit', file))
    expect(createHash('sha256').update(bytes).digest('hex'), file).toBe(sum)
  }
})
