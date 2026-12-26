// A start knows its theme and the colour of the browser's bar without reading the thousands of rules of the style sheets
// (themes.ts names both). The names and the sheets must then say the same.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const at = (p: Page) => p.evaluate(() => ({
  theme: document.documentElement.dataset['theme'] ?? 'vocorum',
  bar: document.querySelector('meta[name="theme-color"]')!.getAttribute('content'),
  sheet: getComputedStyle(document.documentElement).getPropertyValue('--theme-color').trim() || getComputedStyle(document.documentElement).getPropertyValue('--bg-1').trim(),
  ground: getComputedStyle(document.documentElement).getPropertyValue('--bg-1').trim(),
  read: (window as unknown as { sheetsRead: number }).sheetsRead,
}))

test.skipIf(!ready)('a start reads no style sheet for its theme, and every bar is the colour its sheet names', async () => {
  const p = await f.page('phone', { theme: null })
  try {
    await p.addInitScript(() => {
      const held = window as unknown as { sheetsRead: number }, rules = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'cssRules')!
      held.sheetsRead = 0
      Object.defineProperty(CSSStyleSheet.prototype, 'cssRules', { ...rules, get() { held.sheetsRead++; return rules.get!.call(this) } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const grounds = new Set<string>()
    // Vocorum's own, Discord's four, a name a theme had before, and one nobody knows.
    for (const [stored, shown] of [['vocorum', 'vocorum'], ['light', 'light'], ['ash', 'ash'], ['dark', 'dark'], ['onyx', 'onyx'], ['og', 'dark'], ['nobody', 'dark']] as const) {
      await p.evaluate((theme) => localStorage.setItem('theme', theme), stored)
      await p.reload()
      await p.locator('.chat .message').last().waitFor()
      const now = await at(p)
      expect({ stored, theme: now.theme, bar: now.bar, read: now.read }).toEqual({ stored, theme: shown, bar: now.sheet, read: 0 })
      grounds.add(now.ground)
    }
    expect(grounds.size).toBe(5)
    // A light device with "Same as device" takes Light's, and the chosen one again as it turns dark.
    await p.evaluate(() => { localStorage.setItem('theme', 'onyx'); localStorage.setItem('themeAuto', 'on') })
    await p.emulateMedia({ colorScheme: 'light' })
    await p.reload()
    await expect.poll(async () => { const { theme, bar, sheet } = await at(p); return [theme, bar === sheet] }).toEqual(['light', true])
    await p.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(async () => { const { theme, bar, sheet } = await at(p); return [theme, bar === sheet] }).toEqual(['onyx', true])
  } finally { await p.context().close() }
}, 90_000)
