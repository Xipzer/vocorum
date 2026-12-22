// The Dashboard's machines in rows: every row starts where the page's words do, however many machines there are.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const names = ['studio', 'laptop', 'tower', 'attic', 'shed']
async function dashboard(count: number, size: { width: number; height: number }, theme = 'dark') {
  const p = await f.page('desktop', { theme })
  await p.setViewportSize(size)
  const pair = { used: 18e9, total: 76e9 }
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: names.slice(0, count).map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 })), sessions: [] } }))
  await p.route('**/client/machines/live', (r) => r.fulfill({ json: { machines: names.slice(0, count).map((name) => ({ name, cpu: [20, 40], mem: pair, disk: pair, at: Date.now() })) } }))
  await f.go(p, '#/overview')
  await p.locator('.chat.overview .db-meter').first().waitFor()
  return p
}

for (const count of [2, 3, 4, 5]) for (const width of [1180, 1376, 1920]) test.skipIf(!behaviour)(`${count} machines, ${width} wide: each row starts at the same edge, with no line before it`, async () => {
  const p = await dashboard(count, { width, height: 1032 })
  try {
    const seen = await p.locator('.chat.overview').evaluate((page) => {
      const words = page.querySelector('.db-sentence')!.getBoundingClientRect().left, grid = page.querySelector('.db-machines')!
      const clip = grid.getBoundingClientRect(), cards = [...page.querySelectorAll('.db-machine')].map((el) => ({ line: getComputedStyle(el).boxShadow !== 'none', box: el.getBoundingClientRect(), icon: el.querySelector('.db-machine-icon')!.getBoundingClientRect().left }))
      const tops = [...new Set(cards.map((c) => Math.round(c.box.top)))]
      return {
        off: tops.map((top) => cards.find((c) => Math.round(c.box.top) === top)!.icon - words),
        // A card's line is the pixel left of it: the first one's is outside the grid, which cuts it off.
        lines: tops.map((top) => cards.filter((c) => Math.round(c.box.top) === top).map((c) => c.line && (getComputedStyle(grid).overflowX !== 'clip' || c.box.left - 1 >= clip.left))),
        sideways: page.scrollWidth > page.clientWidth,
      }
    })
    expect(seen.off.map(Math.round)).toEqual(seen.off.map(() => 0))
    // The narrow page has no lines at all, only a gap.
    const lined = seen.lines.flat().some(Boolean)
    expect(seen.lines).toEqual(seen.lines.map((row) => row.map((_, i) => lined && i > 0)))
    if (width > 1180) expect(lined).toBe(true)
    expect(seen.sideways).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark', 'light']) test.skipIf(!stills)(`stills: four machines on an iPad's width, ${theme}`, async () => {
  const p = await dashboard(4, { width: 1376, height: 1032 }, theme)
  await still(p, `machine-rows-${theme}`)
  await p.context().close()
}, 60_000)
