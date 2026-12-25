// What a walk through every view of the app on a phone found plainly wrong, each held by where things are.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 180_000)
afterAll(async () => { await f?.stop() })

const PHONE = { width: 402, height: 874 }
const phone = () => f.page(PHONE, { theme: 'dark' }, { touch: true, ios: true })
const box = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } })
const hold = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + r.height / 2 })) })
/** How many px up and down its middle a finger may land and still press it. */
const tall = (l: Locator) => l.evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = Math.round(r.y + r.height / 2), own = (d: number) => el.contains(document.elementFromPoint(x, y + d))
  let up = 0, down = 0
  while (up < 30 && own(-up - 1)) up++
  while (down < 30 && own(down + 1)) down++
  return own(0) ? up + down + 1 : 0
})

test.skipIf(!behaviour)('a table in the Workspace: its filter is a field a finger can use, clear of the edge', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Orders' })
  await thread.send({ content: 'The orders', files: [{ attachment: Buffer.from('month,orders\nJanuary,31\nFebruary,28\n'), name: 'orders.csv' }] })
  const p = await phone()
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: /^Workspace/ }).tap()
    const field = p.locator('.look-filter > label')
    await field.waitFor()
    await p.waitForTimeout(500)
    const [bar, glass, input, head] = await Promise.all([box(p.locator('.look-filter')), box(field.locator('svg')), box(field.locator('input')), box(p.locator('.ws-table th button').first())])
    expect(glass.left - bar.left, 'the glass stands clear of the edge').toBeGreaterThanOrEqual(12)
    expect(input.left - glass.right, 'and of the words').toBeGreaterThanOrEqual(4)
    expect(input.height).toBeGreaterThanOrEqual(44)
    expect(head.height, 'a column that sorts').toBeGreaterThanOrEqual(44)
  } finally { await p.context().close() }
}, 60_000)
