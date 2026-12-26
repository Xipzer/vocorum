// A chat that holds nothing but its start is read again at the greeting and after a lost line: its start stands meanwhile,
// and no outlines of messages come in over it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the start of an empty chat stands from its first answer on, ${size}`, async () => {
  const empty = await f.demo.kimaki.guild.channels.create({ name: `berth-${size}`, type: 0, parent: f.demo.kimaki.parentId })
  const p = await f.page(size)
  let asked = 0
  await p.route(`**/client/channels/${empty.id}/messages?*`, async (r) => { asked++; await new Promise((done) => setTimeout(done, asked > 1 ? 900 : 0)); await r.fallback().catch(() => {}) })
  await p.addInitScript(() => {
    const w = window as unknown as { both: number; started: number }
    w.both = w.started = 0
    const look = () => {
      if (document.querySelector('.app > .chat .channel-start')) {
        w.started++
        if (document.querySelector('.app > .chat .chat-history .skeleton-bar')) w.both++
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await f.go(p, `#/c/${empty.id}`)
  await p.locator('.app > .chat .channel-start').waitFor()
  await p.waitForTimeout(500)
  // The line is lost and comes back: what he may have missed is asked for.
  await p.context().setOffline(true)
  await p.evaluate(() => window.dispatchEvent(new Event('offline')))
  await p.waitForTimeout(300)
  await p.context().setOffline(false)
  await p.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(1)
  await p.waitForTimeout(1200)
  const seen = await p.evaluate(() => { const w = window as unknown as { both: number; started: number }; return { both: w.both, started: w.started > 5 } })
  expect(seen).toEqual({ both: 0, started: true })
  await p.context().close()
}, 60_000)
