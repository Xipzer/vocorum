// A place with a long name in Search ends in an ellipsis at the row's end, and its row is as wide as the list: it ran past
// the window's edge, and a phone's list could be moved sideways.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour timetables for the whole summer, with every ferry and every pier there is' })
  await t.send('The first of them')
}, 90_000)
afterAll(async () => { await f?.stop() })

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 1032, height: 1376 }, true], ['a phone', { width: 402, height: 874 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: a suggested place is a row as wide as the list, whatever its name`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (touch) await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
      else await p.keyboard.press('Control+f')
      const whole = p.getByRole('button', { name: 'Search the whole server' })
      if (touch) await whole.tap()
      else await whole.click()
      await p.locator('.search-place', { hasText: 'Harbour timetables' }).waitFor()
      const seen = await p.locator('.search-body').evaluate((body) => {
        const style = getComputedStyle(body), room = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        return { sideways: body.scrollWidth - body.clientWidth, narrower: [...body.querySelectorAll('.search-place')].filter((row) => Math.abs(row.getBoundingClientRect().width - room) > 1).length }
      })
      expect(seen).toEqual({ sideways: 0, narrower: 0 })
    } finally { await p.context().close() }
  }, 60_000)
