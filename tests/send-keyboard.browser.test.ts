// The keyboard stays up through Send on an iPhone and an iPad, as Discord's: what is pressed in the message box beside its
// field leaves the caret where it is. There the focus goes with the mouse press the browser makes of a tap, and only a
// refused `mousedown` holds it. A refused `pointerdown`, which holds it here, does not: the page is made to let go on one,
// as an iPhone does. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { bot } = f.demo
  await bot.application!.commands.create({ name: 'greet', description: 'Say hello', options: [
    { type: 3, name: 'who', description: 'who to greet', required: true }, { type: 3, name: 'words', description: 'what to say' },
  ] }, bot.guilds.cache.first()!.id)
}, 120_000)
afterAll(async () => { await f?.stop() })

const box = (p: Page) => p.locator('.composer textarea')
const typing = (p: Page) => box(p).evaluate((el) => el === document.activeElement)
const SCREENS = [['an iPhone', { width: 390, height: 844 }], ['an iPad', { width: 1032, height: 1376 }]] as const

for (const [device, size] of SCREENS) {
  const open = async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    await p.addInitScript(() => window.addEventListener('pointerdown', (e) => {
      if (e.defaultPrevented && e.pointerType !== 'mouse') (document.activeElement as HTMLElement | null)?.blur()
    }))
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await box(p).tap()
    return p
  }

  test.skipIf(!behaviour)(`${device}: three messages one after the other, the box never left`, async () => {
    const p = await open()
    try {
      for (const n of [1, 2, 3]) {
        const words = `Sent ${n} from ${device}`
        await box(p).fill(words)
        await p.locator('.composer .send').tap()
        await p.locator('.chat-history .markdown', { hasText: words }).waitFor()
        expect(await box(p).inputValue()).toBe('')
        expect(await typing(p), `after message ${n}`).toBe(true)
      }
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${device}: a tap in the box beside its field, and a file taken out again, leave the caret`, async () => {
    const p = await open()
    try {
      await p.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('a line') })
      const cross = p.locator('.upload-thumb-remove')
      await cross.waitFor()
      await box(p).tap()
      await cross.tap()
      await cross.waitFor({ state: 'detached' })
      expect(await typing(p), 'after the file was taken out').toBe(true)
      const at = await p.locator('.composer').evaluate((el) => {
        const r = el.getBoundingClientRect()
        for (let x = r.left + 2; x < r.right; x += 2) for (const y of [r.top + 3, r.bottom - 3]) if (document.elementFromPoint(x, y) === el) return { x, y }
        throw new Error('no ground of its own')
      })
      // By the mouse: Chromium gives a finger's tap beside a button to the button.
      await p.mouse.click(at.x, at.y)
      expect(await typing(p), 'after a tap on its own ground').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${device}: a command's options and its Run leave the caret`, async () => {
    const p = await open()
    try {
      await box(p).fill('/greet')
      await p.locator('.slash-item', { hasText: 'greet' }).first().tap()
      await expect.poll(async () => plainText(await box(p).inputValue())).toBe('/greet who: ')
      await box(p).fill('/greet who: Sam')
      await p.locator('.slash-pill', { hasText: 'words' }).tap()
      expect(await typing(p), 'after an option').toBe(true)
      await p.locator('.slash-send').tap()
      await expect.poll(() => box(p).inputValue()).toBe('')
      expect(await typing(p), 'after Run').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
}
