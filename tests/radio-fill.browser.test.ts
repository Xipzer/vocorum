// A chosen radio fills from the middle and its centre opens after, as Discord's (MOT123): by transform
// alone, on the shared speeds, and at once with reduced motion. The one it was goes at the quick speed.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const display = (p: Page) => p.getByRole('radiogroup', { name: 'Chat message display' })
const dots = (p: Page) => display(p).locator('.settings-dot').evaluateAll((all) => all.map((d) => ({
  moves: d.getAnimations({ subtree: true }).map((a) => `${(a.effect as KeyframeEffect).pseudoElement} ${(a as CSSTransition).transitionProperty} ${a.effect!.getComputedTiming().duration}`).sort(),
  disc: getComputedStyle(d, '::before').transform, centre: getComputedStyle(d, '::after').transform,
})))

for (const motion of ['no-preference', 'reduce'] as const) test.skipIf(!behaviour)(`a radio fills when it is chosen, ${motion}`, async () => {
  const p = await f.page({ width: 1440, height: 1200 }, { theme: 'dark' })
  try {
    await p.emulateMedia({ reducedMotion: motion })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-nav-item', { hasText: /^Accessibility$/ }).click()
    await display(p).waitFor()
    const [first, second] = await dots(p)
    expect(first).toEqual({ moves: [], disc: 'none', centre: 'none' })
    expect(second!.disc).toBe('matrix(0, 0, 0, 0, 0, 0)')
    // Held as they start, so a busy machine cannot be past them.
    await p.evaluate(() => document.addEventListener('transitionrun', (e) => {
      for (const a of (e.target as Element).getAnimations({ subtree: true })) a.pause()
    }, true))
    await display(p).getByText('Compact').click()
    await expect.poll(() => display(p).locator('input').nth(1).isChecked()).toBe(true)
    if (motion === 'reduce') {
      await expect.poll(() => dots(p)).toEqual([{ moves: [], disc: 'matrix(0, 0, 0, 0, 0, 0)', centre: 'matrix(0, 0, 0, 0, 0, 0)' }, { moves: [], disc: 'none', centre: 'none' }])
      return
    }
    await expect.poll(async () => (await dots(p)).map((d) => d.moves)).toEqual([
      ['::after transform 120', '::before transform 120'],
      ['::after transform 300', '::before transform 200'],
    ])
    await p.evaluate(() => { for (const a of document.getAnimations()) if ((a.effect as KeyframeEffect)?.pseudoElement) a.finish() })
    expect((await dots(p))[1]).toEqual({ moves: [], disc: 'none', centre: 'none' })
  } finally { await p.context().close() }
}, 60_000)
