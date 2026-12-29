// He comes back after days in which his agents went on (week-kit.ts): what waited still waits, and he finds where he was.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready } from './fold-kit.ts'
import { DAY, startAway, type Away } from './week-kit.ts'

const DAYS = 9
let w: Away, asked: ThreadChannel, failed: ThreadChannel
beforeAll(async () => {
  if (!ready || !behaviour) return
  w = await startAway(DAYS, { threads: 6 })
  ;[asked, failed] = w.threads as [ThreadChannel, ThreadChannel]
  // He was there until then, every day.
  await w.f.hub.store.db.execute('DELETE FROM days_there')
  for (let n = DAYS; n < DAYS + 20; n++) await w.f.hub.store.db.execute({ sql: 'INSERT INTO days_there (day) VALUES (?)', args: [Math.floor(w.now / DAY) - n] })
  await w.question(asked, 'Which harbour first?')
  await w.fails(failed, 'the night copy ran out of room')
  await w.back()
  await (await w.f.restart())()
}, 240_000)
afterAll(async () => { await w?.stop() })

const phone = async (hash: string) => { const p = await w.f.page('phone', {}, { touch: true }); await w.f.go(p, hash); return p }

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
