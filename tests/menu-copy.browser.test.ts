import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('right-clicking highlighted text copies just that range', async () => {
  const { id } = await f.demo.thread.send('Keep only this part of the line')
  const p = await f.page('desktop')
  try {
    await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { document.documentElement.dataset.written = value },
    } }))
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const where = await p.locator(`#m-${id} .markdown`).first().evaluate(el => {
      const range = document.createRange(), node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
      range.setStart(node, 5)
      range.setEnd(node, 19)
      const s = getSelection()!
      s.removeAllRanges()
      s.addRange(range)
      const b = range.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await p.mouse.click(where.x, where.y, { button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Selection' }).click()
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset.written)).toBe('only this part')
  } finally { await p.context().close() }
})

for (const phone of [false, true]) {
  test.skipIf(!ready)(`${phone ? 'phone app' : 'desktop'}: a denied message copy can be retried without disturbing the draft`, async () => {
    const text = 'Review this line\n  and keep the spaces.'
    const { id } = await f.demo.thread.send(text)
    const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone, touch: phone })
    try {
      const errors: string[] = []
      p.on('pageerror', e => errors.push(e.message))
      await p.addInitScript(() => {
        let denied = true
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async (value: string) => {
            if (denied) { denied = false; throw new DOMException('Denied', 'NotAllowedError') }
            document.documentElement.dataset.written = value
          },
        } })
      })
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep my draft')
      await box.blur()
      const copy = async () => {
        const row = p.locator(`#m-${id} .markdown`).first()
        await row.waitFor()
        if (phone) {
          const cdp = await p.context().newCDPSession(p)
          const b = (await row.boundingBox())!
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 30, y: b.y + 10 }] })
          await p.locator('.sheet-layer.phone .sheet').waitFor()
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await cdp.detach()
        } else await row.click({ button: 'right' })
        await p.locator('.sheet-item').filter({ hasText: 'Copy Text' }).click()
      }
      const failed = p.getByRole('alert').filter({ hasText: 'Could not copy' })
      const copied = p.getByRole('status').filter({ hasText: /^Copied$/ })
      await copy()
      await expect.poll(() => failed.isVisible()).toBe(true)
      expect(await copied.count()).toBe(0)
      await copy()
      await expect.poll(() => copied.isVisible()).toBe(true)
      expect(await p.evaluate(() => document.documentElement.dataset.written)).toBe(text)
      await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
      await copy()
      await expect.poll(() => failed.isVisible()).toBe(true)
      expect(await copied.count()).toBe(0)
      expect(await box.inputValue()).toBe('Keep my draft')
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  }, 30_000)
}
