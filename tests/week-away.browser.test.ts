// He comes back after days in which his agents went on (week-kit.ts): what waited still waits, and he finds where he was.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready } from './fold-kit.ts'
import { DAY, startAway, type Away } from './week-kit.ts'

const DAYS = 9
let w: Away, asked: ThreadChannel, failed: ThreadChannel, begun: ThreadChannel
beforeAll(async () => {
  if (!ready || !behaviour) return
  w = await startAway(DAYS, { threads: 6 })
  ;[asked, failed] = w.threads as [ThreadChannel, ThreadChannel]
  // He was there until then, every day.
  await w.f.hub.store.db.execute('DELETE FROM days_there')
  for (let n = DAYS; n < DAYS + 20; n++) await w.f.hub.store.db.execute({ sql: 'INSERT INTO days_there (day) VALUES (?)', args: [Math.floor(w.now / DAY) - n] })
  await w.question(asked, 'Which harbour first?')
  await w.fails(failed, 'the night copy ran out of room')
  begun = await w.make(w.rooms[0]!, 'Begun meanwhile')
  for (let i = 0; i < 60; i++) await w.says(begun.id, `Line ${i} of the new one.`)
  await w.back()
  await (await w.f.restart())()
}, 240_000)
afterAll(async () => { await w?.stop() })

const phone = async (hash: string) => { const p = await w.f.page('phone', {}, { touch: true }); await w.f.go(p, hash); return p }
const inView = (p: Page, words: string) => p.locator('.app > .chat .message', { hasText: words }).last().evaluate((el) => { const box = el.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight })

test.skipIf(!behaviour)('what was asked and what failed on the first day of nine still stands under what needs him', async () => {
  const p = await phone('#/channels')
  try {
    await p.locator('button[aria-label^="Agents"]').first().tap()
    await p.locator('.agents-panel').waitFor()
    for (const [tab, words] of [['Waiting', 'Which harbour first?'], ['Failed', 'the night copy ran out of room']] as const) {
      await p.getByRole('tab', { name: tab }).tap()
      await p.locator('.agents-panel', { hasText: words }).waitFor()
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a thread that was begun meanwhile opens at its first message, and is not read by that', async () => {
  const p = await phone(`#/c/${begun.id}`)
  try {
    await p.locator('.app > .chat .new-divider').waitFor()
    await expect.poll(() => inView(p, 'Line 0 of the new one.')).toBe(true)
    await p.waitForTimeout(1500)
    expect((await w.json('/client/state')).read?.[begun.id]).toBe(begun.id)
  } finally { await p.context().close() }
}, 60_000)

// Read before he presses it (next-chats.ts), its rows are drawn from his place on, and his place was above the first of them.
test.skipIf(!behaviour)('it does so too where the device had read it ahead', async () => {
  const p = await phone('#/channels')
  try {
    const ahead = p.waitForResponse((r) => r.url().includes(`/channels/${begun.id}/messages`), { timeout: 40_000 })
    await w.f.go(p, `#/c/${w.threads[5]!.id}`)
    await (await ahead).finished()
    await p.waitForTimeout(500)
    await w.f.go(p, `#/c/${begun.id}`)
    await p.locator('.app > .chat .chat-titles', { hasText: 'Begun meanwhile' }).waitFor()
    await p.locator('.app > .chat .message').first().waitFor()
    await p.waitForTimeout(1500)
    expect(await inView(p, 'Line 0 of the new one.')).toBe(true)
    expect((await w.json('/client/state')).read?.[begun.id]).toBe(begun.id)
  } finally { await p.context().close() }
}, 90_000)
