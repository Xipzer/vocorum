// A jump to the newest message where the list already stands at its end: nothing moves, so no scroll says he has seen it.
// It is read all the same: the red number goes on the hub, whichever of the page's ways to notice it comes first.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`${size}: a mention opened by its link in a chat that fits the view is read at once`, async () => {
    const room = f.demo.website
    // With nothing read yet the app takes all there is as read.
    await f.hub.store.markRead(f.owner, [[room.id, (await room.send('Before')).id]])
    const mention = await room.send(`<@${f.owner}> Look here ${size}`)
    const p = await f.page(size)
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    const read = async () => ((await f.hub.store.readState(f.owner)) as Record<string, string>)[room.id]
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.waitForTimeout(500)
      expect(await read()).not.toBe(mention.id)
      await p.evaluate((to) => { location.hash = to }, `#/c/${room.id}/${mention.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${mention.id}`).waitFor()
      await expect.poll(read, { timeout: 5000 }).toBe(mention.id)
      expect(await pane.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThanOrEqual(3)
    } finally { await p.context().close() }
  }, 40_000)
