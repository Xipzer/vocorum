// A touch iPad's channel list, as Discord's iPad app (his crawl of 9 Dec, 001-home: a channel and a
// thread row 38pt tall, 39pt apart, the phone app's own rows): it takes the phone's row, not the
// desktop's 32px one a mouse works. A computer at the same width keeps the desktop row.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Each listed channel and thread row: how tall it is and its text's size.
const rows = (p: Page) => p.locator('.sidebar .channel:not(.older)').evaluateAll((all) => all
  .filter((el) => el.getBoundingClientRect().height > 0)
  .map((el) => [Math.round(el.getBoundingClientRect().height), getComputedStyle(el).fontSize] as const))

for (const [name, size] of [['portrait', { width: 820, height: 1180 }], ['landscape', { width: 1180, height: 820 }]] as const)
  test.skipIf(!behaviour)(`an iPad, ${name}: channel and thread rows are Discord's 38pt`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.sidebar .channel').first().waitFor()
      const all = await rows(p)
      expect(all.length).toBeGreaterThan(2)
      expect([...new Set(all.map(([h]) => h))]).toEqual([38])
      expect(await p.locator('.sidebar .channel').first().evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a computer at an iPad\'s width keeps the desktop\'s 32px rows', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.sidebar .channel').first().waitFor()
    expect([...new Set((await rows(p)).map(([h]) => h))]).toEqual([32])
  } finally { await p.context().close() }
}, 60_000)

// The rows' own drawing, the same on an iPhone and an iPad (Discord's captures of 5 and 12 Dec): the marks 15.4 of ink
// in a 20 box, a grey step under the names; a category's head over them; threads in the channels' type, every branch
// round and the trunk ending inside the last bend; the rail's line as wide as its marks. An iPad wore a computer's.
for (const [name, size] of [['an iPhone', 'phone'], ['an iPad', { width: 1180, height: 820 }]] as const)
  test.skipIf(!behaviour)(`${name}: marks, names, heads and branches are Discord's`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, name === 'an iPhone' ? '' : `#/c/${f.demo.kimaki.id}`)
      await p.locator('.sidebar .tree .channel').first().waitFor()
      const seen = await p.evaluate(() => {
        const css = (el: Element | null, ...keys: string[]) => { const s = getComputedStyle(el!); return keys.map((k) => s.getPropertyValue(k)) }
        const quiet = (at: string) => [...document.querySelectorAll(`.sidebar ${at}:not(.active, .unread, .muted, .older)`)].filter((el) => el.getBoundingClientRect().height)
        const channel = quiet('.channel:has(.list-mark)')[0]!, thread = quiet('.tree .channel')[0]!, head = document.querySelector('.sidebar .category-name')!
        const mark = channel.querySelector('.list-mark')!.getBoundingClientRect()
        const branches = [...document.querySelectorAll('.sidebar .tree .channel')].map((el) => getComputedStyle(el, '::before').borderBottomLeftRadius)
        const search = document.querySelector('.thread-search-tools > .search')!.getBoundingClientRect(), list = document.querySelector('.sidebar .channel-list')!
        return {
          mark: [mark.width, mark.height], ink: css(channel.querySelector('.hash'), 'color')[0], name: css(channel, 'color', 'font-size', 'font-weight'), thread: css(thread, 'color', 'font-size', 'font-weight'),
          head: css(head, 'color', 'font-size', 'font-weight'), branches: [...new Set(branches)], room: [list.getBoundingClientRect().top - search.bottom, parseFloat(getComputedStyle(list).paddingTop)],
          rail: [css(document.querySelector('.sidebar .rail'), 'padding-top')[0], css(document.querySelector('.rail-line'), 'width')[0]],
        }
      })
      expect(seen).toEqual({
        mark: [20, 20], ink: 'rgb(129, 130, 138)', name: ['rgb(150, 151, 158)', '16px', '500'], thread: ['rgb(150, 151, 158)', '16px', '500'],
        head: ['rgb(171, 172, 178)', '14px', '600'], branches: ['8px 12px'], room: [16, 8],
        // The rail's first mark 6 under the card's top (an iPhone's never less than 12 from the glass), its line a mark wide.
        rail: [name === 'an iPhone' ? '12px' : '6px', '48px'],
      })
    } finally { await p.context().close() }
  }, 60_000)
