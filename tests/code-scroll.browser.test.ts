// A code block in a message scrolls sideways only when a line truly overflows it (Discord wraps its
// code blocks, so ours wrap too and a scrollbar should never show). A diff's coloured lines run to the
// card's edges by exactly the card's own gap: they used to run 12px out of a 7px gap, so every diff
// showed a scrollbar at every width (item 120).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const FENCE = '`'.repeat(3)
const DIFF = [
  `${FENCE}diff`,
  "-        expect(await commands.locator('.commands-group').allInnerTexts()).toEqual(['Alpha', 'Beta'])",
  "+        expect(await commands.locator('.commands-head').allInnerTexts()).toEqual(['Alpha', 'Beta'])",
  ' unchanged line',
  FENCE,
].join('\n')
const PLAIN = [`${FENCE}ts`, 'const x = 1', FENCE].join('\n')

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.thread.send(`A diff:\n${DIFF}\nand plain code:\n${PLAIN}`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const overflow = (p: import('playwright-core').Page) =>
  p.locator('.message .codeblock pre').evaluateAll((pres) => pres.map((el) => el.scrollWidth - el.clientWidth))

for (const [name, size, app] of [
  ['a wide desktop window', { width: 2560, height: 1440 }, {}],
  ['a desktop window', 'desktop', {}],
  ...MODES.map(([mode, a]) => [`a phone (${mode})`, { width: 390, height: 844 }, { touch: true, ...a }] as const),
] as const)
  test.skipIf(!behaviour)(`a diff and plain code have no sideways scroll, ${name}`, async () => {
    const p = await f.page(size as never, {}, app as never)
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      await p.locator('.message .codeblock pre:has(.diff-line)').waitFor()
      expect((await overflow(p)).every((n) => n === 0)).toBe(true)
      // The diff's lines still run their colour to the card's inner edges.
      const edges = await p.locator('.message .codeblock pre:has(.diff-line)').first().evaluate((pre) => {
        const box = pre.getBoundingClientRect(), line = pre.querySelector('.diff-line')!.getBoundingClientRect()
        const border = parseFloat(getComputedStyle(pre).borderLeftWidth)
        return [Math.round(line.left - box.left - border), Math.round(box.right - border - line.right)]
      })
      expect(edges).toEqual([0, 0])
    } finally {
      await p.context().close()
    }
  }, 60_000)
