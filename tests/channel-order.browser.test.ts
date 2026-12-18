// A server's channels in Discord's order (film 1 X099): among the channels with no category, and in
// each category, the text channels come first by position, then the voice channels by position.
// The film's server had its two voice channels placed above its first text channel; Discord still
// lists the text channel first. Ours followed the positions alone and put the voice ones on top.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guildId = f.hub.options.config.guildId
  const make = (name: string, type: number, position: number, parentId: string | null = null) => f.hub.twin.simulateChannelCreate({ guildId, name, type, position, parentId })
  // Voice placed above text by position, as on the film's server.
  await make('Lounge call', 2, 0)
  await make('Standup call', 2, 1)
  await make('order-notes', 0, 2)
  await make('Pairing call', 2, 0, f.demo.kimaki.parentId)
  await make('order-plans', 0, 50, f.demo.kimaki.parentId)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Each row's place in the channel list, by the name it starts with (after a text channel's #).
const places = async (p: import('playwright-core').Page) => {
  const rows = await p.locator('.sidebar .channel').evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ''))
  return (n: string) => rows.findIndex((r) => r.replace(/^#/, '').startsWith(n))
}
const inOrder = (at: (n: string) => number) => {
  expect(at('order-notes')).toBeGreaterThanOrEqual(0)
  expect(at('order-notes')).toBeLessThan(at('Lounge call'))
  expect(at('Lounge call')).toBeLessThan(at('Standup call'))
  expect(at('order-plans')).toBeGreaterThanOrEqual(0)
  expect(at('order-plans')).toBeLessThan(at('Pairing call'))
}

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: text channels before voice channels, with no category and in one (as ${mode})`, async () => {
    const p = await f.page('phone', {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      inOrder(await places(p))
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('desktop: the same order', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    inOrder(await places(p))
  } finally { await p.context().close() }
}, 60_000)
