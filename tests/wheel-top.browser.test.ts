// His iPad's trackpad on a chat with short pages (Devices' recording, 21 Dec 22:23). The system keeps the
// offset of its own glide, past the top and back, and writes it over the page's. A page of older messages put in as the
// list met its top was drawn for one frame; then the view stood at the top of that page, which asked for the
// next one: a single stroke went through the whole chat and he had lost his place.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { glideUp } from './fling-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: a stroke past the top of what is loaded stops there, and older messages join above it`, async () => {
    const room = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'Short pages' })
    const ids: string[] = []
    for (let i = 0; i < 300; i++) ids.push((await room.send(`Line ${i}`)).id)
    const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true })
    try {
      // Only iOS and iPadOS know this property: there the system runs the glide.
      await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
      await f.go(p, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${ids.at(-1)}`).waitFor()
      await expect.poll(() => pane.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
      await p.waitForTimeout(500)
      const first = ids.indexOf((await pane.locator('[id^="m-"]').first().getAttribute('id'))!.slice(2))
      const far = await pane.evaluate((el) => el.scrollTop) + 2600
      const stopped = await glideUp(pane, far, 1100)
      // At the oldest message that was loaded as he began, not at one that came during the stroke.
      const at = ids.indexOf(stopped.first.slice(2))
      await expect.poll(() => pane.locator('[id^="m-"]').count(), { timeout: 10_000 }).toBeGreaterThan(300 - first)
      await p.waitForTimeout(700)
      const now = await pane.evaluate((el, id) => ({ y: Math.round(document.getElementById(id)!.getBoundingClientRect().top - el.getBoundingClientRect().top), above: Math.round(el.scrollTop), waiting: el.querySelectorAll('.history-skeleton').length }), stopped.next)
      console.log('TOP', JSON.stringify({ engine, kind, first, at, stopped, now }))
      expect(at).toBe(first)
      // The row under the first, which can lose its author's line to the one now above it.
      expect(Math.abs(now.y - stopped.y), 'what he reads stays put as they join').toBeLessThanOrEqual(1)
      expect(now.above, 'older messages above him').toBeGreaterThan(200)
    } finally { await p.context().close() }
  }, 60_000)
