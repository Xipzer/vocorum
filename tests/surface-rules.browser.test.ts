// Rules every surface keeps, read on the surfaces themselves, so a new one cannot bring an old fault
// back (recurring faults 13 and 24): no scrollbar where nothing scrolls or beside a page, and no
// list with fewer rows to a screen than Discord's.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

// Classic bars take room, as on Windows: the platform where a needless one is seen.
const classic = behaviour && engine === 'chromium'
let f: Fold
beforeAll(async () => {
  if (classic) f = await startFold({ classicScrollbars: true, args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] })
}, 120_000)
afterAll(async () => { await f?.stop() })

const needless = (p: Page) => p.evaluate(() => {
  const out: string[] = []
  for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !el.clientWidth) continue
    const style = getComputedStyle(el), scrolls = (v: string) => v === 'auto' || v === 'scroll'
    const wide = el.scrollWidth - el.clientWidth, tall = el.scrollHeight - el.clientHeight
    const name = `${el.tagName.toLowerCase()}.${el.className}`
    if (style.scrollbarWidth === 'none') continue
    // The list of channels keeps an empty, unseen lane for its bar (52-accessibility.css).
    // A bar for a rounding, not for content.
    if (scrolls(style.overflowX) && wide > 0 && wide < 4) out.push(`${name}: sideways by ${wide}`)
    if (scrolls(style.overflowY) && tall > 0 && tall < 4) out.push(`${name}: down by ${tall}`)
    if ((style.overflowX === 'scroll' && !wide || style.overflowY === 'scroll' && !tall) && !el.matches('.channel-list')) out.push(`${name}: a bar with nothing to scroll`)
    // What scrolls down and also goes sideways is a page or a list with something too wide in it.
    if (scrolls(style.overflowX) && scrolls(style.overflowY) && wide >= 4 && tall >= 4 && !el.closest('pre, code, table, textarea')) out.push(`${name}: a page that also goes sideways, by ${wide}`)
  }
  return out
})

for (const [name, size] of [['a wide window', { width: 1440, height: 900 }], ['a small window', { width: 820, height: 620 }], ['a phone', 'phone']] as const) {
  test.skipIf(!classic)(`no needless scrollbar: ${name}`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const found: Record<string, string[]> = {}
    const look = async (where: string) => { const bars = await needless(p); if (bars.length) found[where] = bars }
    try {
      for (const id of [f.demo.website.id, f.demo.kimaki.id, f.demo.thread.id]) {
        await f.go(p, `#/c/${id}`)
        await look(`chat ${id}`)
      }
      if (size !== 'phone') {
        await p.getByRole('button', { name: 'Open settings' }).first().click()
        await p.locator('.settings-nav-item').first().waitFor()
        const pages = p.locator('.settings-nav-item').filter({ hasNotText: 'Log Out' })
        for (let i = 0, n = await pages.count(); i < n; i++) {
          const page = `${i}: ${await pages.nth(i).innerText()}`
          await pages.nth(i).click()
          await p.locator('.settings-content .settings-group, .settings-content .settings-item').first().waitFor()
          await p.waitForTimeout(150)
          await look(page)
        }
      }
      expect(found).toEqual({})
    } finally { await p.context().close() }
  }, 90_000)
}

// The distance from one row to the next on Discord's desktop app at its default density
// (parity size-table.md and settings-nav.md): the rows a screen holds.
const PITCH = [
  ['.channel-list button.channel', 34],
  ['.member[data-key]', 44],
  ['.settings-nav-item', 40],
] as const
test.skipIf(!classic)('a screen holds as many rows as on Discord', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const pitch = (selector: string) => p.locator(selector).evaluateAll((rows) => {
    const tops = rows.map((r) => r.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top)
    const steps = tops.slice(1).map((t, i) => t - tops[i]!).filter((s) => s > 0)
    return steps.length ? Math.min(...steps) : 0
  })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Members' }).first().click()
    await p.locator('.member[data-key]').first().waitFor()
    const read: Record<string, number> = {}
    for (const [selector] of PITCH.slice(0, 2)) read[selector] = await pitch(selector)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-nav-item').first().waitFor()
    read[PITCH[2][0]] = await pitch(PITCH[2][0])
    for (const [selector, most] of PITCH) {
      expect(read[selector], selector).toBeGreaterThan(20)
      expect(read[selector], selector).toBeLessThanOrEqual(most)
    }
  } finally { await p.context().close() }
}, 60_000)

// A ring drawn round a control is cut by a list or a fold that hides what runs over its edge. There it is
// drawn inside the control instead (52-accessibility.css).
test.skipIf(!classic)('the keyboard’s ring is whole wherever Tab goes', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const cut = new Set<string>()
  const walk = async (steps: number) => {
    for (let i = 0; i < steps; i++) {
      await p.keyboard.press('Tab')
      const bad = await p.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body || !el.matches(':focus')) return null
        const style = getComputedStyle(el), width = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth), out = width + parseFloat(style.outlineOffset)
        if (!width || out <= 0) return null
        const r = el.getBoundingClientRect()
        for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
          const s = getComputedStyle(up), b = up.getBoundingClientRect(), left = b.left + up.clientLeft, top = b.top + up.clientTop
          const sideways = s.overflowX !== 'visible' && up.scrollWidth <= up.clientWidth && (r.left - out < left - 0.5 || r.right + out > left + up.clientWidth + 0.5)
          const upright = s.overflowY !== 'visible' && up.scrollHeight <= up.clientHeight && (r.top - out < top - 0.5 || r.bottom + out > top + up.clientHeight + 0.5)
          if (sideways || upright) return `${el.tagName.toLowerCase()}.${el.className} in ${up.tagName.toLowerCase()}.${up.className}`
          if (s.position === 'fixed') break
        }
        return null
      })
      if (bad) cut.add(bad)
    }
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await walk(45)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    for (const page of ['My Account', 'Devices', 'Appearance', 'Accessibility', 'Notifications', 'Voice & Video']) {
      await p.locator('.settings-nav-item', { hasText: new RegExp(`^${page}$`) }).click()
      await walk(40)
    }
    expect([...cut]).toEqual([])
  } finally { await p.context().close() }
}, 120_000)
