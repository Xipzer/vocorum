// A panel opened while the app is still stepping through history (Back reached the entry a jump left
// behind, and the app steps over it) waits for that step to land, then takes its own Back entry: it
// stays open, the next Back closes it and keeps the channel, and the one after changes the channel.
// A Forward onto a left-behind last entry has nowhere to step on to: the next panel takes its Back at once.
// Synthetic channels and mentions on a test hub; the phone opened as the iPhone app, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send(`<@${f.owner}> Garden bed ready`)
  await f.hub.events.flush()
}, 60_000)
afterAll(async () => { await f?.stop() })

const hash = (p: Page) => p.evaluate(() => location.hash)
const layers = (p: Page) => p.evaluate(() => (history.state?.layers ?? []).length)

for (const [name, key, host] of [['the Inbox', 'i', '.inbox-panel'], ['Search', 'f', '.search-panel']] as const) {
  test.skipIf(!ready)(`a phone: ${name} opened as Back steps over a jump's entry stays open and takes its own Back`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const behind = `#/c/${f.demo.website.id}`, here = `#/c/${f.demo.kimaki.id}`
      await f.go(p, behind)
      await p.evaluate(h => { location.hash = h }, here)
      await p.waitForFunction(h => location.hash === h, here)
      await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
      await p.waitForTimeout(400)
      // The Inbox, then a mention in another channel: the jump leaves the Inbox's entry behind.
      await p.keyboard.press('Control+i')
      // A phone's Inbox has no tabs (Discord Notifications, 19 Dec): the mention is a row of its one page.
      await p.locator('.inbox-panel .notif-open', { hasText: 'Garden bed ready' }).first().tap()
      await p.waitForFunction(h => location.hash.startsWith(h), behind)
      await p.locator('.inbox-panel').waitFor({ state: 'detached' })
      await p.waitForTimeout(400)
      // Back reaches that entry; the panel is opened from inside the same history event, before the
      // app's step over it has landed.
      await p.evaluate((key) => addEventListener('popstate', () => {
        if ((history.state?.layers ?? []).length) document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }))
      }, { once: true }), key)
      await p.goBack()
      const panel = p.locator(host).first()
      await panel.waitFor()
      await p.waitForTimeout(600)
      expect(await panel.count()).toBe(1)
      expect(await hash(p)).toBe(here)
      expect(await layers(p)).toBe(1)
      await p.goBack()
      await panel.waitFor({ state: 'detached' })
      expect(await hash(p)).toBe(here)
      await p.goBack()
      await expect.poll(() => hash(p)).toBe(behind)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('a phone: after Forward onto the last, left-behind entry, the next panel takes its own Back at once', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    const here = `#/c/${f.demo.website.id}`
    await f.go(p, here)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    // The Inbox, closed by Back: its entry is left ahead, the last one.
    await p.keyboard.press('Control+i')
    await p.locator('.inbox-panel').waitFor()
    await p.goBack()
    await p.locator('.inbox-panel').waitFor({ state: 'detached' })
    await p.waitForTimeout(400)
    // Forward reaches it with nothing open; the app cannot step on past the last entry.
    await p.goForward()
    await p.waitForTimeout(600)
    expect(await p.locator('.inbox-panel').count()).toBe(0)
    // Search opened now takes its own entry, and one Back closes it.
    await p.keyboard.press('Control+f')
    const panel = p.locator('.search-panel').first()
    await panel.waitFor()
    await p.waitForTimeout(400)
    expect(await layers(p)).toBe(1)
    await p.goBack()
    await panel.waitFor({ state: 'detached', timeout: 3000 })
    expect(await hash(p)).toBe(here)
  } finally { await p.context().close() }
}, 60_000)
