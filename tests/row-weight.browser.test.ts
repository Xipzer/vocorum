// The side list stands on the page whole, hundreds of rows of it: what one row keeps is kept hundreds of times, and each
// of its listeners is asked at every event of the hub. A row asks only for what is about its own thread.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// React's own record of a part: its hooks, one after the other.
const HOOKS = (row: Element) => {
  type Fibre = { type: unknown; return: Fibre | null; memoizedState: { next: unknown } | null }
  const key = Object.keys(row).find((k) => k.startsWith('__reactFiber$'))!
  let part = (row as unknown as Record<string, Fibre | null>)[key] ?? null
  while (part && typeof part.type === 'string') part = part.return
  let n = 0
  for (let hook = part?.memoizedState ?? null; hook; hook = hook.next as typeof hook) n++
  return n
}

test.skipIf(!behaviour)('a row of the side list keeps little', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const thread = p.locator(`.channel-list [data-thread-row][data-nav="${f.demo.thread.id}"]`), channel = p.locator(`.channel-list [data-nav="${f.demo.website.id}"]`)
    await thread.waitFor()
    const kept = [await thread.evaluate(HOOKS), await channel.evaluate(HOOKS)]
    expect(kept[0]).toBeGreaterThan(5)
    expect(kept[0]).toBeLessThanOrEqual(24)
    expect(kept[1]).toBeLessThanOrEqual(18)
  } finally { await p.context().close() }
}, 60_000)
