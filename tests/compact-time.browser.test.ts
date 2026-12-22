// Compact messages show the time alone beside a name, as Discord's: the line between the days says the day. An
// older message said "Yesterday at 14:10" or the date there, 90 wide in a gutter of 64, and it ran under the name
// (seen on an iPad, 22 Dec; a computer and a phone the same). Both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, flags] of [['a computer', 'desktop', {}], ['an iPad', { width: 1032, height: 1376 }, { touch: true, ios: true }], ['a phone', 'phone', { touch: true, ios: true }]] as const) for (const days of [1, 5]) test.skipIf(!ready)(`${name}, compact, ${days} days later: the time stands clear of the name`, async () => {
  const p = await f.page(size, { theme: 'dark', messageDisplay: 'compact' }, flags)
  try {
    await p.clock.setFixedTime(Date.now() + days * 86_400_000)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const head = p.locator('.chat-history .message-head').first()
    await head.waitFor()
    const at = await head.evaluate((el) => {
      const time = el.querySelector('.message-time')!, words = document.createRange()
      words.selectNodeContents(time)
      return { time: words.getBoundingClientRect(), name: el.querySelector('.author')!.getBoundingClientRect(), chat: el.closest('.chat')!.getBoundingClientRect() }
    })
    expect(at.time.right).toBeLessThanOrEqual(at.name.left - 4)
    expect(at.time.left).toBeGreaterThanOrEqual(at.chat.left)
    expect(await head.locator('.message-time').innerText()).toMatch(/^\d{1,2}:\d{2}( [AP]M)?$/)
  } finally { await p.context().close() }
}, 60_000)
