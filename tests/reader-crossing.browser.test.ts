// The first edit is already visible before the wheel reaches the threshold
// for fetching older messages. The page can only measure subsequent changes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: growth before crossing the history threshold stays accounted for`, async () => {
    const room = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'Before the boundary' })
    const ids: string[] = []
    for (let i = 0; i < 80; i++) ids.push((await room.send(`Walk ${i}\nSecond line\nThird line\nFourth line`)).id)
    const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true, touch: engine === 'chromium' })
    const release = Promise.withResolvers<void>()
    let requests = 0
    try {
      await p.route(u => u.pathname.endsWith(`/channels/${room.id}/messages`) && u.searchParams.has('before'), async route => {
        requests++
        const response = await route.fetch()
        await release.promise
        await route.fulfill({ response })
      })
      await f.go(p, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${ids.at(-1)}`).waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => undefined))
      await pane.hover()
      await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
      const slack = await pane.evaluate(el => {
        el.scrollTop = 2 * el.clientHeight + 180
        return el.scrollTop - 2 * el.clientHeight
      })
      expect(slack).toBe(180)
      await p.waitForTimeout(350)
      const trace = await pane.evaluateHandle(el => {
        const view = el.getBoundingClientRect()
        const rows = [...el.querySelectorAll<HTMLElement>('.message[id^="m-"]')]
        const mark = rows.find(r => r.getBoundingClientRect().top > view.top + 100)!
        const above = rows.find(r => r.getBoundingClientRect().bottom < view.top - 650)!
        const start = mark.getBoundingClientRect().top
        const events: WheelEvent[] = [], writes: number[][] = [], samples: number[][] = []
        const now = performance.now()
        const sample = () => [Math.round(performance.now() - now), events.length, el.scrollTop,
          mark.getBoundingClientRect().top - start, el.scrollHeight, Number(el.hasAttribute('data-prepending'))]
        const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
        Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => d.get!.call(el),
          set(next) { writes.push([...sample(), next]); d.set!.call(el, next) } })
        el.addEventListener('wheel', e => {
          events.push(e as WheelEvent)
          if (events.length === 4) {
            const image = document.createElement('div')
            image.style.height = '180px'
            above.append(image)
          }
          samples.push(sample())
        }, { passive: true, capture: true })
        return { events, writes, samples, sample, initial: sample() }
      })
      for (let i = 0; i < 24; i++) await p.mouse.wheel(0, -12)
      await pane.locator('.history-skeleton').first().waitFor({ state: 'attached' })
      await p.waitForTimeout(450)
      const held = await trace.evaluate(r => r.sample())
      release.resolve()
      await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(800)
      const result = await trace.evaluate(r => ({
        wheels: r.events.map(e => e.deltaY), cancelled: r.events.filter(e => e.defaultPrevented).length,
        initial: r.initial, atEdit: r.samples[3]!, atPage: r.samples.find(s => s[5]),
        largestPause: Math.max(...r.samples.slice(1).map((s, i) => s[0]! - r.samples[i]![0]!)),
        writes: r.writes, final: r.sample(),
      }))
      console.log('CROSSING', JSON.stringify({ engine, kind, requests, held, ...result }))
      expect(requests).toBe(1)
      expect(result.wheels).toEqual(Array(24).fill(-12))
      expect(result.cancelled).toBe(0)
      expect(result.atEdit[4]! - result.initial[4]!).toBe(180)
      expect(result.atEdit[5]).toBe(0)
      expect(result.atPage![1]).toBeGreaterThan(4)
      expect(result.largestPause).toBeLessThan(200)
      expect(result.writes.filter(w => w[1]! < 24)).toEqual([])
      expect.soft(held[3]).toBe(288)
      expect.soft(result.final[3]).toBe(288)
    } finally {
      release.resolve()
      await p.context().close()
    }
  }, 90_000)
