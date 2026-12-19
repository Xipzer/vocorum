// "the text label sits slightly above vertical center relative to the badge... in the thread hover
// thumbnail" (Xipz, 15 Dec). In the hover card's model line the model's name is drawn on the middle of
// its maker's mark and of its level box: half way up its capitals, within half a point of their
// middles. Synthetic threads on a test hub; a computer, both themes he uses, both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
let id = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await kimakiModel(f.demo)
  const [thread] = await seedThreads(f.demo, [{ name: 'Hover card', model: 'anthropic/claude-opus-5-5', level: 'high' }])
  id = thread!.id
}, 60_000)
afterAll(async () => f?.stop())

// The optical middle of a line of text, where the eye reads it: half way up its capitals, from the
// line box and the font's own measures (the metrics a canvas gives for the same font).
const capMiddle = (p: Page, sel: string) => p.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el)
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  const m = ctx.measureText('H')
  const ascent = m.fontBoundingBoxAscent, descent = m.fontBoundingBoxDescent
  const baseline = r.top + (r.height - (ascent + descent)) / 2 + ascent
  return baseline - m.actualBoundingBoxAscent / 2
})

for (const theme of ['vocorum', 'dark']) check(`${theme}: the model's name sits on the middle of its mark and its level`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`.channel-list [data-nav="${id}"]`)
    if (!(await row.isVisible())) {
      await p.locator('.channel-list .channel.older[aria-label*="#kimaki"]').click()
      await p.mouse.move(900, 400)
    }
    await row.hover()
    const card = p.locator('.thread-peek:not(.out)')
    await expect.poll(() => card.locator('.thread-peek-model-name').textContent()).toBe('Claude Opus 5.5')
    await p.waitForTimeout(400)
    const mark = (await card.locator('.thread-peek-model .provider-mark').boundingBox())!
    const level = (await card.locator('.thread-peek-level').boundingBox())!
    const ink = await capMiddle(p, '.thread-peek:not(.out) .thread-peek-model-name')
    const middle = (b: typeof mark) => b.y + b.height / 2
    console.log('measure', engine, theme, JSON.stringify({ ink, mark: middle(mark), level: middle(level) }))
    expect(Math.abs(ink - middle(mark))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(ink - middle(level))).toBeLessThanOrEqual(0.5)
  } finally { await p.context().close() }
})
