import fs from 'node:fs'
import http from 'node:http'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'

const executablePath = process.env['PLAYWRIGHT_CHROMIUM']

test.skipIf(!executablePath)('after an interrupted shell upgrade the browser can start offline and retire old entries on recovery', async () => {
  const worker = fs.readFileSync(new URL('../web/public/sw.js', import.meta.url))
  let revision = 'one'
  let missing = false, silent = false
  const requests: string[] = []
  const server = http.createServer((req, res) => {
    const path = req.url ?? ''
    if (silent) return
    res.setHeader('cache-control', 'no-store')
    if (path === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(worker)
    if (path === '/') {
      return res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<html><head><link rel="stylesheet" href="/assets/index-${revision}.css"><script type="module" src="/assets/index-${revision}.js"></script></head><body></body></html>`,
      )
    }
    if (path.startsWith('/assets/')) requests.push(path)
    if (path.endsWith('.css')) return res.writeHead(missing ? 503 : 200, { 'content-type': 'text/css' }).end('body { color: green }')
    if (path.startsWith('/assets/') && path.endsWith('.js')) {
      const id = path.split('-')[1]!.split('.')[0]
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(`document.body.textContent=${JSON.stringify(id)}`)
    }
    res.writeHead(200, { 'content-type': 'text/plain' }).end('fixture')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Fixture did not bind')
  const browser = await chromium.launch({ executablePath })
  try {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    const cached = () => page.evaluate(async () => (await (await caches.open('vocorum-shell-v7')).match('/'))?.text())
    await page.goto(`http://127.0.0.1:${address.port}/`)
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
    })
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await page.reload()
    await expect.poll(cached).toContain('index-one.js')
    revision = 'two'
    missing = true
    await page.reload()
    await ctx.setOffline(true)
    await page.reload()
    expect(await page.locator('body').textContent()).toBe('one')
    await ctx.setOffline(false)
    missing = false
    await page.reload()
    await expect.poll(cached).toContain('index-two.js')
    revision = 'three'
    await page.reload()
    await expect.poll(cached).toContain('index-three.js')
    const assets = () => page.evaluate(async () => (await (await caches.open('vocorum-shell-v7')).keys()).map(r => new URL(r.url).pathname))
    await expect.poll(assets).not.toContain('/assets/index-one.js')
    expect(await assets()).toContain('/assets/index-two.js')
    expect(requests.filter(p => p === '/assets/index-three.js')).toHaveLength(1)
    await ctx.setOffline(true)
    await page.reload()
    expect(await page.locator('body').textContent()).toBe('three')
    // Its computer sleeps: nothing refuses, and nothing answers.
    await ctx.setOffline(false)
    silent = true
    await page.reload({ timeout: 9000 })
    expect(await page.locator('body').textContent()).toBe('three')
  } finally {
    await browser.close()
    server.closeAllConnections()
    server.close()
  }
}, 45_000)
