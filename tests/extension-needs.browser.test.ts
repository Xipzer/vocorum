// The Dashboard's headline and its first tile count what an extension holds for him too: its section stands under them,
// and "Nothing needs you" above "Assistant · 3" is not so.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chrome, fixtureWeb, SIZES, startScene } from './fixture-kit.ts'

let scene: Awaited<ReturnType<typeof startScene>>
beforeAll(async () => { if (chrome) scene = await startScene(await fixtureWeb()) }, 120_000)
afterAll(async () => { await scene?.stop() })

test.skipIf(!chrome)('three things an extension holds are three things that need him', async () => {
  const p = await scene.page(SIZES.laptop, { 'fixture.needs': '3' })
  try {
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [], sessions: [] } }))
    await scene.go(p, '#/overview')
    await expect.poll(() => p.locator('.db-sentence').innerText().catch(() => '')).toMatch(/^3 things need you\./)
    expect((await p.locator('.db-tile').first().innerText()).replace(/\s+/g, ' ')).toBe('3 need you')
  } finally { await p.context().close() }
}, 60_000)
