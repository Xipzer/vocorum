// A machine's card has the room of its numbers from the start, so nothing under it moves when they come.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function dashboard(size: 'desktop' | 'phone', where: 'page' | 'drawer', theme = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme } : {}, { ios: size === 'phone' })
  const machines = ['studio', 'laptop'].map(name => ({ name, online: true, waiting: 0, running: 0, failed: 0 }))
  const go = Promise.withResolvers<void>()
  const pair = { used: 18e9, total: 76e9 }
  await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions: [] } }))
  await p.route('**/client/machines/live', async r => {
    await go.promise
    // The laptop says nothing.
    await r.fulfill({ json: { machines: [{ name: 'studio', cpu: [20, 40], mem: pair, disk: pair, at: Date.now() }] } })
  })
  await f.go(p, where === 'page' ? '#/overview' : `#/c/${f.demo.kimaki.id}`)
  if (where === 'drawer') {
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.machines-button').first().click()
  }
  const card = p.locator(where === 'page' ? '.chat.overview .db-machine' : '.machines-panel .db-machine').first()
  await card.waitFor()
  return { p, card, go: go.resolve }
}
const height = (card: ReturnType<Page['locator']>) => card.evaluate(el => el.getBoundingClientRect().height)

for (const size of ['desktop', 'phone'] as const) for (const where of ['page', 'drawer'] as const) test.skipIf(!behaviour)(`${size}, ${where}: the card is as high before its numbers as with them`, async () => {
  const { p, card, go } = await dashboard(size, where)
  try {
    const before = await height(card)
    go()
    await card.getByRole('meter', { name: 'CPU' }).waitFor()
    expect(await height(card)).toBe(before)
    // The laptop said nothing: it has none, and no dashes that wait for some.
    expect(await p.locator('.db-meter[aria-hidden]').count()).toBe(0)
  } finally { go(); await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const) test.skipIf(!stills)(`stills: before and with its numbers, ${size}, ${theme}`, async () => {
  const { p, card, go } = await dashboard(size, 'page', theme)
  await still(p, `first-numbers-none-${size}-${theme}`)
  go()
  await card.getByRole('meter', { name: 'CPU' }).waitFor()
  await still(p, `first-numbers-here-${size}-${theme}`)
  await p.context().close()
}, 60_000)
