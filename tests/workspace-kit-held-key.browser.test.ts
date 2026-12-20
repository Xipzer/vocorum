// The Workspace kit's own held-key rule (web/workspace-kit/v<N>/kit.js), in every version a page can
// name. A page runs in a sandboxed frame, where the app's rule (web/src/own-press.ts) does not hear
// its keys: a button that sends sent again each time its reply came back while Enter was held, and a
// wired form sent on every repeat of an Enter held in one of its fields, with no look at the send
// already away. One press is one send; typing goes on; a control that says it steps still steps.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Frame, type Page } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const kitDir = path.join(root, 'web/dist/workspace-kit')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(kitDir, 'manifest.json')))
// Every version the build serves (the three in the source when there is no build yet: the cases are then skipped).
const versions = ready ? (JSON.parse(fs.readFileSync(path.join(kitDir, 'manifest.json'), 'utf8')) as { versions: Array<{ version: string }> }).versions.map((v) => v.version) : ['v1', 'v2', 'v3']
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }

// A page on one version of the kit: a button that sends, a form that sends, a control that steps, and a link above a long page.
const PAGE = (version: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Held key</title>
<link rel="stylesheet" href="/kit/${version}/kit.css"><script type="module" src="/kit/${version}/kit.js"></script></head>
<body class="vk"><main class="vk-page vk-stack">
<button class="vk-btn" data-vk-action="go" data-vk-data='{"n":1}'>Go</button>
<form data-vk-action="save" aria-label="Save"><input class="vk-input" name="title" aria-label="Title" value="a"><textarea class="vk-textarea" name="note" aria-label="Note">a</textarea><button class="vk-btn">Save</button></form>
<span role="group" data-vk-key-repeat><button class="vk-btn" id="step" type="button">Next</button></span><output id="steps">0</output>
<a href="#far" id="near">Far down</a><div style="height:9000px"></div><p id="far">Far</p>
<script>document.getElementById('step').addEventListener('click', () => { const o = document.getElementById('steps'); o.textContent = String(Number(o.textContent) + 1) })</script>
</main></body></html>`
// The Workspace stand-in: frames the page, keeps what it posts in window.got and answers as a host
// would, at once, or when window.release() is called while window.hold is set.
const HOST = (content: string, version: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Host</title></head><body style="margin:0">
<iframe id="item" sandbox="allow-scripts allow-forms allow-modals" src="${content}/held-${version}.html" style="width:100%;height:600px;border:0"></iframe>
<script>
  window.got = []; window.hold = false; const waiting = []
  window.release = () => { for (const answer of waiting.splice(0)) answer() }
  const frame = document.getElementById('item')
  addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) return
    const m = event.data
    window.got.push(m)
    if (m.id === undefined || !m.method) return
    const result = m.method === 'ui/initialize' ? { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '0' }, hostCapabilities: {}, hostContext: { theme: 'dark', displayMode: 'inline' } } : {}
    const answer = () => event.source.postMessage({ jsonrpc: '2.0', id: m.id, result }, '*')
    if (window.hold && m.method === 'vocorum/action') waiting.push(answer); else answer()
  })
</script></body></html>`

let hostServer: http.Server, contentServer: http.Server, browser: Browser
let hostOrigin = '', contentOrigin = ''
beforeAll(async () => {
  if (!ready) return
  contentServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x').pathname
    res.setHeader('content-security-policy', CSP)
    res.setHeader('access-control-allow-origin', '*')
    const page = /^\/held-(v\d+)\.html$/.exec(url)
    if (page) return void res.setHeader('content-type', 'text/html').end(PAGE(page[1]!))
    const file = url.startsWith('/kit/') ? path.join(kitDir, url.slice('/kit/'.length)) : ''
    if (!file || !file.startsWith(kitDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return void res.writeHead(404).end()
    res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream')
    fs.createReadStream(file).pipe(res)
  })
  await new Promise<void>((resolve) => contentServer.listen(0, '127.0.0.1', resolve))
  contentOrigin = `http://localhost:${(contentServer.address() as AddressInfo).port}`
  hostServer = http.createServer((req, res) => {
    const host = /^\/host-(v\d+)\.html$/.exec(new URL(req.url ?? '/', 'http://x').pathname)
    if (!host) return void res.writeHead(404).end()
    res.setHeader('content-type', 'text/html').end(HOST(contentOrigin, host[1]!))
  })
  await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
  hostOrigin = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => {
  await browser?.close()
  for (const server of [hostServer, contentServer]) await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})

async function open(version: string) {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1000, height: 700 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  await page.goto(`${hostOrigin}/host-${version}.html`)
  let frame: Frame | undefined
  await expect.poll(() => (frame = page.frames().find((f) => f.url().startsWith(`${contentOrigin}/held-${version}.html`)))).toBeTruthy()
  // The kit is in and has greeted its host.
  await expect.poll(() => page.evaluate(() => (window as unknown as { got: Array<{ method?: string }> }).got.some((m) => m.method === 'ui/notifications/initialized'))).toBe(true)
  return { page, frame: frame!, close: () => context.close() }
}
// The actions the page sent, by name.
const sent = (page: Page) => page.evaluate(() => (window as unknown as { got: Array<{ method?: string; params?: { name?: string } }> }).got.filter((m) => m.method === 'vocorum/action').map((m) => m.params?.name))
// A key held: its first down is the press, the rest are the repeats a held key sends, long enough for replies to come back.
async function hold(page: Page, key: 'Enter' | ' ', repeats = 10) {
  await page.keyboard.down(key)
  for (let i = 0; i < repeats; i++) { await page.waitForTimeout(40); await page.keyboard.down(key) }
  await page.keyboard.up(key)
  await page.waitForTimeout(200)
}

for (const version of versions) {
  test.skipIf(!ready)(`${version}: a held Enter on a button that sends, and in a field of a form that sends, is one send each`, async () => {
    const { page, frame, close } = await open(version)
    try {
      await frame.getByRole('button', { name: 'Go', exact: true }).focus()
      await hold(page, 'Enter')
      expect(await sent(page)).toEqual(['go'])
      // A new press is a new send.
      await page.keyboard.press('Enter')
      await expect.poll(() => sent(page)).toEqual(['go', 'go'])
      await frame.getByRole('textbox', { name: 'Title' }).focus()
      await hold(page, 'Enter')
      expect(await sent(page)).toEqual(['go', 'go', 'save'])
    } finally { await close() }
  }, 60_000)

  test.skipIf(!ready)(`${version}: a form with a send away takes no second one; typing and a control that steps go on under a held key`, async () => {
    const { page, frame, close } = await open(version)
    try {
      // Save pressed twice while the first reply is still away, then once more after it.
      await page.evaluate(() => { (window as unknown as { hold: boolean }).hold = true })
      const save = frame.getByRole('button', { name: 'Save', exact: true })
      await save.click()
      await save.click()
      await page.waitForTimeout(200)
      expect(await sent(page)).toEqual(['save'])
      await page.evaluate(() => { const w = window as unknown as { hold: boolean; release: () => void }; w.hold = false; w.release() })
      await expect.poll(() => save.getAttribute('aria-busy')).toBe(null)
      await save.click()
      await expect.poll(() => sent(page)).toEqual(['save', 'save'])

      const title = frame.getByRole('textbox', { name: 'Title' })
      await title.focus()
      await page.keyboard.press('End')
      await hold(page, ' ', 3)
      expect(await title.inputValue()).toBe('a    ')
      const note = frame.getByRole('textbox', { name: 'Note' })
      await note.focus()
      await page.keyboard.press('End')
      await hold(page, 'Enter', 3)
      expect(await note.inputValue()).toBe('a\n\n\n\n')
      expect(await sent(page)).toEqual(['save', 'save'])
      await frame.getByRole('button', { name: 'Next', exact: true }).focus()
      await hold(page, 'Enter', 3)
      expect(await frame.locator('#steps').innerText()).toBe('4')
    } finally { await close() }
  }, 60_000)

  test.skipIf(!ready)(`${version}: Space held on a link goes on scrolling the page: Space never presses a link`, async () => {
    const { page, frame, close } = await open(version)
    try {
      await frame.locator('#near').focus()
      const y = () => frame.evaluate(() => window.scrollY)
      await page.keyboard.down(' ')
      await page.waitForTimeout(300)
      const first = await y()
      for (let i = 0; i < 10; i++) { await page.waitForTimeout(40); await page.keyboard.down(' ') }
      await page.keyboard.up(' ')
      await page.waitForTimeout(300)
      expect(await y() - first).toBeGreaterThan(200)
      expect(await sent(page)).toEqual([])
    } finally { await close() }
  }, 60_000)
}
