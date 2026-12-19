// A code block is only as wide as its widest line, as Discord's (Xipz, 6 Dec: "Our container goes
// further than it needs to in width - Discord, comparatively, only goes as far as it actually needs
// to for the given content based on the actual text content row-width(s)"). A short block ends a
// little past its longest line and its tools; a block of long lines still runs to the lane (up to
// Discord's 1280, full-width.browser.test.ts). On a computer, a phone and an iPad, in both engines.
// FOLD_WEB=<dist> runs it against another build.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
let chat: string
const ids: Record<string, string> = {}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const ch = await f.demo.kimaki.threads.create({ name: 'Code widths' })
  ids['short'] = (await ch.send(['```', 'pnpm build', 'git status --short', '```'].join('\n'))).id
  ids['shell'] = (await ch.send(['```sh', '- pay for the total gas fee,', '- pay for the value to send.', '', 'nonce: 41637', '```'].join('\n'))).id
  ids['long'] = (await ch.send(['```', ...Array.from({ length: 3 }, (_, i) => `step ${i}: ${'survey the footbridge and the gate by the station, '.repeat(12)}`), '```'].join('\n'))).id
  await ch.send('The map is ready.')
  chat = ch.id
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// How far the block's right edge is past the furthest of its code's ink and its tools' width, and from the lane's edge.
const measure = (p: Page, id: string) => p.locator(`[id="m-${id}"] .codeblock`).first().evaluate((el) => {
  const code = el.querySelector('pre code')!
  const range = document.createRange(); range.selectNodeContents(code)
  const ink = Math.max(...[...range.getClientRects()].map((r) => r.right))
  // The tools float at the card's top right, beside the first line: their width, not their place.
  const tools = el.querySelector('.codeblock-tools')?.getBoundingClientRect().width ?? 0
  const box = el.getBoundingClientRect()
  const lane = el.closest('.message-body, .message')!.getBoundingClientRect()
  return { past: Math.round(box.right - ink - tools), width: Math.round(box.width), lane: Math.round(lane.right - box.right) }
})

const SIZES: ReadonlyArray<readonly [string, Size]> = [['computer', { width: 1440, height: 900 }], ['phone', 'phone'], ['iPad', { width: 1024, height: 768 }]]
for (const [name, size] of SIZES) {
  test.skipIf(!ready)(`${name}: a code block ends just past its widest line, and long lines still run the lane`, async () => {
    const p = await f.page(size, { theme: 'dark' }, name === 'computer' ? {} : { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${chat}`)
      await p.locator(`[id="m-${ids['long']}"] .codeblock`).first().waitFor()
      await p.evaluate(() => document.fonts.ready)
      const off: string[] = []
      for (const key of ['short', 'shell']) {
        const m = await measure(p, ids[key]!)
        // The card's padding, its hairline and a little air: never the rest of the lane.
        if (m.past > 24) off.push(`${key}: ${m.past}px past its widest line or tools (${m.width}px wide)`)
      }
      expect(off, name).toEqual([])
      const long = await measure(p, ids['long']!)
      expect(long.width === 1280 || long.lane <= 40, `long block: ${JSON.stringify(long)}`).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
}
