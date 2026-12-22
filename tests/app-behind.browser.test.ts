// A dialog, Settings and the call screen take the app behind them from him: no focus, no keys, nothing read out.
// That was `inert` on the whole app, and each change of it styled and laid out every row again: about 40 ms in
// WebKit in a chat of 60, in the frame Settings opens and in the one it goes. The same page, asked in both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
let thread = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour survey' })
  thread = t.id
  for (let i = 0; i < 60; i++) await t.send(`Chart ${i} is **drawn**, see https://example.org/${i}`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const inside = (p: Page) => p.evaluate(() => Boolean(document.activeElement?.closest('.settings-layer')))
for (const kind of ['phone', 'computer'] as const)
  test.skipIf(!ready)(`${kind}: Settings takes the app behind it from him, and nothing there is styled again`, async () => {
    const p = kind === 'phone' ? await f.page('phone', {}, { ios: true, touch: true }) : await f.page({ width: 1280, height: 800 })
    try {
      await f.go(p, `#/c/${thread}`)
      await p.locator('.message').last().waitFor()
      await settle(p)
      if (kind === 'phone') {
        await p.locator('.chat-header .menu').first().tap()
        await settle(p)
        await p.locator('.sidebar .user-panel-me').tap()
        await p.locator('.sheet.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap()
      } else {
        await p.getByRole('button', { name: 'Settings', exact: true }).click()
        await p.getByRole('button', { name: 'User settings' }).click()
      }
      await p.locator('.settings-layer').waitFor()
      await settle(p)
      const root = p.locator('#root')
      expect.soft(await root.evaluate((el) => el.hasAttribute('aria-hidden') || el.hasAttribute('inert')), 'not read out').toBe(true)
      // Focus asked for by code of the app's own, twice: from the dialog, and from nowhere.
      await p.locator('.settings-layer').locator('button, input').first().focus()
      await p.evaluate(() => document.querySelector<HTMLElement>('.composer textarea')!.focus())
      expect(await inside(p), 'focus stays').toBe(true)
      await p.evaluate(() => { (document.activeElement as HTMLElement).blur(); document.querySelector<HTMLElement>('.composer textarea')!.focus() })
      expect(await p.evaluate(() => document.getElementById('root')!.contains(document.activeElement)), 'none behind').toBe(false)
      for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) { await p.keyboard.press(key); expect(await inside(p), key).toBe(true) }
      // What the change costs, against styling the whole page again.
      const cost = await p.evaluate(() => {
        const root = document.getElementById('root')!, last = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].at(-1)!, box = document.querySelector<HTMLElement>('.chat-history')!
        const names = root.getAttributeNames().filter((n) => n !== 'id' && n !== 'class' && n !== 'style'), was = names.map((n) => root.getAttribute(n)!)
        const sheet = document.head.appendChild(document.createElement('style'))
        const timed = (change: () => void) => { const from = performance.now(); change(); void getComputedStyle(last).color; void box.scrollHeight; return performance.now() - from }
        const middle = (one: () => number) => { one(); return Array.from({ length: 11 }, one).sort((a, b) => a - b)[5]! }
        let n = 0
        const page = middle(() => timed(() => { sheet.textContent = `*, *::before, *::after { --restyle: ${n++}; }` }))
        const held = middle(() => { const took = timed(() => names.forEach((a) => root.removeAttribute(a))); return took + timed(() => names.forEach((a, i) => root.setAttribute(a, was[i]!))) })
        sheet.remove()
        return { names, held, page }
      })
      expect(cost.held / cost.page, JSON.stringify(cost)).toBeLessThan(0.15)
      // Gone, the app is his again at once.
      await p.keyboard.press('Escape')
      await expect.poll(() => root.evaluate((el) => el.hasAttribute('aria-hidden') || el.hasAttribute('inert'))).toBe(false)
      await p.evaluate(() => document.querySelector<HTMLElement>('.composer textarea')!.focus())
      expect(await p.evaluate(() => document.activeElement?.matches('.composer textarea'))).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
