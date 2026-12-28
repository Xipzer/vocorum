// iPadOS can deliver the first new scroll offset to layout before notifying the
// app of that scroll. The old page inserted and compensated its loading rows on
// wheel, then pinned the view to the newest message when the real rows arrived.
// Let the browser do the scrolling. Hold only the scroll notification for a frame.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`first wheel in a ${kind}: history waits for native movement`, async () => {
    const room = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'First wheel' })
    const ids: string[] = []
    for (let i = 0; i < 80; i++) ids.push((await room.send(`Note ${i}\nSecond line`)).id)
    const p = await f.page({ width: 1032, height: 1376 })
    const pending = Promise.withResolvers<void>()
    try {
      await p.route(u => u.pathname.endsWith(`/channels/${room.id}/messages`) && u.searchParams.has('before'), async route => {
        await pending.promise
        await route.continue()
      })
      await f.go(p, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${ids.at(-1)}`).waitFor()
      await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
      const row = pane.locator(`#m-${ids.at(-8)}`)
      const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
      await pane.hover()
      const start = await y()
      expect(await pane.evaluate(el => el.scrollTop > 40 && el.scrollTop <= 2 * el.clientHeight)).toBe(true)
      await pane.evaluate(el => {
        const hold = (e: Event) => { if (e.target === el) e.stopImmediatePropagation() }
        window.addEventListener('scroll', hold, { capture: true, passive: true })
        const resume = () => { window.removeEventListener('scroll', hold, true); el.dispatchEvent(new Event('scroll')) }
        // Read two frames after the list has moved, in the page: asked from here on a busy computer, the wheel is long over by then.
        const from = el.scrollTop, early = new Promise<boolean>((done) => {
          const frame = () => { if (el.scrollTop === from) requestAnimationFrame(frame); else requestAnimationFrame(() => requestAnimationFrame(() => {
            const set = el.hasAttribute('data-prepending')
            if (!set) resume()
            done(set)
          })) }
          frame()
        })
        Object.assign(window, { early, resume })
      })
      await p.mouse.wheel(0, -40)
      const early = await p.evaluate(() => (window as unknown as { early: Promise<boolean> }).early)
      expect.soft(await y() - start, 'first native movement').toBe(40)
      // With the old ordering, deliver the older page before the scroll notification, as on iPad.
      pending.resolve()
      const loaded = pane.locator(`#m-${ids[0]}`)
      if (early) {
        await loaded.waitFor({ state: 'attached' })
        await p.evaluate(() => (window as unknown as { resume: () => void }).resume())
      }
      await loaded.waitFor({ state: 'attached' })
      await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      expect.soft(await y() - start, 'same message after loading').toBe(40)
      expect(early, 'no placeholder scroll before the native scroll notification').toBe(false)
    } finally {
      pending.resolve()
      await p.context().close()
    }
  }, 60_000)
