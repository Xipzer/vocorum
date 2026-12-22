// A wheel can move a fraction of the old end tolerance, or cross it in either
// direction. Track a row as well as the list, including every frame of a reversal.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

async function step(p: Page, pane: Locator, id: string, dy: number) {
  const read = () => pane.evaluate((el, id) => ({
    top: el.scrollTop,
    y: document.getElementById(`m-${id}`)!.getBoundingClientRect().top - el.getBoundingClientRect().top,
  }), id)
  const start = await read()
  await p.mouse.wheel(0, dy)
  // WebKit can animate a large wheel step. Wait for the movement to settle
  // independently of where it ended, before sending the next step.
  const trace = await pane.evaluate(async (el, y) => {
    const offsets = [0]
    let still = 0
    for (let i = 0; i < 90 && still < 4; i++) {
      await new Promise(requestAnimationFrame)
      if (el.scrollTop - y !== offsets.at(-1)) {
        offsets.push(el.scrollTop - y)
        still = 0
      } else if (offsets.length > 1) still++
    }
    return offsets
  }, start.top)
  const end = await read()
  expect([end.top - start.top, start.y - end.y], `wheel ${dy}: ${trace}`).toEqual([dy, dy])
  expect(trace.slice(1).every((top, i) => (top - trace[i]!) * dy > 0), `wheel ${dy}: ${trace}`).toBe(true)
}

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: wheel distance and direction, including growth on the first scroll`, async () => {
    const chat = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'Slow pan' })
    const ids: string[] = []
    for (let i = 0; i < 36; i++) ids.push((await chat.send(`Note ${i}\nSecond line\nThird line`)).id)
    const last = await chat.send('A late image')
    for (const app of [false, true]) {
      // Playwright has no mobile WebKit wheel. Its desktop engine gets the same
      // app bridge and viewport. Only Chromium has touch enabled in the app case.
      const p = app ? await f.page({ width: 1376, height: 1032 }, {}, { ios: true, touch: engine === 'chromium' }) : await f.page('desktop')
      try {
        await f.go(p, `#/c/${chat.id}`)
        const pane = p.locator('.app > .chat .chat-history')
        const tail = pane.locator(`#m-${last.id}`)
        await tail.waitFor()
        await p.evaluate(() => document.fonts.ready.then(() => undefined))
        const gap = () => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
        await expect.poll(gap).toBe(0)
        await pane.hover()
        const marker = ids.at(-5)!
        // Read the events after dispatch so even a later cancellation counts.
        const wheels = await p.evaluateHandle(() => {
          const events: WheelEvent[] = []
          window.addEventListener('wheel', e => events.push(e), { capture: true, passive: true })
          return events
        })
        const native = () => wheels.evaluate(events => events.length > 0 && events.every(e => !e.defaultPrevented))
        if (!app) {
          for (const dy of [-1, -1, 1, -2, -1, 1, 2, 1, -2, 2, -3, 3, -4, 4, -40, -120, 40, 120]) await step(p, pane, marker, dy)
          expect(await native()).toBe(true)
          continue
        }
        const height = await tail.evaluate(row => {
          const h = row.getBoundingClientRect().height
          row.closest('.chat-history')!.addEventListener('scroll', () => {
            row.style.minHeight = `${h + 40}px`
          }, { once: true })
          return h
        })
        await step(p, pane, marker, -2)
        expect(await tail.evaluate(row => row.getBoundingClientRect().height)).toBeGreaterThan(height)
        for (const dy of [-40, -120, 40, 120]) await step(p, pane, marker, dy)
        // A deliberate return to the end follows subsequent edits again.
        await step(p, pane, marker, await gap())
        expect(await native()).toBe(true)
        await last.edit('A late image\nMore text\nAnd more\nLast line')
        await tail.getByText(/Last line/).waitFor()
        await expect.poll(gap).toBeLessThanOrEqual(1)
      } finally { await p.context().close() }
    }
  }, 90_000)
