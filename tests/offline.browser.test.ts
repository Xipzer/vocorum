// Browser tests cannot reach the internet (keepBrowsersOffline in helpers.ts): an outside address
// fails at once, is named, and fails the test unless declared; a route still answers for one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { expectOutside, takeOutside } from './helpers.ts'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath)
let browser: Browser

beforeAll(async () => {
  if (executablePath) browser = await chromium.launch({ executablePath })
})
afterAll(async () => {
  await browser?.close()
})

check('an outside address fails at once and is named, by name or by number', async () => {
  const page = await browser.newPage()
  const started = Date.now()
  await expect(page.goto('https://example.com/page')).rejects.toThrow(/ERR_PROXY_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/)
  expect(Date.now() - started).toBeLessThan(5_000)
  await page.close()
  const images = await browser.newPage()
  await images.setContent('<img src="https://example.com/a.png"><img src="http://192.0.2.1/b.png">')
  await expect.poll(() => images.evaluate(() => [...document.images].every((i) => i.complete))).toBe(true)
  await images.close()
  expect(takeOutside().sort()).toEqual(['http://192.0.2.1/b.png', 'https://example.com/a.png', 'https://example.com/page'])
})

check('a declared outside address does not fail the test; a route still answers one', async () => {
  expectOutside('https://example.com/')
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('https://example.com/declared').catch(() => {})
  await context.route('https://stub.example/**', (r) => r.fulfill({ contentType: 'text/html', body: 'stubbed' }))
  await page.goto('https://stub.example/page')
  expect(await page.textContent('body')).toBe('stubbed')
  await context.close()
})
