// An iPad with a hardware keyboard (his Smart Keyboard): Enter sends and Shift+Enter is a new line,
// as on Discord and a desktop. With the on-screen keyboard up, Return stays a new line, as on a phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: a hardware keyboard's Enter sends, Shift+Enter is a new line; with the on-screen keyboard up Return is a new line`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await box.tap()
    const word = `From the Smart Keyboard ${size.width}`
    await box.fill(word)
    await p.keyboard.press('Shift+Enter')
    expect(await box.inputValue()).toBe(`${word}\n`)
    await p.keyboard.press('Enter')
    await p.locator('.message', { hasText: word }).waitFor()
    await expect.poll(() => box.inputValue()).toBe('')
    // The on-screen keyboard up (the app says so, as its shell does): Return is a new line.
    await p.evaluate(() => { const r = document.documentElement; r.style.setProperty('--kb-height', '400px'); r.dataset['kb'] = 'open' })
    await box.fill('Two lines')
    await p.keyboard.press('Enter')
    expect(await box.inputValue()).toBe('Two lines\n')
    await p.context().close()
  }, 60_000)
}
