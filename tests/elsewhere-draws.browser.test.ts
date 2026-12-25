// Agents write in many chats at once, and each message anywhere reaches every page. What does not show it is not drawn:
// neither the window, nor the server rail and the channel list of a server that is unread already.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('messages in a chat that is unread already draw no rail and no list; the first one does', async () => {
  const p = await f.page('desktop')
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Print the postcards' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`.channel-list [data-nav="${thread.id}"]`)
    await row.waitFor()
    const log = () => p.evaluate(() => {
      const { draws, totals } = (window as unknown as { perfLog: () => { draws: Record<string, number>; totals: Record<string, { n: number }> } }).perfLog()
      return { app: draws['app'] ?? 0, rail: draws['server-rail'] ?? 0, list: draws['sidebar'] ?? 0, told: Object.values(totals).reduce((sum, t) => sum + t.n, 0) }
    })
    let n = 0
    const say = async () => {
      const text = `Postcard ${++n} is printed`
      await f.demo.bot.rest.post(`/channels/${thread.id}/messages`, { body: { content: text } })
      await expect.poll(() => p.evaluate((id) => (window as unknown as { perfLog: () => unknown }) && document.querySelector(`.channel-list [data-nav="${id}"]`) !== null, thread.id)).toBe(true)
    }
    const quiet = async () => { let was = await log(); for (;;) { await p.waitForTimeout(400); const now = await log(); if (now.told === was.told) return now; was = now } }
    await quiet()
    await say()
    await expect.poll(() => row.getAttribute('class')).toMatch(/unread/)
    const before = await quiet()
    for (let i = 0; i < 6; i++) await say()
    await expect.poll(async () => (await log()).told).toBeGreaterThan(before.told)
    const after = await quiet()
    expect({ app: after.app - before.app, rail: after.rail - before.rail, list: after.list - before.list }).toEqual({ app: 0, rail: 0, list: 0 })
  } finally { await p.context().close() }
}, 60_000)
