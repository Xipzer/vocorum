import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const label = 'Verify the current selection across all open panels and previous versions'
const error = 'Review the retained results and test report before continuing'

beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`compact jobs reserve a single line for the complete status on ${size}`, async () => {
    const id = (await f.demo.thread.send(`✗ **${label}** · failed: ${error}\nSecond line`)).id
    const p = await f.page(size, { theme: 'og' })
    try {
      if (size === 'phone') await p.setViewportSize({ width: 320, height: 640 })
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const card = p.locator(`#m-${id} .job-outcome`)
      const summary = card.locator('summary')
      await summary.waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => {}))
      const geometry = await summary.evaluate(row => {
        const state = row.querySelector<HTMLElement>('.job-state')!
        const text = document.createRange()
        text.selectNodeContents(state)
        return {
          lines: text.getClientRects().length,
          fits: state.scrollWidth <= state.clientWidth && row.scrollWidth <= row.clientWidth,
          height: row.clientHeight,
          lineHeight: parseFloat(getComputedStyle(state).lineHeight),
        }
      })
      expect(await summary.locator('.job-state').innerText()).toBe('Failed')
      expect(geometry.lines).toBe(1)
      expect(geometry.fits).toBe(true)
      expect(geometry.height).toBeLessThanOrEqual(Math.ceil(geometry.lineHeight))
      await summary.click()
      expect(await summary.innerText()).toContain(label)
      expect(await card.locator('.job-report .job-error').innerText()).toBe(`${error}\nSecond line`)
    } finally {
      await p.context().close()
    }
  }, 30_000)
}
