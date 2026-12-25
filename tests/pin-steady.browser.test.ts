// A pinned channel's pin keeps its place as its row is hovered, opened and read: the gear, the invite and a count come
// beside it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (behaviour) await f.stop() })

test.skipIf(!behaviour)('a pin in the list stands still', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`)
    await row.click({ button: 'right' })
    await p.getByText('Pin Channel to Top').click()
    const pin = row.locator('.channel-pin')
    await pin.waitFor()
    await p.mouse.move(900, 400)
    await f.demo.kimaki.send(`<@${f.owner}> The beds are dug.`)
    await row.locator('.badge').waitFor()
    await p.waitForTimeout(500)
    const at = async () => (await pin.boundingBox())!.x, rest = await at()
    for (const [what, act] of [
      ['hovered', () => row.hover()],
      ['opened and read', async () => { await row.click(); await row.locator('.badge').waitFor({ state: 'detached' }) }],
      ['left', () => p.mouse.move(900, 400)],
    ] as const) {
      await watchLeaps(p, '.sidebar')
      await act()
      await p.waitForTimeout(400)
      expect((await leaps(p)).found.filter((l) => l.what.includes('channel-pin')), what).toEqual([])
      expect(await at(), what).toBe(rest)
    }
  } finally { await p.context().close() }
}, 60_000)
