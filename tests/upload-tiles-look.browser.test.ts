// Files waiting in the message box on a computer, drawn as Discord's (desktop capture 2026-12-05 h-03,
// 1x, Dark). The card is #242429 with a #3b3b41 rule; its tools are a 98 x 34 bar of three 32px buttons
// in #2c2d32, the bin in the light red of Discord's warnings (#f87e7a); a picture taller than the card's
// room stands on a #323237 panel. Ours had the card #2e2e33 with a #35353b rule, a 94 x 34 bar of 28px
// buttons in #242429, the bin in the dark red, and a #3a3a3f panel. Where they sit already matched.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop, Dark: a waiting file\'s card, tools and panel are Discord\'s colours and sizes', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Waiting files' })
  await th.send('Before.')
  const tall = await sharp({ create: { width: 400, height: 900, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer()
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.composer input[type=file]').setInputFiles([{ name: 'tall.png', mimeType: 'image/png', buffer: tall }])
    const tile = p.locator('.upload-tile').first()
    await tile.locator('.upload-preview img').waitFor()
    await p.mouse.move(1500, 300)
    const m = await tile.evaluate((t) => {
      const c = getComputedStyle(t), bar = t.querySelector('.upload-actions')!, bc = getComputedStyle(bar), b = bar.getBoundingClientRect()
      return {
        card: [c.backgroundColor, c.borderTopColor],
        bar: [bc.backgroundColor, b.width, b.height],
        buttons: [...bar.querySelectorAll('button')].map((x) => x.getBoundingClientRect().width),
        bin: getComputedStyle(bar.querySelector('.danger')!).color,
        panel: getComputedStyle(t.querySelector('.upload-preview img')!).backgroundColor,
      }
    })
    expect(m.card).toEqual(['rgb(36, 36, 41)', 'rgb(59, 59, 65)'])
    expect(m.bar).toEqual(['rgb(44, 45, 50)', 98, 34])
    expect(m.buttons).toEqual([32, 32, 32])
    expect(m.bin).toBe('rgb(248, 126, 122)')
    expect(m.panel).toBe('rgb(50, 50, 55)')
  } finally { await p.context().close() }
}, 120_000)
