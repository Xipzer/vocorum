// A message's hover toolbar on a computer, as Discord's: its quick reactions are the emoji he used
// last, made up from the usual three when there are fewer. (They were always 👍 ✅ 👀.) And in Dark,
// Discord's own theme, a message jumped to is tinted as Discord tints it: 16% of the accent (was 29%).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const quick = async (storage: Record<string, string>) => {
  const p = await f.page('desktop', storage)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator('.message:not(.system)').last()
    await row.hover()
    await row.locator('.message-actions .quick').first().waitFor()
    return { labels: await row.locator('.message-actions .quick').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), tint: await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--highlight-bg').replace(/\s+/g, ' ').trim()) }
  } finally { await p.context().close() }
}

test.skipIf(!behaviour)('the hover toolbar offers the three emoji used last, the usual three making up the number', async () => {
  expect((await quick({})).labels).toEqual(['React 👍', 'React ✅', 'React 👀'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👍'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥', '👀', '😀']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👀'])
}, 90_000)

test.skipIf(!behaviour)('Dark tints a jumped-to message at 16% of the accent, as Discord', async () => {
  // As computed: the accent's own numbers stand in it, and the alpha may come without its leading zero.
  expect((await quick({ theme: 'dark' })).tint).toMatch(/^rgb\(88 101 242 \/ 0?\.161\)$/)
}, 60_000)

// Discord's bar (f-10, classic desktop at 100%): 211 x 34 outside; every button, quick reaction or
// action, on a 28 px pitch; the rule between them 1 x 24 with 4 px each side; 25 px above the row,
// 14 px in from its right edge. In both themes.
for (const theme of ['dark', 'vocorum'] as const) {
  test.skipIf(!behaviour)(`the hover toolbar has Discord's size and pitch (${theme})`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const row = p.locator('.message:not(.system)').last()
      await row.hover()
      const bar = row.locator('.message-actions')
      await bar.waitFor()
      const m = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const host = el.parentElement!.getBoundingClientRect()
        const centres = [...el.querySelectorAll(':scope > button')].map((b) => { const x = b.getBoundingClientRect(); return x.left + x.width / 2 - r.left })
        const rule = el.querySelector('.actions-rule')!.getBoundingClientRect()
        return { w: r.width, h: r.height, above: host.top - r.top, inset: host.right - r.right, centres, rule: [rule.width, rule.height] }
      })
      expect([m.w, m.h, m.above, m.inset]).toEqual([211, 34, 25, 14])
      expect(m.rule).toEqual([1, 24])
      // Quick reactions, then the actions after the rule: each 28 from the last.
      const steps = m.centres.slice(1).map((c, i) => c - m.centres[i]!)
      expect(steps).toEqual([28, 28, 37, 28, 28, 28])
    } finally { await p.context().close() }
  }, 60_000)
}
