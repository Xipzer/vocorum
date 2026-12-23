// The reader stops dragging before the older page arrives. When scrollend
// releases the loading rows, both they and the page must keep his place.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: a slow page after the end of a drag holds the visible message`, async () => {
    const room = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'After a drag' })
    const ids: string[] = []
    for (let i = 0; i < 80; i++) ids.push((await room.send(`Bay ${i}\nSecond line`)).id)
    const p = await f.page({ width: 1032, height: 1376 }, {}, { ios: true, touch: true })
    const gate = Promise.withResolvers<void>()
    let requested = 0
    try {
      await p.route(url => url.pathname.endsWith(`/channels/${room.id}/messages`) && url.searchParams.has('before'), async route => {
        requested++
        const response = await route.fetch()
        await gate.promise
        await route.fulfill({ response })
      })
      await f.go(p, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${ids.at(-1)}`).waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => undefined))
      await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
      await pane.locator('.history-skeleton').first().waitFor({ state: 'detached' })
      const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await frame()
      const rec = await pane.evaluateHandle((list, id) => {
        const mark = list.querySelector(`#m-${id}`)!
        const now = performance.now()
        const sample = () => ({ t: Math.round(performance.now() - now), top: list.scrollTop, height: list.scrollHeight,
          y: mark.getBoundingClientRect().top - list.getBoundingClientRect().top, held: list.hasAttribute('data-held'),
          loading: !!list.querySelector('.history-skeleton') })
        const ends: ReturnType<typeof sample>[] = []
        list.addEventListener('scrollend', () => ends.push(sample()), true)
        const writes: number[][] = []
        const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
        Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => d.get!.call(list),
          set(next) { const { t, top } = sample(); writes.push([t, top, next]); d.set!.call(list, next) } })
        return { sample, ends, writes, start: sample() }
      }, ids.at(-12)!)
      // Use an actual Chromium drag. Desktop WebKit has no touch driver;
      // exercise the same handler order there with a modelled release.
      const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : null
      if (cdp) {
        const box = (await pane.boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        for (let i = 1; i <= 12; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + i * 10 }] })
          await p.evaluate(() => new Promise(requestAnimationFrame))
        }
      } else {
        await pane.evaluate(list => {
          const box = list.getBoundingClientRect()
          const x = box.left + 120, y = box.top + 220
          const doc = document as unknown as { createTouch: (...a: unknown[]) => Touch; createTouchList: (...a: Touch[]) => Touch[] }
          const old = (() => { try { new Touch({ identifier: 7, target: list, clientX: x, clientY: y }); return false } catch { return true } })()
          const points = (...ts: Touch[]) => old ? doc.createTouchList(...ts) : ts
          const fire = (type: string, dy: number) => {
            const t = old ? doc.createTouch(window, list, 7, x, y + dy, x, y + dy) : new Touch({ identifier: 7, target: list, clientX: x, clientY: y + dy })
            const touches = points(...(type === 'touchend' ? [] : [t]))
            list.dispatchEvent(new TouchEvent(type, { bubbles: true, touches, targetTouches: touches, changedTouches: points(t) }))
          }
          fire('touchstart', 0)
          fire('touchmove', 120)
          Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!.call(list, list.scrollTop - 108)
          Object.assign(window, { finishDrag() { fire('touchend', 120); list.dispatchEvent(new Event('scrollend')) } })
        })
      }
      await expect.poll(() => requested).toBe(1)
      await p.waitForTimeout(160)
      const held = await rec.evaluate(r => r.sample())
      expect(held.held && !held.loading).toBe(true)
      if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      else await p.evaluate(() => (window as unknown as { finishDrag: () => void }).finishDrag())
      await pane.locator('.history-skeleton').first().waitFor({ state: 'attached' })
      await frame()
      const loading = await rec.evaluate(r => r.sample())
      gate.resolve()
      await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
      await frame()
      const after = await rec.evaluate(r => r.sample())
      await p.waitForTimeout(650)
      const { start, ends, writes, settled } = await rec.evaluate(r => ({ start: r.start, ends: r.ends, writes: r.writes, settled: r.sample() }))
      const stopped = ends.find(e => !e.held && !e.loading)
      console.log('LIFT', JSON.stringify({ engine, kind, native: !!cdp, start, held, stopped, loading, after, settled, writes }))
      expect(start.top - held.top).toBeGreaterThan(50)
      expect(stopped).toBeDefined()
      expect(loading.height).toBeGreaterThan(held.height)
      expect(writes.filter(w => w[0]! < stopped!.t)).toEqual([])
      expect.soft(loading.y).toBeCloseTo(stopped!.y, 0)
      expect.soft(after.y).toBeCloseTo(stopped!.y, 0)
      expect.soft(settled.y).toBeCloseTo(stopped!.y, 0)
      expect(requested).toBe(1)
    } finally {
      gate.resolve()
      await p.context().close()
    }
  }, 60_000)
