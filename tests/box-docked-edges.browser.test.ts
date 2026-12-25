// Everything docked above the message box (the working line, the reply bar, the command and
// suggestion lists; a phone's attachments are inside the box) takes the box's own left and right edges, on a phone too,
// where his queue panel stood 4pt right of the box (the queue panel itself: busy-agents V2).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const edges = (p: Page, sel: string) => p.evaluate((sel) => {
  const box = document.querySelector('.app > .chat .composer-box')!.getBoundingClientRect()
  return [...document.querySelectorAll<HTMLElement>(`.app > .chat .footer ${sel}`)].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left - box.left), Math.round(r.right - box.right)] })
}, sel)

for (const size of [{ width: 390, height: 844 }, { width: 440, height: 956 }]) {
  test.skipIf(!behaviour)(`phone ${size.width}: the line, reply bar and lists above the box share its edges`, async () => {
    const p = await f.page(size, {}, { touch: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.composer textarea').waitFor()
      expect(await edges(p, '> .status-line')).toEqual([[0, 0]])
      // Reply: from the message's sheet.
      const m = (await p.locator('.message').last().boundingBox())!
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: m.x + 60, y: m.y + 12 }] })
      await p.waitForTimeout(700)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await p.locator('.sheet-layer .sheet-item', { hasText: 'Reply' }).tap()
      await p.getByText('Replying to').waitFor()
      expect(await edges(p, '.footer-line'), 'reply bar').toEqual([[0, 0]])
      // The command list.
      await p.locator('.composer textarea').fill('/')
      await p.locator('.palette').first().waitFor()
      expect(await edges(p, '.palette'), 'command list').toEqual([[0, 0]])
    } finally { await p.context().close() }
  }, 60_000)
}

const IPAD = { width: 1032, height: 1376 }
test.skipIf(!behaviour)('iPad: the command, people and emoji lists take the box\'s own edges, in its shape', async () => {
  const p = await f.page(IPAD, {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await box.waitFor()
    for (const [typed, corner] of [['/', '16px'], ['@', '12px'], [':smi', '12px']] as const) {
      await box.fill('')
      await box.pressSequentially(typed)
      await p.locator('.palette').first().waitFor()
      expect(await p.evaluate(() => {
        const box = document.querySelector('.app > .chat .footer')!.getBoundingClientRect(), list = document.querySelector('.app > .chat .palette')!
        const r = list.getBoundingClientRect()
        return [r.left - box.left, r.right - box.right, getComputedStyle(list).borderTopLeftRadius]
      }), typed).toEqual([0, 0, corner])
    }
  } finally { await p.context().close() }
}, 60_000)
