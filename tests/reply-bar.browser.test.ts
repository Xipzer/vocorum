// The reply bar over the message box on a computer, as Discord's (desktop film 10i, 1x, Dark, a reply to
// one's own message): a strip across the top of the box, from rule to rule, 35px tall over a 1px line
// that parts it from the text, a shade lighter than the box; "Replying to" in 14px body text, the name in
// the author's colour, and a 14px filled circle with an x 17px from the box's right. Ours was a 12px
// muted line inside the box's padding, the name in white, and a bare x.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop: the reply bar is Discord\'s strip across the top of the box', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Reply strip' })
  const theirs = await th.send('Which logo should we use?')
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${theirs.id}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    const bar = p.locator('.footer .reply-bar')
    await bar.waitFor()
    await p.mouse.move(1500, 500)
    const m = await bar.evaluate((el) => {
      const box = el.closest('.footer')!.getBoundingClientRect(), b = el.getBoundingClientRect()
      const name = el.querySelector('strong')!, close = el.querySelector('[aria-label="Cancel reply"] svg')!.getBoundingClientRect()
      const s = getComputedStyle(el), lead = el.querySelector('span')!
      return {
        edges: [b.left - box.left, box.right - b.right, b.top - box.top], height: b.height, line: s.borderBottomWidth,
        font: getComputedStyle(lead).fontSize, ink: getComputedStyle(lead).color, nameInk: getComputedStyle(name).color, text: getComputedStyle(document.body).getPropertyValue('--text').trim(),
        closeRight: box.right - 1 - (close.left + close.width / 2), closeSize: close.width,
      }
    })
    // From rule to rule: 1px in on each side and at the top.
    expect(m.edges).toEqual([1, 1, 1])
    expect(m.height).toBe(36)
    expect(m.line).toBe('1px')
    expect(m.font).toBe('14px')
    // The author's colour, as the name over their message.
    expect(m.nameInk).toBe(await p.locator(`#m-${theirs.id} .author`).evaluate((e) => getComputedStyle(e).color))
    // The close glyph's middle 24px in from the box's inner right edge (17 to its 14px ink).
    expect(Math.round(m.closeRight)).toBe(24)
    expect(m.closeSize).toBe(18)
    // A shade lighter than the box: Discord's bar is 8 levels over the box's fill.
    const b = (await bar.boundingBox())!, box = (await p.locator('.footer').boundingBox())!
    const px = async (x: number, y: number) => { const d = await sharp(await p.screenshot({ clip: { x, y, width: 1, height: 1 } })).raw().toBuffer(); return d[0]! }
    const lift = (await px(b.x + 300, b.y + 4)) - (await px(b.x + 300, box.y + box.height - 6))
    expect(Math.abs(lift - 8), `bar over box: ${lift}`).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 120_000)
