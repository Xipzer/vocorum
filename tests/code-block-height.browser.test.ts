// A code block's height on a computer, as Discord's (desktop capture f-06, 1x, Dark): a 1px edge, 7px
// inside, then 18px a line, so one line is 34 tall and three are 70, the first line's capitals 12px
// under the top edge. Ours stood 4px taller for one line (38) and 12px for three (82), its text 2px low:
// the card kept the message's 16/22 type, whose line box held each 14/18 line of code open.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop: a code block is 34 tall for one line and 70 for three, as Discord\'s', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Code heights' })
  await th.send('```\nADBEc      mint      2026-11-23T14:27:55.248Z\n```')
  await th.send('```\nNOWc       mint      2026-11-23T15:28:08.059Z\nSNOWc      mint      2026-11-23T15:28:08.059Z\nUBERc      mint      2026-11-23T15:28:08.059Z\n```')
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.message pre').nth(1).waitFor()
    const cards = await p.locator('.message pre').evaluateAll((all) => all.map((pre) => {
      const b = pre.getBoundingClientRect(), r = document.createRange()
      // The first character's box: where its line's text stands in the card.
      const text = [...pre.querySelectorAll('code *, code')].flatMap((e) => [...e.childNodes]).find((n) => n.nodeType === 3 && n.textContent!.trim())!
      r.setStart(text, 0); r.setEnd(text, 1)
      const c = r.getBoundingClientRect()
      return { height: b.height, lineTop: c.top - b.top, lineHeight: c.height }
    }))
    expect(cards.map((c) => c.height)).toEqual([34, 70])
    // 1px edge and 7px inside: the line box starts 8px down and is 18 tall.
    expect(cards.map((c) => c.lineTop)).toEqual([8, 8])
  } finally { await p.context().close() }
}, 120_000)
