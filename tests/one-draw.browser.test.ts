// A press on a chat draws the page once, and that is the picture he sees. Parts that set themselves again as they came in (the box's
// line measured, a form started clean, a list told what it knew) had it drawn four times first, on a phone and on a computer.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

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

type Watched = Window & { drawnTimes: number; rowsTimes: number }
const back = async (p: Page) => {
  for (let i = 0; i < 4 && !(await p.locator('.sidebar.open').count()); i++) {
    await p.locator('.chat-header .menu').click()
    await p.waitForTimeout(500)
  }
}
/** How often React wrote to the page from the press to the first picture, and how often the chat with all its rows was gone through for that. */
const draws = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`).first().evaluate(async (row) => {
  const w = window as unknown as Watched, before = [w.drawnTimes, w.rowsTimes] as const
  ;(row as HTMLElement).click()
  await new Promise((r) => requestAnimationFrame(r))
  return { writes: w.drawnTimes - before[0], rows: w.rowsTimes - before[1] }
})

for (const size of ['phone', 'desktop'] as const)
  test.skipIf(!behaviour)(`${size}: a chat he presses is drawn once before he sees it`, async () => {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      // React tells this hook of every write to the page, in the app as it ships too.
      await p.addInitScript(() => {
        const w = window as unknown as Watched & { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
        w.drawnTimes = w.rowsTimes = 0
        // A part that is drawn again gives its elements other properties.
        let had: unknown
        const rows = () => {
          const list = document.querySelector('.app > .chat .chat-history') as unknown as Record<string, unknown> | null, now = list?.[Object.keys(list).find((k) => k.startsWith('__reactProps'))!]
          if (now && now !== had) w.rowsTimes++
          had = now
        }
        w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: () => { w.drawnTimes++; rows() }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {} }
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
        ;(seen[chat.name] ??= []).push((await draws(p, chat.id)).writes)
        await p.waitForTimeout(500)
      }
      // One with a few new messages opens at the line of those, with rows above it to fill the window. That it is read, and what
      // stands over the list by where the line is, is said once he sees it or by its own part.
      const news: Array<{ writes: number; rows: number }> = [], chat = chats[1]!
      for (let i = 0; i < 6; i++) {
        if (size === 'phone') await back(p)
        else await p.locator(`.channel-list [data-nav="${chats[0]!.id}"]`).first().click()
        for (let n = 0; n < 3; n++) await chat.send(`New ${i} ${n}`)
        await p.locator(`.channel-list .unread[data-nav="${chat.id}"]`).first().waitFor()
        await p.waitForTimeout(900)
        news.push(await draws(p, chat.id))
        await p.locator('.chat-history .message', { hasText: `New ${i} 2` }).last().waitFor()
        await p.waitForTimeout(500)
      }
      const least = (key: 'writes' | 'rows') => news.slice(1).map((n) => n[key]).sort((a, b) => a - b)[1]
      expect({ writes: least('writes'), rows: least('rows') }, `with something new: ${JSON.stringify(news)}`).toEqual({ writes: 1, rows: 1 })
      // The first round is each part's own first time. News of the hub in between draws once more.
      const middle = Object.fromEntries(Object.entries(seen).map(([name, l]) => [name, l.slice(1).sort((a, b) => a - b)[1]]))
      expect(middle, JSON.stringify(seen)).toEqual(Object.fromEntries(chats.map((c) => [c.name, 1])))
    } finally { await p.context().close() }
  }, 90_000)

// What is written on the page after something was measured has all of it styled and laid out once more, for each such pair:
// fourteen times for one press, a third of the time to its first picture.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a chat he presses is laid out for its first picture, and not for each thing it measures', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    for (const chat of chats) {
      await f.go(p, `#/c/${chat.id}`)
      await p.locator('.chat-history .message').last().waitFor()
      await p.waitForTimeout(400)
    }
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Performance.enable')
    const count = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    const times: Array<[styles: number, layouts: number]> = []
    for (let i = 0; i < 8; i++) {
      const chat = chats[i % chats.length]!
      await back(p)
      await p.waitForTimeout(600)
      const before = await count()
      await draws(p, chat.id)
      const after = await count()
      times.push([after['RecalcStyleCount']! - before['RecalcStyleCount']!, after['LayoutCount']! - before['LayoutCount']!])
      await p.locator('.chat-history .message').last().waitFor()
    }
    // The first press leaves what the page itself put there. What is new is styled and laid out, and the slide's own words are.
    const mid = (at: 0 | 1) => times.slice(1).map((t) => t[at]).sort((a, b) => a - b)[3]
    expect(mid(0), `rounds of styles: ${JSON.stringify(times)}`).toBeLessThanOrEqual(5)
    expect(mid(1), `rounds of layout: ${JSON.stringify(times)}`).toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 90_000)
