// What a browser makes of the kit's cache rule: a page kept as /w/ pages are (immutable), naming a
// kit file on the hub. A fix made inside that version draws at the second open after it (the
// first draws the kept copy and asks behind it), and with the hub away the kept kit still draws.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { startTestHub } from './helpers.ts'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath)

let t: Awaited<ReturnType<typeof startTestHub>>
let pages: http.Server, browser: Browser, page: Page
let kitFile = '', pageUrl = ''
const write = (word: string) => fs.writeFileSync(kitFile, `document.title = ${JSON.stringify(word)}\n`)

beforeAll(async () => {
  if (!executablePath) return
  t = await startTestHub()
  const kit = path.join(t.paths.root, 'web', 'workspace-kit')
  fs.mkdirSync(path.join(kit, 'v1'), { recursive: true })
  fs.writeFileSync(path.join(kit, 'manifest.json'), JSON.stringify({ latest: 'v1', versions: [{ version: 'v1', files: [{ path: 'kit.js' }] }] }))
  kitFile = path.join(kit, 'v1', 'kit.js')
  write('before the fix')
  const hub = t.origin()
  pages = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'private, max-age=31536000, immutable' })
    res.end(`<!doctype html><title>no kit</title><script src="${hub}/kit/v1/kit.js"></script>`)
  })
  await new Promise<void>((resolve) => pages.listen(0, '127.0.0.1', resolve))
  pageUrl = `http://127.0.0.1:${(pages.address() as AddressInfo).port}/page.html`
  browser = await chromium.launch({ executablePath })
  const context = await browser.newContext()
  await context.setExtraHTTPHeaders({ 'tailscale-user-login': 'owner@example.com' })
  page = await context.newPage()
}, 60_000)

afterAll(async () => {
  await browser?.close()
  pages?.close()
  await t?.cleanup()
})

// An open of the page, and a moment for what the browser asks behind it.
async function open() {
  await page.goto(pageUrl, { waitUntil: 'load' })
  const title = await page.title()
  await page.waitForTimeout(400)
  return title
}

check('a fix inside a kit version draws at the second open, and the kept kit draws with the hub away', async () => {
  expect(await open()).toBe('before the fix')
  expect(await open()).toBe('before the fix')
  write('after the fix')
  // The first open draws the kept copy and fetches the fix behind it; the second draws the fix.
  expect(await open()).toBe('before the fix')
  expect(await open()).toBe('after the fix')
  await t.hub.stop()
  expect(await open()).toBe('after the fix')
})
