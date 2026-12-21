// A one-line tooltip on a computer is 34 tall, as Discord's: 16px of text with 8px above and below inside a
// 1px edge (desktop captures e-04 "Pinned Messages" over the header, 84 to 117, and 2026-12-05 h-04
// "Modify Attachment" over a waiting file's pencil, 655 to 688). Ours was 32: the edge was counted in
// Discord's 8px.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop: a one-line tooltip is 34 tall, 8 above and below its text inside the edge', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Tips' })
  await th.send('Before.')
  const png = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 40, g: 120, b: 200 } } }).png().toBuffer()
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.composer input[type=file]').setInputFiles([{ name: 'wide.png', mimeType: 'image/png', buffer: png }])
    await p.getByRole('button', { name: 'Modify Attachment' }).hover()
    const tip = p.locator('.tip-layer .tip')
    await tip.waitFor()
    expect(await tip.textContent()).toBe('Modify Attachment')
    const m = await tip.evaluate((el) => { const c = getComputedStyle(el); return { h: (el as HTMLElement).offsetHeight, pad: [c.paddingTop, c.paddingBottom], edge: c.borderTopWidth, line: c.lineHeight } })
    // Its laid-out height: the entrance scales it for a moment.
    expect(m).toEqual({ h: 34, pad: ['8px', '8px'], edge: '1px', line: '16px' })
  } finally { await p.context().close() }
}, 120_000)
