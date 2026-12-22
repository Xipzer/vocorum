// A real edit above the reader while a wheel is still moving and older
// messages are on the way. Check the edit and the page separately.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: a real edit above a reader during a wheel and pending history`, async () => {
    const room = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'The older map' })
    const sent = []
    for (let i = 0; i < 80; i++) sent.push(await room.send(`Point ${i}\nA second line.`))
    const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true, touch: engine === 'chromium' })
    const gate = Promise.withResolvers<void>()
    let asked = 0
    try {
      await p.route(url => url.pathname.endsWith(`/channels/${room.id}/messages`) && url.searchParams.has('before'), async route => {
        asked++
        const response = await route.fetch()
        await gate.promise
        await route.fulfill({ response })
      })
      await f.go(p, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${sent.at(-1)!.id}`).waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => undefined))
      await pane.hover()
      await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
      expect(await pane.evaluate(el => el.scrollTop > 400 && el.scrollTop < 2 * el.clientHeight)).toBe(true)
      const changed = sent.at(-43)!
      const record = await pane.evaluateHandle((list, ids) => {
        const row = (id: string) => document.getElementById(`m-${id}`)!
        const read = row(ids.marker), edit = row(ids.changed)
        const y = () => read.getBoundingClientRect().top - list.getBoundingClientRect().top
        const start = performance.now(), initial = y(), height = edit.getBoundingClientRect().height
        const above = list.getBoundingClientRect().top - edit.getBoundingClientRect().bottom
        const events: WheelEvent[] = [], writes: number[][] = [], steps: number[][] = []
        const dt = () => Math.round(performance.now() - start)
        const sample = () => [dt(), events.length, list.scrollTop, y() - initial, edit.getBoundingClientRect().height - height,
          list.scrollHeight, Number(list.hasAttribute('data-prepending'))]
        const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
        Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => d.get!.call(list),
          set(v: number) { writes.push([...sample(), v]); d.set!.call(list, v) } })
        list.addEventListener('wheel', e => { events.push(e as WheelEvent); steps.push(sample()) }, { capture: true, passive: true })
        return { above, sample, events, writes, steps }
      }, { marker: sent.at(-9)!.id, changed: changed.id })
      expect(await record.evaluate(r => r.above)).toBeGreaterThan(350)
      for (let i=0; i<5; i++) await p.mouse.wheel(0, -4)
      const edit = changed.edit('Point 37\nA second line.\nA third line.\nFourth line.')
      for (let i=0; i<32; i++) await p.mouse.wheel(0, -4)
      await edit
      await pane.locator(`#m-${changed.id}`).getByText(/Fourth line/).waitFor()
      const during = await record.evaluate(r => r.sample())
      gate.resolve()
      await pane.locator(`#m-${sent[0]!.id}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(800)
      const result = await record.evaluate(r => ({
        wheels: r.events.map(e => e.deltaY), cancelled: r.events.filter(e => e.defaultPrevented).length,
        firstChanged: r.steps.find(s => s[4]! > 0), largestPause: Math.max(...r.steps.slice(1).map((s, i) => s[0]! - r.steps[i]![0]!)),
        final: r.sample(), writes: r.writes,
      }))
      console.log('ABOVE',JSON.stringify({ engine, kind, asked, during, ...result }))
      expect(asked).toBe(1)
      expect(result.wheels).toEqual(Array(37).fill(-4))
      expect(result.cancelled).toBe(0)
      expect(result.firstChanged).toBeDefined()
      expect(result.firstChanged![6]).toBe(1)
      expect(result.largestPause).toBeLessThan(200)
      expect.soft(result.writes.filter(w => w[1]! < 37)).toEqual([])
      expect.soft(result.final[3]).toBe(148)
    } finally {
      gate.resolve()
      await p.context().close()
    }
  }, 90_000)
