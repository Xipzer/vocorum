// An iPad: + opens the add drawer under the box (the bar of Photos, Files and the rest; with the
// iPhone app's library, the photo grid too), across the chat's column as the box is, down to the
// screen's foot. It ran the screen's whole width, over the channel list and its user panel (Astra's
// iPad pass, 18 Dec).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: + opens the add drawer across the chat's column, and closes it again`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const plus = p.getByRole('button', { name: 'Add to message' })
    await plus.tap()
    const sheet = p.locator('.attach-sheet')
    await sheet.waitFor()
    expect((await p.locator('.attach-bar').getByRole('button').allInnerTexts()).map((t) => t.trim())).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
    // Across the chat, inside its line to the list.
    const chat = (await p.locator('section.chat > .chat-header').boundingBox())!
    await expect.poll(async () => { const r = (await sheet.boundingBox())!; return [Math.round(r.x), Math.round(r.width), Math.round(r.y + r.height)] }).toEqual([Math.round(chat.x), Math.round(chat.width), size.height])
    // The user panel beside it stays uncovered and answers.
    const me = p.locator('.user-panel-me')
    expect(await me.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })).toBe(true)
    expect(await plus.getAttribute('aria-expanded')).toBe('true')
    await plus.tap()
    await sheet.waitFor({ state: 'detached' })
    await p.context().close()
  }, 60_000)
}
