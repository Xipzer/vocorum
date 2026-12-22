// The Inbox keeps its rows while it reads them again, as Discord's does: a reconnect (the events
// socket dropped and back, which reads the inbox again) does not blank the list to "Loading" or
// draw its rows anew, so a hold or a tap on a row lands. Loading shows only while there are none.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // A device's first window reads everything there is: what is sent after it is unread.
  for (const size of ['desktop', 'phone'] as const) {
    const first = await f.page(size)
    await f.go(first, NO_CHAT)
    await first.context().close()
  }
  await f.demo.website.send(`<@${f.owner}> the tide tables are ready.`)
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// A window whose events socket the test can drop; the app connects again and reads its lists again.
async function open(size: 'desktop' | 'phone') {
  const p = await f.page(size)
  const sockets: WebSocketRoute[] = []
  await p.routeWebSocket('**/client/events', (ws) => { ws.connectToServer(); sockets.push(ws) })
  let reads = 0
  p.on('response', (r) => { if (new URL(r.url()).pathname === '/client/inbox') reads++ })
  await f.go(p, NO_CHAT)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .inbox-button').click()
  if (size === 'desktop') await p.locator('.inbox-panel').getByRole('tab', { name: 'Mentions' }).click()
  return { p, sockets, reads: () => reads }
}

// Marks the row's node and records every Loading the Inbox shows from now on.
async function watch(p: Page) {
  const row = p.locator('.inbox-panel').getByText('the tide tables are ready').first()
  await row.waitFor()
  await row.evaluate((el) => {
    el.setAttribute('data-kept', '')
    const w = window as unknown as { loads: number }
    w.loads = 0
    new MutationObserver(() => { if (document.querySelector('[aria-label="Loading inbox"]')) w.loads++ })
      .observe(document.body, { childList: true, subtree: true })
  })
}

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a reconnect reads the Inbox again without blanking or redrawing its rows`, async () => {
    const { p, sockets, reads } = await open(size)
    try {
      await watch(p)
      await expect.poll(() => sockets.length).toBe(1)
      const before = reads()
      await sockets[0]!.close()
      await expect.poll(() => sockets.length, { timeout: 10_000 }).toBe(2)
      await expect.poll(reads, { timeout: 10_000 }).toBeGreaterThan(before)
      await p.waitForTimeout(300)
      expect(await p.evaluate(() => (window as unknown as { loads: number }).loads)).toBe(0)
      expect(await p.locator('[data-kept]').count()).toBe(1)
      expect(await p.locator('.inbox-panel').getByText('the tide tables are ready').count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
}
