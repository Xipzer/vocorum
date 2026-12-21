// A reaction pill on a computer, as Discord's (desktop captures us-13 and f-04, 1x, Dark). Discord's pill
// with a one-digit count is 52 wide: its count sits centred in at least 12px, so 1 and 3 make the same
// pill (ours was 49, the count only as wide as its digit). Yours is the accent at about 23.5% under a
// light brand count (185 200 255), not the accent itself on 20%.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop: a reaction pill is Discord\'s width, and yours Discord\'s colours', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Pills' })
  const m = await th.send('A reacted message.')
  await m.react('📝')
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    const pill = p.locator('.reaction:not(.add)').first()
    await pill.waitFor()
    const look = () => pill.evaluate((e) => {
      const b = e.getBoundingClientRect(), n = e.querySelector('.num')!.getBoundingClientRect()
      return { w: b.width, x: b.x, y: b.y, count: getComputedStyle(e.querySelector('.num')!).color, countMiddle: n.x + n.width / 2 - b.x }
    })
    const rest = await look()
    expect(rest.w).toBe(52)
    // The count's box: 12 wide, 7 in from the right (6 padding and the 1px edge), the digit centred in it.
    expect(rest.countMiddle).toBe(52 - 7 - 6)

    await pill.click()
    await p.locator('.reaction.me').waitFor()
    await p.mouse.move(1500, 900)
    await p.locator('.reaction.me').evaluate((e) => new Promise((r) => { e.getAnimations().forEach((a) => a.finish()); requestAnimationFrame(r) }))
    const mine = await look()
    expect(mine.w).toBe(52)
    expect(mine.count).toBe('rgb(185, 200, 255)')
    const { data, info } = await sharp(await p.screenshot({ clip: { x: mine.x + 3, y: mine.y + 3, width: 1, height: 1 } })).raw().toBuffer({ resolveWithObject: true })
    const fill = [data[0]!, data[1]!, data[2]!]
    expect(info.width).toBe(1)
    // Over Dark's chat (26 26 30): the accent (88 101 242) at 23.5%.
    ;[41, 44, 80].forEach((v, i) => expect(Math.abs(fill[i]! - v), `fill ${fill}`).toBeLessThanOrEqual(1))
  } finally { await p.context().close() }
}, 120_000)
