// The browser tells of a new address (hashchange) in a task of its own. Under load that came after his next step: a row
// tapped in the list, Back to the list, and the row's own event closed the list again and threw him into the chat. Here every
// such event is held back for a while, as a busy device does. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const LATE_MS = 700
async function open(size: 'phone' | { width: number; height: number }) {
  const p = await f.page(size, {}, { touch: true, ios: true })
  await p.addInitScript((late) => {
    const again = new WeakSet<Event>()
    window.addEventListener('hashchange', (e) => {
      // The browser's own only, and each once.
      if (!e.isTrusted || again.has(e)) return
      e.stopImmediatePropagation()
      const { oldURL, newURL } = e
      setTimeout(() => {
        (window as any).__late = ((window as any).__late ?? 0) + 1
        const it = new HashChangeEvent('hashchange', { oldURL, newURL })
        again.add(it)
        window.dispatchEvent(it)
      }, late)
    }, true)
  }, LATE_MS)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.message').last().waitFor()
  return p
}
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"], .sidebar a[href="#/c/${id}"]`).first()
const late = (p: Page) => p.evaluate(() => (window as any).__late as number | undefined)

test.skipIf(!behaviour)('a phone: a row, then Back at once: he stays on the list', async () => {
  const p = await open('phone')
  try {
    await p.locator('.chat-header .menu').first().tap()
    const list = () => p.locator('.sidebar').evaluate((el) => el.classList.contains('open'))
    await expect.poll(list).toBe(true)
    await p.waitForTimeout(LATE_MS)
    const was = await late(p)
    await row(p, f.demo.thread.id).tap()
    await expect.poll(list).toBe(false)
    await p.locator('.chat-header .menu').first().tap()
    await expect.poll(list, { message: 'Back is heard' }).toBe(true)
    // The row's own event comes now.
    await expect.poll(() => late(p), { timeout: 3000 }).toBeGreaterThan(was ?? 0)
    await p.waitForTimeout(400)
    expect(await list(), 'the list, after the event').toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad: two rows one after the other, Back and Forward: the last step stands', async () => {
  const p = await open({ width: 1376, height: 1032 })
  try {
    const at = () => p.evaluate(() => location.hash.slice(4)), title = () => p.locator('.app > .chat:not([data-covered]) .chat-title').innerText()
    const { thread, website } = f.demo
    await p.evaluate(([a, b]) => {
      const row = (id: string) => document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"], .sidebar a[href="#/c/${id}"]`)!
      row(a!).click()
      row(b!).click()
    }, [thread.id, website.id])
    await p.waitForTimeout(LATE_MS + 500)
    expect(await at()).toBe(website.id)
    expect(await title()).toContain('website')
    await p.evaluate(() => { history.back() })
    await p.waitForTimeout(100)
    await p.evaluate(() => { history.forward() })
    await p.waitForTimeout(2 * LATE_MS + 500)
    expect(await at()).toBe(website.id)
    expect(await title()).toContain('website')
  } finally { await p.context().close() }
}, 60_000)
