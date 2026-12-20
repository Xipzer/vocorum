// What the gone-focus cases share: where the keyboard is, and an item's control pressed by the keyboard until the item goes.
import type { Locator, Page } from 'playwright-core'
import { expect } from 'vitest'

// The page, a place that took the focus of an item gone (by its first class), or a control (by its name).
export const where = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'page'
  return a.matches('[data-live-rows]') ? `list ${a.className.split(' ')[0]}` : `control ${a.getAttribute('aria-label') ?? a.textContent?.trim().slice(0, 30) ?? ''}`
})

// The item's control pressed by the keyboard; the item goes (`items` counts down to `left`); where the keyboard is then.
export async function goneBy(p: Page, control: Locator, items: Locator, left: number) {
  await control.focus()
  await p.keyboard.press('Enter')
  await expect.poll(() => items.count()).toBe(left)
  await p.waitForTimeout(100)
  return where(p)
}
