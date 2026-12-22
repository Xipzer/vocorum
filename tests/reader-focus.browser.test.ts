// Loading a page must preserve the screen position of the focused message.
// Measuring the gap underneath it alone misses what happens when rows change.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['thread', 'channel'] as const) {
  test.skipIf(!behaviour)(`${kind}: ArrowUp keeps the focused message in place through history`, async () => {
    const chat = kind === 'thread' ? await f.demo.kimaki.threads.create({ name: 'Field notes' }) : f.demo.website
    const sent: string[] = []
    for (let i = 0; i < 64; i++) sent.push((await chat.send(`Observation ${i}\nA second line.`)).id)
    // Read to its end, so it opens there: one with new messages opens where he left off.
    await f.hub.store.markRead(f.owner, [[chat.id, sent.at(-1)!]])
    for (const held of [false, true]) {
      const p = await f.page({ width: 1376, height: 1032 })
      const release = Promise.withResolvers<void>()
      try {
        const cursors: string[] = []
        const match = (url: URL) => url.pathname.endsWith(`/channels/${chat.id}/messages`) && url.searchParams.has('before')
        p.on('request', r => {
          const url = new URL(r.url())
          if (match(url)) cursors.push(url.searchParams.get('before')!)
        })
        if (held) await p.route(match, async route => {
          const response = await route.fetch()
          await release.promise
          await route.fulfill({ response })
        })
        await f.go(p, `#/c/${chat.id}`)
        const pane = p.locator('.app > .chat .chat-history')
        const row = pane.locator(`#m-${sent.at(-8)}`)
        const read = async () => (await f.hub.store.readState(f.owner))[chat.id]
        await pane.locator(`#m-${sent.at(-1)}`).waitFor()
        await expect.poll(read).toBe(sent.at(-1))
        await p.evaluate(() => document.fonts.ready.then(() => undefined))
        const frame = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        await pane.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 65 })
        await frame()
        await pane.locator(`#m-${sent.at(-7)}`).evaluate(el => (el as HTMLElement).focus({ preventScroll: true }))
        const position = () => row.evaluate(el => {
          const list = el.closest('.chat-history')!
          return { y: el.getBoundingClientRect().top - list.getBoundingClientRect().top, focus: document.activeElement === el,
            top: list.scrollTop, gap: list.scrollHeight - list.scrollTop - list.clientHeight, height: list.scrollHeight }
        })
        const before = await position()
        expect(before.gap).toBe(65)
        expect(before.y).toBeGreaterThan(0)
        expect(await pane.evaluate(el => el.scrollTop <= 2 * el.clientHeight)).toBe(true)
        const watch = await row.evaluateHandle(el => {
          const list = el.closest('.chat-history')!
          const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
          const t = performance.now()
          const samples: number[][] = [], writes: number[][] = []
          const sample = () => [Math.round(performance.now() - t), el.getBoundingClientRect().top - list.getBoundingClientRect().top,
            list.scrollTop, list.scrollHeight, Number(document.activeElement === el)]
          Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => d.get!.call(list),
            set(value) { writes.push([...sample(), value]); d.set!.call(list, value) } })
          let active = true
          const take = () => {
            if (!active) return
            if (document.activeElement === el || samples.length) samples.push(sample())
            requestAnimationFrame(take)
          }
          take()
          return () => { active = false; return { samples, writes } }
        })
        await p.keyboard.press('ArrowUp')
        if (held) {
          await pane.locator('.history-skeleton').first().waitFor()
          await frame()
          const during = await position()
          expect.soft(during.focus).toBe(true)
          expect.soft(during.y).toBe(before.y)
          release.resolve()
        }
        await pane.locator(`#m-${sent[0]}`).waitFor({ state: 'attached' })
        await frame()
        const after = await position()
        await p.waitForTimeout(800)
        const settled = await position()
        const { samples, writes } = await watch.evaluate(stop => stop())
        const drift = Math.max(0, ...samples.map(v => Math.abs(v[1]! - before.y)))
        const lost = samples.filter(v => !v[4]).length
        const unchanged = await read() === sent.at(-1)
        console.log('FOCUS', JSON.stringify({ kind, held, before, after, settled, drift, lost, unchanged,
          frames: samples.length, writes, cursors: cursors.map(c => sent.indexOf(c)) }))
        expect.soft(cursors).toEqual([sent.at(-50)])
        expect.soft(unchanged).toBe(true)
        expect.soft(after.focus && settled.focus && samples.length > 1).toBe(true)
        expect.soft(lost).toBe(0)
        expect.soft(drift).toBeLessThanOrEqual(1)
        expect.soft(settled.y).toBe(before.y)
      } finally {
        release.resolve()
        await p.context().close()
      }
    }
  }, 90_000)
}
