// The smallest iPad has a phone's layout upright and the wide one on its side. The drawer under the message box stands in the
// box's bar in the one and after its card in the other: it closes as the iPad is turned, and opens in its place
// there. The emoji are a window over the box in the wide one.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const UPRIGHT = { width: 744, height: 1133 }, SIDE = { width: 1133, height: 744 }
let f: Fold

beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [what, button] of [['the emoji', 'Emoji'], ['the + drawer', 'Add to message']] as const) for (const ways of [[UPRIGHT, SIDE, UPRIGHT], [SIDE, UPRIGHT, SIDE]]) {
  test.skipIf(!behaviour)(`${what}, open as the iPad is turned from ${ways[0]!.width}x${ways[0]!.height} and back, goes and opens again in its place`, async () => {
    const p = await f.page(ways[0]!, {}, { touch: true }), fell: string[] = []
    p.on('pageerror', (e) => fell.push(e.message))
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const sheet = p.locator('.attach-sheet')
      for (const [i, size] of ways.entries()) {
        await p.setViewportSize(size)
        await expect.poll(() => sheet.count(), { timeout: 8000 }).toBe(0)
        await p.getByRole('button', { name: button, exact: true }).tap()
        if (button === 'Emoji' && size === SIDE) {
          const picker = p.locator('.emoji-picker'), whole = () => picker.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= document.querySelector('.footer')!.getBoundingClientRect().top })
          await expect.poll(whole, { timeout: 8000 }).toBe(true)
          await p.keyboard.press('Escape')
          await picker.waitFor({ state: 'detached' })
          continue
        }
        // Across the window to its foot, and as far under the box as ever.
        await expect.poll(() => p.evaluate(() => {
          const s = document.querySelector('.attach-sheet')?.getBoundingClientRect(), wide = matchMedia('(min-width: 768px)').matches
          const box = document.querySelector(wide ? '.footer' : '.composer-box')?.getBoundingClientRect()
          return s && box ? [s.left, s.right - innerWidth, Math.max(0, innerHeight - s.bottom), s.top - box.bottom].map(Math.round) : null
        }), { timeout: 8000 }).toEqual([0, 0, 0, 10])
        if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/${button[0]}-${i}-${size.width}.png` })
      }
      expect(fell).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
}
