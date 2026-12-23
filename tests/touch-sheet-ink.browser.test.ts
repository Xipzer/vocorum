// A held message's sheet as Discord's iPhone (5 Dec, captures 006 and 007) and iPad (12 Dec, both ways up) draw it: a
// fifth of the chat left behind it, a row's glyph in the ink of its words, six reactions and Add on a phone, seven and
// Add on an iPad, 48 wide and 12 apart, the first card 46 under them. Ours left two fifths of the chat, its glyphs were
// grey, and Reply, Forward and Bookmark wore solid shapes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, tiles] of [['phone', { width: 440, height: 956 }, 7], ['iPad', { width: 1032, height: 1376 }, 8]] as const) test.skipIf(!behaviour)(`${name}: the held message's sheet has Discord's dim, ink and tiles`, async () => {
  const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const r = (await p.locator('.message .markdown').last().boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + 40, y: r.y + 10 }] })
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const reply = p.getByRole('menuitem', { name: 'Reply', exact: true }).or(p.getByRole('button', { name: 'Reply', exact: true })).first()
    await reply.waitFor()
    const read = () => p.evaluate(() => {
      const layer = document.querySelector('.sheet-layer.phone')!, box = (el: Element) => el.getBoundingClientRect()
      const quick = [...layer.querySelectorAll('.sheet-quick')].map(box), rows = [...layer.querySelectorAll('.sheet-item:not(.red)')]
      const strong = document.createElement('i'); strong.style.color = 'var(--text-strong)'; layer.append(strong)
      const ink = getComputedStyle(strong).color; strong.remove()
      return {
        dim: getComputedStyle(layer, '::before').backgroundColor,
        grey: rows.filter((el) => getComputedStyle(el).color !== ink || getComputedStyle(el.querySelector(':scope > svg')!).color !== ink).map((el) => el.textContent),
        tiles: quick.length, wide: [...new Set(quick.map((t) => t.width))], apart: [...new Set(quick.slice(1).map((t, i) => Math.round((t.left - quick[i]!.left) * 10) / 10))],
        card: Math.round(box(layer.querySelector('.sheet-group')!).top - quick[0]!.bottom),
      }
    })
    await expect.poll(read).toEqual({ dim: 'rgba(0, 0, 0, 0.8)', grey: [], tiles, wide: [48], apart: [60], card: 46 })
    // Lines, not solid shapes; Copy is solid.
    const drawn = (label: string) => p.locator('.sheet-layer.phone .sheet-item', { hasText: label }).first().locator('svg').first().evaluate((el) => getComputedStyle(el).fill === 'none' ? 'line' : 'solid')
    expect([await drawn('Reply'), await drawn('Forward'), await drawn('Bookmark Message'), await drawn('Copy Text')]).toEqual(['line', 'line', 'line', 'solid'])
  } finally { await p.context().close() }
}, 60_000)
