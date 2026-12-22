// Agents and Machines on a phone: the tabs stay where they are, whatever each one holds. The sheet was as tall as the
// open tab's list, so the row jumped by up to 490 px and the next tap landed on the page behind, which closed it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

async function sheet(kind: 'agents' | 'machines', theme = 'vocorum') {
  const p = await f.page('phone', theme === 'vocorum' ? {} : { theme })
  const since = new Date().toISOString()
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: Array.from({ length: 30 }, (_, i) => ({ unit: `preview-${i}.service`, kind: 'service', status: 'running', sub: 'running', description: `Preview ${i}`, threads: [], since, restarts: 0, enabled: true, transient: false })) } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').first().tap()
  await p.locator(`.${kind}-button`).first().tap()
  const panel = p.locator(`.${kind}-panel`)
  await panel.locator('[role=tab]').first().waitFor()
  await p.waitForTimeout(500)
  return { p, panel }
}

for (const kind of ['agents', 'machines'] as const) test.skipIf(!behaviour)(`${kind}: every tab is pressed at the same place, and the sheet stays open`, async () => {
  const { p, panel } = await sheet(kind)
  try {
    const tabs = panel.locator('[role=tab]'), names = await tabs.allInnerTexts(), tops: number[] = []
    const places = await tabs.evaluateAll((all) => all.map((el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }))
    expect(names.length).toBeGreaterThan(3)
    // There and back, by where they stood as it opened.
    for (const i of [...places.keys(), ...[...places.keys()].reverse()]) {
      await p.touchscreen.tap(places[i]!.x, places[i]!.y)
      await expect.poll(() => tabs.nth(i).getAttribute('aria-selected')).toBe('true')
      await p.waitForTimeout(250)
      tops.push((await tabs.nth(i).boundingBox())!.y)
      expect(await panel.locator('.panel-body').first().evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    }
    expect([...new Set(tops)]).toHaveLength(1)
    // Something of the page stays in view over it, to press it away.
    expect((await panel.boundingBox())!.y).toBeGreaterThan(40)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'light']) for (const kind of ['agents', 'machines'] as const) test.skipIf(!stills)(`stills: ${kind}, every tab, ${theme}`, async () => {
  const { p, panel } = await sheet(kind, theme)
  for (const name of await panel.locator('[role=tab]').allInnerTexts()) {
    const word = name.trim().split(/\s/)[0]!
    await panel.getByRole('tab', { name: new RegExp(`^${word}`) }).tap()
    await p.waitForTimeout(400)
    await still(p, `one-height-${kind}-${word.toLowerCase()}-${theme}`)
  }
  await p.context().close()
}, 60_000)
