// The parts of the app that only a press opens (web/src/later.tsx): after the first picture, there before the press, and drawn
// as soon as they come where he was faster.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, executablePath, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (executablePath) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

test.skipIf(!executablePath)('they are asked for once the first picture stands, and then all of them come', async () => {
  const p = await f.page('phone')
  // When the first of the app stands in the page.
  await p.addInitScript(() => new MutationObserver((_, watch) => {
    if (!document.querySelector('.sidebar [data-nav], .chat')) return
    watch.disconnect()
    performance.mark('stands')
  }).observe(document, { childList: true, subtree: true }))
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  await expect.poll(() => p.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\/assets\/(?!index-)[\w.-]+\.js$/.test(e.name)).length), { timeout: 20_000 }).toBeGreaterThan(25)
  const [first, stood] = await p.evaluate(() => [Math.min(...performance.getEntriesByType('resource').filter((e) => /\/assets\/(?!index-)[\w.-]+\.js$/.test(e.name)).map((e) => e.startTime)), performance.getEntriesByName('stands')[0]!.startTime])
  expect(first).toBeGreaterThan(stood!)
  await p.context().close()
})

// The rest would have waited for a press each, which finds nothing while the hub is away the next time.
test.skipIf(!executablePath)('where the hub goes away meanwhile, the others come once it is back', async () => {
  const p = await f.page('phone'), hub = await hubGap(f, p, false, { refuse: true }), part = /\/assets\/(?!index-)[\w.-]+\.js$/
  const came = new Set<string>()
  p.on('response', (r) => void (part.test(r.url()) && r.ok() && came.add(r.url())))
  await p.route(part, (route) => (came.size < 5 ? route.continue() : route.abort()))
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  await expect.poll(() => came.size, { timeout: 20_000 }).toBeGreaterThan(4)
  await hub.away()
  await p.waitForTimeout(3000)
  expect(came.size).toBeLessThan(12)
  await p.unroute(part)
  await hub.back()
  await expect.poll(() => came.size, { timeout: 20_000 }).toBeGreaterThan(24)
  await p.context().close()
}, 90_000)

const settings = /\/assets\/Settings-[\w-]+\.js$/
const stands = async (p: Page) => { await f.go(p, `#/c/${f.demo.thread.id}`); await p.locator('.chat-history .message').first().waitFor() }

test.skipIf(!executablePath)('one pressed before it is there opens as it comes', async () => {
  const p = await f.page('desktop')
  let open = () => {}
  const held = new Promise<void>((done) => (open = done))
  await p.route(settings, async (route) => { await held; await route.continue() })
  await stands(p)
  await p.locator('.you-settings').click()
  await p.waitForTimeout(300)
  expect(await p.locator('.settings-layer').count()).toBe(0)
  open()
  await p.locator('.settings-layer').waitFor({ timeout: 10_000 })
  await p.context().close()
})

// The hub was updated in the second before the parts were asked for: it answers with its page in their place.
test.skipIf(!executablePath)('one the hub has no more brings a new page, once and not over and over', async () => {
  const p = await f.page('desktop')
  let loads = 0
  p.on('domcontentloaded', () => loads++)
  await p.route(settings, (route) => route.continue({ url: route.request().url().replace('/Settings-', '/Gone-') }))
  await stands(p)
  const before = loads
  // Not over words that only this page has.
  await p.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'half-a-name', value: 'half a na' })))
  await p.locator('.you-settings').click()
  await p.waitForTimeout(6000)
  expect(loads).toBe(before)
  await p.evaluate(() => document.getElementById('half-a-name')!.remove())
  await expect.poll(() => loads, { timeout: 15_000 }).toBe(before + 1)
  await p.locator('.chat-history .message').first().waitFor()
  await p.locator('.you-settings').click()
  await p.waitForTimeout(6000)
  expect(loads).toBe(before + 1)
  await p.context().close()
}, 90_000)

// What stands before a hub that restarts (Tailscale) answers for it: a page loaded anew would be that answer, and no app.
test.skipIf(!executablePath)('one that does not come while the hub restarts leaves the page as it is', async () => {
  const p = await f.page('desktop')
  let loads = 0
  const restarts = (route: Route) => route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad Gateway' })
  p.on('domcontentloaded', () => loads++)
  await p.route(settings, restarts)
  await stands(p)
  await p.route((url) => url.pathname === '/', restarts)
  const before = loads
  await p.locator('.you-settings').click()
  await p.waitForTimeout(6000)
  expect(loads).toBe(before)
  expect(await p.locator('.chat-history .message').count()).toBeGreaterThan(0)
  await p.context().close()
}, 90_000)

// WebKit asks for it again only from a new page, and with a line that Playwright cut not even from there.
test.skipIf(!executablePath || engine === 'webkit')('one that did not come as the line broke is there once the hub is', async () => {
  const p = await f.page('desktop')
  let broken = true
  await p.route(settings, (route) => (broken ? route.abort('connectionfailed') : route.continue()))
  await stands(p)
  await p.locator('.you-settings').click()
  await p.waitForTimeout(500)
  broken = false
  await expect.poll(async () => {
    if (await p.locator('.settings-layer').count()) return true
    await p.locator('.you-settings').click({ timeout: 500 }).catch(() => {})
    return false
  }, { timeout: 20_000, interval: 500 }).toBe(true)
  await p.context().close()
}, 90_000)
