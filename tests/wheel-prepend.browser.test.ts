// A desktop control for the first wheel away from the newest message. The newest 50
// messages put the list within two screens of the top, so this wheel also loads history.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`desktop ${kind}: first upward wheel as history arrives`, async () => {
    const chat = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'First wheel' })
    const ids: string[] = []
    for (let n = 0; n < 80; n++) ids.push((await chat.send(`Note ${n}\nA second line.`)).id)
    // Compare both sides of the temporary height of the loading rows.
    for (const first of [-40, -2, -120, -620]) {
      const p = await f.page({ width: 1376, height: 1032 })
      let release = () => {}
      const gate = new Promise<void>(done => { release = done })
      try {
        await p.route(url => url.pathname.endsWith(`/channels/${chat.id}/messages`) && url.searchParams.has('before'), async r => {
          await gate
          await r.continue()
        })
        await f.go(p, `#/c/${chat.id}`)
        const pane = p.locator('.app > .chat .chat-history')
        await pane.locator(`#m-${ids.at(-1)}`).waitFor()
        const read = () => pane.evaluate((el, id) => ({
          top: el.scrollTop, height: el.scrollHeight, pane: el.clientHeight,
          y: document.getElementById(`m-${id}`)!.getBoundingClientRect().top - el.getBoundingClientRect().top,
          rows: el.querySelectorAll('[id^="m-"]').length,
        }), ids.at(-8)!)
        const frames = () => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        await pane.hover()
        await p.evaluate(() => document.fonts.ready.then(() => undefined))
        await frames()
        const a = await read()
        expect(a.rows).toBe(50)
        expect(a.top).toBeLessThanOrEqual(2 * a.pane)
        expect(a.height - a.top - a.pane).toBeLessThanOrEqual(1)
        await p.mouse.wheel(0, first)
        await pane.locator('.history-skeleton').first().waitFor()
        await frames()
        const b = await read()
        release()
        await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
        await pane.locator('.history-skeleton').first().waitFor({ state: 'detached' })
        await frames()
        const c = await read()
        const reverse = first === -2 ? 1 : 20
        await p.mouse.wheel(0, reverse)
        if (c.y !== a.y) await expect.poll(async () => (await read()).y).toBe(c.y - reverse)
        await frames()
        const d = await read()
        expect.soft([a.y - b.y, a.y - c.y, a.y - d.y], `wheel ${first}, then ${reverse}`).toEqual([first, first, first + reverse])
      } finally {
        release()
        await p.context().close()
      }
    }
  }, 120_000)

// A desktop wheel can end once per step. Another step can arrive between
// that event and the render which inserts the loading rows.
for (const kind of ['channel', 'thread'] as const)
  test.skipIf(!behaviour)(`${kind}: keep every step through a page arriving during a run of wheels`, async () => {
    const chat = kind === 'channel' ? f.demo.website : await f.demo.kimaki.threads.create({ name: 'Reading history' })
    const ids: string[] = []
    for (let i = 0; i < 80; i++) ids.push((await chat.send(`Entry ${i}\nA second line.`)).id)
    // Read to its end, so it opens there: one with new messages opens where he left off.
    await f.hub.store.markRead(f.owner, [[chat.id, ids.at(-1)!]])
    const p = await f.page({ width: 1376, height: 1032 })
    const gate = Promise.withResolvers<void>()
    try {
      await p.route(url => url.pathname.endsWith(`/channels/${chat.id}/messages`) && url.searchParams.has('before'), async route => {
        await gate.promise
        await route.continue()
      })
      await f.go(p, `#/c/${chat.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${ids.at(-1)}`).waitFor()
      await pane.hover()
      await p.evaluate(() => document.fonts.ready.then(() => undefined))
      await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
      expect(await pane.evaluate(el => el.scrollTop > 104 && el.scrollTop <= 2 * el.clientHeight)).toBe(true)
      const mark = pane.locator(`#m-${ids.at(-8)}`)
      const y = () => mark.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
      const start = await y()
      const pan = async (steps: number[]) => {
        for (const dy of steps) await p.mouse.wheel(0, dy)
      }
      await pan([-2, -2, -3, -4])
      gate.resolve()
      await pan([-6, -8, -11, -13, -14, -11, -10, -8, -6, -3, -2, -1])
      await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
      await expect.poll(y).toBe(start + 104)
      await pan([1, 2, 3, 5, 8, 7, 6, 3, 2, 1])
      await expect.poll(y).toBe(start + 104 - 38)
    } finally {
      gate.resolve()
      await p.context().close()
    }
  }, 90_000)
