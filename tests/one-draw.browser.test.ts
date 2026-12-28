// A press on a chat draws the page once, and that is the picture he sees. Parts that set themselves again as they came in (the box's
// line measured, a form started clean, a list told what it knew) had it drawn four times first, on a phone and on a computer.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const chats: ThreadChannel[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const [name, count, words] of [['A few long ones', 6, 'Some words that fill a few lines of a phone. '.repeat(5)], ['Many short ones', 40, 'A line'], ['One alone', 1, 'Hello']] as const) {
    const th = await f.demo.kimaki.threads.create({ name })
    for (let i = 0; i < count; i++) await th.send(`${words} ${i}`)
    chats.push(th)
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

type Watched = Window & { drawnTimes: number }
const back = async (p: Page) => {
  for (let i = 0; i < 4 && !(await p.locator('.sidebar.open').count()); i++) {
    await p.locator('.chat-header .menu').click()
    await p.waitForTimeout(500)
  }
}
/** How often React wrote to the page from the press to the first picture. */
const draws = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`).first().evaluate(async (row) => {
  const w = window as unknown as Watched, before = w.drawnTimes
  ;(row as HTMLElement).click()
  await new Promise((r) => requestAnimationFrame(r))
  return w.drawnTimes - before
})

for (const size of ['phone', 'desktop'] as const)
  test.skipIf(!behaviour)(`${size}: a chat he presses is drawn once before he sees it`, async () => {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      // React tells this hook of every write to the page, in the app as it ships too.
      await p.addInitScript(() => {
        const w = window as unknown as Watched & { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
        w.drawnTimes = 0
        w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: () => { w.drawnTimes++ }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {} }
      })
      for (const chat of chats) {
        await f.go(p, `#/c/${chat.id}`)
        await p.locator('.chat-history .message').last().waitFor()
        await p.waitForTimeout(400)
      }
      const seen: Record<string, number[]> = {}
      for (let round = 0; round < 4; round++) for (const chat of chats) {
        if (size === 'phone') await back(p)
        await p.waitForTimeout(700)
        ;(seen[chat.name] ??= []).push(await draws(p, chat.id))
        await p.waitForTimeout(500)
      }
      // The first round is each part's own first time. News of the hub in between draws once more.
      const middle = Object.fromEntries(Object.entries(seen).map(([name, l]) => [name, l.slice(1).sort((a, b) => a - b)[1]]))
      expect(middle, JSON.stringify(seen)).toEqual(Object.fromEntries(chats.map((c) => [c.name, 1])))
    } finally { await p.context().close() }
  }, 90_000)
