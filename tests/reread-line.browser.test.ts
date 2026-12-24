// A phone changes from Wi-Fi to 5G as a chat catches up: the question for the newest messages is lost with the old
// line, and what comes live on the new one stood under a hole until that question was given up, ten seconds on.
import type { Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('phone: connected anew, a chat asks for its newest messages at once, not once the lost question is given up', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour book' })
  const say = async (n: number, from: number) => { const ids: string[] = []; for (let i = from; i < from + n; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill`)).id); return ids }
  const old = await say(20, 0)
  const p = await f.page('phone', {}, { touch: true })
  const lost: Route[] = []
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const list = p.locator('.app > .chat .chat-history')
    await list.locator(`#m-${old.at(-1)}`).waitFor()
    await p.waitForTimeout(500)
    await hub.away()
    const missed = await say(4, 20)
    let first = true
    await p.route(/\/messages\?limit=50$/, (r) => { if (!first) return r.fallback(); first = false; lost.push(r) })
    await hub.back()
    await expect.poll(() => lost.length).toBe(1)
    await hub.away()
    await hub.back()
    const [live] = await say(1, 24)
    await list.locator(`#m-${live}`).waitFor({ timeout: 4000 })
    const there = await list.locator('[id^="m-"]').evaluateAll((all) => all.map((el) => el.id.slice(2)))
    expect(there.slice(-5)).toEqual([...missed, live])
    expect(await list.locator('.history-gap').count()).toBe(0)
  } finally { await Promise.all(lost.map((r) => r.abort().catch(() => {}))); await p.context().close() }
}, 60_000)
