// A menu stays open while the hub stays out of reach (batch390 N1). Each failed try to reconnect
// counted as a new loss of the connection: it raised accessVersion, and every open server menu
// closed (App.tsx closes them when access changes). A page whose events socket keeps failing, as
// WebKit's does in these tests and a phone's does on a bad network, lost its menu every retry.
// Only the drop from online to offline is a change.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function offline(p: Page) {
  let tries = 0
  // Every try at the events socket is refused, as a hub out of reach.
  await p.routeWebSocket('**/client/events', ws => { tries++; ws.close() })
  await rewriteState(p, state => {
    const id = '301'
    const group = { id, guild_id: state.guild!.id, type: 4, parent_id: null, name: 'Bench', last_message_id: null, position: 0 }
    return { ...state, channels: [...state.channels, group] }
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  return () => tries
}

for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!behaviour)(`${theme}: a server menu stays open while the hub stays out of reach`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      const tries = await offline(p)
      await expect.poll(tries, { timeout: 10_000 }).toBeGreaterThan(1)
      await p.locator('.category-name', { hasText: 'Bench' }).click({ button: 'right' })
      const item = p.getByRole('menuitem', { name: 'Mark As Read', exact: true })
      await item.waitFor()
      // Two more tries fail while it is open.
      const before = tries()
      await expect.poll(tries, { timeout: 20_000 }).toBeGreaterThan(before + 1)
      await p.waitForTimeout(200)
      expect(await item.count(), 'the menu is still open').toBe(1)
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 60_000)
}
