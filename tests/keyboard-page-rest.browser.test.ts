// A keyboard that lies over the page (the iPhone and iPad app) moves the box and the list. Nothing else is styled again
// for it: neither as it sets off, by a value the app writes on the root and every element inherits, nor as it stops, by a
// stylesheet replaced. Either had the whole page styled again, the longer the chat the later the box set off.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, atRest, behaviour, overlayOn, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const move = async (p: Page, height: number) => { await appKeyboard(p, height); await p.waitForTimeout(150); await atRest(p); await p.waitForTimeout(100) }
const sheets = (p: Page) => p.evaluate(() => (window as unknown as { __sheets: number }).__sheets)

for (const [name, size, keyboard] of [['a phone', 'phone', 336], ['an iPad', { width: 1032, height: 1376 }, 420]] as const) {
  test.skipIf(!behaviour)(`${name}: the keyboard's height goes to the root alone, and its coming and going replaces no stylesheet`, async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await p.addInitScript(() => {
        const w = window as unknown as { __sheets: number }, replace = CSSStyleSheet.prototype.replaceSync
        w.__sheets = 0
        CSSStyleSheet.prototype.replaceSync = function (text) { w.__sheets++; return replace.call(this, text) }
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await overlayOn(p)
      await p.locator('.composer textarea').first().waitFor()
      await p.locator('.composer textarea').first().focus()
      await move(p, keyboard)
      const all = await p.evaluate(() => [document.documentElement, ...document.querySelectorAll('.message, .composer, .chat-history')].map((el) => ['--kb-height', '--kb-cover'].map((x) => parseFloat(getComputedStyle(el).getPropertyValue(x)))))
      expect(all.length).toBeGreaterThan(3)
      expect(all[0]).toEqual([keyboard, keyboard])
      for (const values of all.slice(1)) expect(values).toEqual([0, 0])
      // Once for a keyboard of this height, never again.
      const once = await sheets(p)
      expect(once).toBeLessThanOrEqual(1)
      for (const height of [0, keyboard, 0, keyboard]) await move(p, height)
      expect(await sheets(p)).toBe(once)
      // Where a chat drawn now would stand: as high as this one, and with the keyboard down at its place.
      const rest = () => p.evaluate(() => { const chat = document.querySelector('.app .chat')!, bare = document.createElement('div'); bare.className = 'chat'; chat.parentElement!.append(bare); const r = getComputedStyle(bare), out = [parseFloat(r.getPropertyValue('--kb-rest')), parseFloat(r.getPropertyValue('--kb-up'))]; bare.remove(); return [...out, Math.round(-parseFloat(getComputedStyle(chat.querySelector(':scope > .chat-foot')!).translate.split(' ')[1] ?? '0'))] })
      const [lift, up, foot] = await rest()
      expect(up).toBe(keyboard)
      expect(Math.round(lift!)).toBe(foot)
      await move(p, 0)
      const [lift0, up0, foot0] = await rest()
      expect([lift0, up0, foot0! + 0]).toEqual([0, 0, 0])
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)("a phone's sheet over the keyboard: its layer alone has the height, not all that is in it, and one without its own takes the page's", async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await overlayOn(p)
    await p.locator('.chat-header .chat-title').waitFor()
    await p.locator('.composer textarea').first().focus()
    await move(p, 336)
    // What it stands at, and what is inside it: with a height of its own, then with none.
    const at = await p.evaluate(() => {
      const layer = document.createElement('div'); layer.className = 'sheet-layer phone'; layer.style.transition = 'none'
      layer.innerHTML = '<div class="sheet"><p>In it</p></div>'
      document.querySelector('.app')!.append(layer)
      const read = () => [getComputedStyle(layer).translate, getComputedStyle(layer.querySelector('p')!).getPropertyValue('--kb-over')]
      const bare = read(); layer.style.setProperty('--kb-over', '200px'); const own = read(); layer.remove()
      return { bare, own }
    })
    expect(at).toEqual({ bare: ['0px -336px', ''], own: ['0px -200px', ''] })
  } finally { await p.context().close() }
}, 60_000)
