// A long run with no space in it (base64, a minified line, a row of marks) is drawn, on every width. In WebKit 26
// a desktop window or a tablet lost the whole page to one of 1500 characters, again at each opening of the chat.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Runs' })
  thread = t.id
  for (const text of ['a'.repeat(1900), 'QUJD'.repeat(450), '='.repeat(1900)]) await t.send(text)
  await t.send(`${'plain words that wrap '.repeat(40)}end`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, ios] of [['desktop', 'desktop', false], ['tablet', { width: 1180, height: 820 }, true], ['phone', 'phone', true]] as const) {
  test.skipIf(!ready)(`${name}: runs of 1900 characters are drawn inside the column`, async () => {
    const p = await f.page(size, {}, { ios, touch: ios })
    let died = false
    p.on('crash', () => { died = true })
    try {
      await f.go(p, `#/c/${thread}`)
      const last = p.locator('.message .paragraph', { hasText: 'plain words' }).last()
      await last.waitFor()
      await p.waitForTimeout(300)
      expect(died).toBe(false)
      const boxes = await p.locator('.message .paragraph').evaluateAll((all) => all.map((e) => ({ over: e.scrollWidth - e.clientWidth, height: e.clientHeight })))
      expect(boxes.length).toBeGreaterThanOrEqual(4)
      expect(boxes.every((b) => b.over <= 0 && b.height > 0)).toBe(true)
      // Lines are not pulled in: the longest reaches the end of the column but for a word.
      const short = await last.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return e.getBoundingClientRect().right - Math.max(...[...r.getClientRects()].map((x) => x.right)) })
      expect(short).toBeLessThan(60)
    } finally { await p.context().close().catch(() => {}) }
  }, 60_000)
}
