// Where the caret is after words were put in the message box for him: at once, not a frame later.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })
const box = (p: Page) => p.locator('.composer textarea')
const caret = (p: Page) => box(p).evaluate((el: HTMLTextAreaElement) => [document.activeElement === el, el.selectionStart, el.selectionEnd, el.value])

test.skipIf(!behaviour)('words sent back to the box are written on from their end, though no frame is drawn', async () => {
  const p = await f.page('desktop')
  const thread = f.demo.website.id
  try {
    await f.go(p, `#/c/${thread}`)
    await box(p).fill('First')
    await box(p).evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(0, 0); el.blur() })
    await p.evaluate((thread) => {
      window.requestAnimationFrame = () => 0
      window.dispatchEvent(new CustomEvent('vocorum:send-again', { detail: { thread, text: 'Second' } }))
    }, thread)
    await expect.poll(() => caret(p), { timeout: 3_000 }).toEqual([true, 12, 12, 'First\nSecond'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an emoji, a name and a format put in the middle leave the caret where writing goes on', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const middle = async (typed: string) => {
      await box(p).fill('left  right')
      await box(p).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5))
      await box(p).pressSequentially(typed)
      await p.locator('.suggest [role=option]').first().waitFor()
      await box(p).press('Enter')
      await box(p).pressSequentially('!')
    }
    await middle(':heart_hands')
    expect(await box(p).inputValue()).toBe('left 🫶 ! right')
    await middle('@every')
    expect(await box(p).inputValue()).toBe('left @everyone ! right')
    await box(p).fill('left middle right')
    await box(p).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 11))
    await box(p).press('ControlOrMeta+b')
    await expect.poll(() => caret(p)).toEqual([true, 7, 13, 'left **middle** right'])
  } finally { await p.context().close() }
}, 60_000)
