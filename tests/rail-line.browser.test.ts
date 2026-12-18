// The line under the rail's Home button, as Discord's: 32x1, 8px from the button above and the
// first server below, in the colour of the frame's rule (Dark #222225), not the chat side's.
// Vocorum's own theme has no frame rule and keeps its strong line.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['dark', 'vocorum'] as const) test.skipIf(!behaviour)(`a computer, ${theme}: the line under Home`, async () => {
  const p = await f.page({ width: 1600, height: 1000 }, theme === 'dark' ? { theme: 'dark' } : {})
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail .rail-line').waitFor()
    const got = await p.locator('.rail').evaluate(rail => {
      const line = rail.querySelector('.rail-line')!, r = line.getBoundingClientRect()
      const items = [...rail.querySelectorAll('.rail-item')].map(el => el.getBoundingClientRect())
      const above = items.filter(b => b.bottom <= r.top).at(-1)!, below = items.find(b => b.top >= r.bottom)!
      const paint = (v: string) => { const i = document.createElement('i'); i.style.color = v; rail.append(i); const c = getComputedStyle(i).color; i.remove(); return c }
      return { w: r.width, h: r.height, gapAbove: r.top - above.bottom, gapBelow: below.top - r.bottom, colour: getComputedStyle(line).backgroundColor, frame: paint('var(--frame-line, var(--line-strong))'), strong: paint('var(--line-strong)') }
    })
    expect([got.w, got.h, got.gapAbove, got.gapBelow]).toEqual([32, 1, 8, 8])
    if (theme === 'dark') expect(got.colour).toBe('rgb(34, 34, 37)')
    else expect(got.colour).toBe(got.strong)
    expect(got.colour).toBe(got.frame)
  } finally { await p.context().close() }
}, 60_000)
