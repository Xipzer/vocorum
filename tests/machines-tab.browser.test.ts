// Machines opens on the tab he chose last, also after the app was started anew: he opens it for the same one again and
// again, and pressed it each time.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`Machines opens on his last tab, ${size}`, async () => {
  const p = await f.page(size, {}, { touch: size === 'phone' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const open = async (on: Page) => {
    if (size === 'phone' && !(await on.locator('.sidebar.open').count())) { await on.getByRole('button', { name: 'Channels' }).first().tap(); await on.locator('.sidebar.open .user-panel').waitFor() }
    await on.locator('.machines-button:visible').first().click()
    await on.getByRole('tablist', { name: 'Machines' }).waitFor()
    return on.getByRole('tab', { selected: true }).first().textContent()
  }
  expect(await open(p)).toMatch(/^Stats/)
  await p.getByRole('tab', { name: 'Usage' }).click()
  await p.getByRole('tab', { name: 'Usage', selected: true }).waitFor()
  await p.reload()
  await p.locator('.app > .chat .message').first().waitFor({ state: 'attached' })
  expect(await open(p)).toBe('Usage')
  await p.context().close()
}, 60_000)
