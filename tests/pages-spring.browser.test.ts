// A flick up to a chat's top on an iPhone: the list goes on past its top and springs back, and tells the page nothing
// of that way. Older messages that go in meanwhile were put above the reader, the spring wrote its own offset over
// that place, and he stood at the top of the new page: that asked for the next one, again and again, many pages from
// one flick, and he had lost his place. The spring is modelled: the browsers here have none.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'

let f: Fold
beforeAll(async () => { f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f.stop() })

test('older messages that land while the list springs back at its top leave the reader where he was', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Long one' })
  for (let i = 0; i < 700; i++) await thread.send(`Message ${i}\nand a second line\nand a third`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
  const list = p.locator('.app > .chat .chat-history')
  await f.go(p, `#/c/${thread.id}`)
  await expect.poll(() => list.locator('.message').count()).toBe(50)
  await p.waitForTimeout(1200)
  // The first page asked for on the way up is late; the ones after it come at once.
  const late = Promise.withResolvers<void>()
  await p.route(`**/channels/${thread.id}/messages?*`, async (r) => { await late.promise; await r.continue().catch(() => {}) }, { times: 1 })
  await fling(list, -(await list.evaluate((el) => el.scrollTop)), 200, true)
  await coasted(list)
  const first = await list.locator('.message').first().getAttribute('id')
  // Its foot: with messages before it, its name goes from above it.
  const foot = () => list.evaluate((el, id) => Math.round(document.getElementById(id!)!.getBoundingClientRect().bottom - el.getBoundingClientRect().top), first)
  // At the top, in the room of the messages to come.
  await list.evaluate((el) => {
    const w = window as unknown as { __spring: Promise<number> }
    w.__spring = new Promise((done) => {
      let taken = 0
      const from = performance.now()
      const step = () => {
        const landed = el.querySelectorAll('.message').length > 50
        // Only a list that can no longer be scrolled ends the way of its own, as on iOS.
        if (performance.now() - from > 4000 || (landed && taken && getComputedStyle(el).overflowY === 'hidden')) return done(taken)
        if (el.scrollTop > 0) { el.scrollTop = 0; if (landed) taken++ }
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
  })
  await p.waitForTimeout(200)
  expect(await list.locator('.message').count(), 'the page is still to come').toBe(50)
  const was = await foot()
  late.resolve()
  const taken = await p.evaluate(() => (window as unknown as { __spring: Promise<number> }).__spring)
  expect(taken, 'the spring wrote over the place').toBeGreaterThan(0)
  await p.waitForTimeout(300)
  const rows = await list.locator('.message').count(), now = await foot()
  expect(rows, 'one flick, one page and the one kept ahead of him').toBeLessThanOrEqual(200)
  expect(Math.abs(now - was), `he stands where he was (${was}, now ${now})`).toBeLessThanOrEqual(2)
  await p.context().close()
}, 180_000)
