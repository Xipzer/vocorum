// Appearance's theme rows as Discord's (SET-008, Discord's Windows app: us-10-appearance-theme):
// Default Themes and Color Themes are one kind of swatch, a plain 48 square 8 apart, named in its
// tooltip and to a screen reader, never under it, with the one in use named beside the row's heading
// (a finger has no tooltip); Color Themes is a part of the Themes section,
// not a section of its own. On a phone the columns reach both edges. The check badge and the
// keyboard ring stay in sight in every theme.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const THEMES = ['Vocorum', 'Light', 'Ash', 'Dark', 'Onyx']

const appearance = async (p: Page, phone: boolean) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
  await p.getByRole('radiogroup', { name: 'Colour theme' }).waitFor()
}

// Each swatch: its box, its fill, the words drawn in it, its name.
const swatches = (p: Page, group: string) => p.getByRole('radiogroup', { name: group, exact: true }).locator('label').evaluateAll((all) => all.map((l) => {
  const tile = l.querySelector('.settings-theme-tile')!, r = tile.getBoundingClientRect(), s = getComputedStyle(tile)
  return { x: r.left, y: r.top, w: r.width, h: r.height, radius: s.borderRadius, image: s.backgroundImage, text: (l as HTMLElement).innerText.trim(), title: l.getAttribute('title'), name: l.querySelector('input')!.getAttribute('aria-label'), section: l.closest('section') }
}))

// Whether a point is drawn by `el` (or inside it), not covered or cut off by a scroller.
const shows = (p: Page, selector: string, at: 'centre' | 'ring') => p.locator(selector).first().evaluate((el, at) => {
  const r = el.getBoundingClientRect()
  const points = at === 'centre' ? [[r.left + r.width / 2, r.top + r.height / 2]] : [[r.left - 7, r.top + r.height / 2], [r.right + 7, r.top + r.height / 2]]
  return points.every(([x, y]) => {
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
      const b = a.getBoundingClientRect()
      if (x! < b.left || x! > b.right || y! < b.top || y! > b.bottom) return false
    }
    return x! >= 0 && y! >= 0 && x! <= innerWidth && y! <= innerHeight
  })
}, at)

for (const size of ['phone', 'windows'] as const)
  for (const theme of ['vocorum', 'dark'])
    test.skipIf(!behaviour)(`${size} ${theme}: the themes and colour themes are one row kind, Discord's 48 square 8 apart, named in the tooltip`, async () => {
      const phone = size === 'phone'
      const p = await f.page(phone ? 'phone' : { width: 1600, height: 1000 }, { theme }, phone ? { touch: true, ios: [...IOS_APP_FEATURES, 'app-icon'] } : { windows: true })
      try {
        await appearance(p, phone)
        const looks = await swatches(p, 'Theme'), colours = await swatches(p, 'Colour theme')
        expect(looks.map((s) => s.name)).toEqual(THEMES)
        expect(looks.map((s) => s.title)).toEqual(THEMES)
        expect(looks.map((s) => s.text), 'no name under a theme').toEqual(THEMES.map(() => ''))
        for (const s of [...looks, ...colours]) expect([Math.round(s.w), Math.round(s.h)], s.name!).toEqual([48, 48])
        expect(looks.map((s) => s.image), 'a plain square, no drawing in it').toEqual(THEMES.map(() => 'none'))
        expect(new Set([...looks, ...colours].map((s) => s.radius)).size, 'one shape').toBe(1)
        // One section: Colour themes is its part, with no row of its own in the nav.
        expect(await p.getByRole('radiogroup', { name: 'Colour theme' }).evaluate((g) => g.closest('section') === document.querySelector('[role=radiogroup][aria-label="Theme"]')!.closest('section'))).toBe(true)
        expect(await p.locator('.settings-heading', { hasText: /^Colour themes$/ }).count()).toBe(0)
        // The rows' steps: 8 between squares on a computer; on a phone the columns reach both edges
        // of the content, the same columns for both lists.
        const steps = (row: typeof looks) => row.slice(1).flatMap((s, i) => Math.round(s.y) === Math.round(row[i]!.y) ? [Math.round((s.x - row[i]!.x - row[i]!.w) * 10) / 10] : [])
        const box = await p.getByRole('radiogroup', { name: 'Colour theme' }).evaluate((g) => { const r = g.getBoundingClientRect(); return { left: r.left, right: r.right } })
        if (phone) {
          const gaps = steps(colours)
          expect(Math.max(...gaps) - Math.min(...gaps), 'even columns').toBeLessThan(0.6)
          expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8)
          expect(Math.round(colours[0]!.x - box.left)).toBe(0)
          expect(Math.round(box.right - Math.max(...colours.map((s) => s.x + s.w))), 'the last column at the edge').toBe(0)
          expect(looks.map((s) => Math.round(s.x)), 'the same columns').toEqual(colours.slice(0, looks.length).map((s) => Math.round(s.x)))
        } else {
          for (const gap of [...steps(looks), ...steps(colours)]) expect(gap).toBe(8)
        }
      } finally { await p.context().close() }
    }, 120_000)

// The tick on the chosen square and the keyboard's ring around a focused one, in every theme.
for (const size of ['phone', 'windows'] as const)
  test.skipIf(!behaviour)(`${size}: the chosen square's tick and the keyboard ring are in sight in every theme`, async () => {
    const phone = size === 'phone'
    const p = await f.page(phone ? 'phone' : { width: 1600, height: 1000 }, {}, phone ? { touch: true, ios: [...IOS_APP_FEATURES, 'app-icon'] } : { windows: true })
    try {
      await appearance(p, phone)
      const row = p.getByRole('radiogroup', { name: 'Theme', exact: true })
      // By its radio: a tooltip that was up keeps the name in place of the title.
      const square = (name: string) => row.locator('label', { has: p.getByRole('radio', { name, exact: true }) })
      // Each square is its own theme's chat colour: Light's is light, the others dark, none the page behind it.
      expect(await row.locator('.settings-theme-tile').evaluateAll((all) => all.map((t) => getComputedStyle(t).backgroundColor))).toEqual(['rgb(13, 13, 16)', 'rgb(251, 251, 251)', expect.stringMatching(/^rgb\(/), expect.stringMatching(/^rgb\(/), 'rgb(0, 0, 0)'])
      // Ours alone carries the V, in the middle of its square; it is still told as Vocorum.
      const marks = await row.locator('label').evaluateAll((all) => all.map((l) => {
        const v = l.querySelector('.settings-theme-tile > svg:not(.settings-theme-check) path')?.getBoundingClientRect(), t = l.querySelector('.settings-theme-tile')!.getBoundingClientRect()
        return v ? [v.left + v.width / 2 - t.left - t.width / 2, v.top + v.height / 2 - t.top - t.height / 2].map((n) => Math.round(Math.abs(n) * 2) / 2) : null
      }))
      expect(marks).toEqual([[0, 0], null, null, null, null])
      expect(await row.getByRole('radio').first().getAttribute('aria-label')).toBe('Vocorum')
      // The colour themes' note is one line on a phone.
      const note = p.locator('.settings-subhead + .settings-note')
      expect(await note.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeCloseTo(1, 1)
      for (const name of THEMES) {
        await square(name).click()
        await expect.poll(() => row.getByRole('radio', { name, exact: true }).isChecked()).toBe(true)
        await expect.poll(() => p.locator('.settings-subhead').allInnerTexts()).toEqual([`Default themes${name}`, 'Colour themesNone'].map((t) => expect.stringMatching(new RegExp(t.replace('themes', 'themes\\s*')))))
        // The last square of a row is where a tick or ring would be cut off.
        for (const group of ['Theme', 'Colour theme']) {
          const last = p.getByRole('radiogroup', { name: group, exact: true }).locator('label').last()
          if (group === 'Colour theme') {
            await last.click()
            expect(await p.locator('.settings-subhead-value').last().innerText()).toBe(await last.getAttribute('title') ?? await last.getAttribute('data-tip'))
          }
          const check = `[role=radiogroup][aria-label="${group}"] .settings-theme.on .settings-theme-check`
          expect(await shows(p, check, 'centre'), `${name}: ${group} tick`).toBe(true)
          const colours = await p.locator(check).evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.stroke] })
          expect(colours[0], `${name}: the tick stands out`).not.toBe(colours[1])
        }
        // A colour theme brings its own base: back to this theme, with no colour theme.
        await p.getByRole('radiogroup', { name: 'Colour theme' }).locator('label').first().click()
        await square(name).click()
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset['theme'] ?? 'vocorum')).toBe(name.toLowerCase())
        // The keyboard's ring: Tab back onto the row's chosen theme.
        await row.getByRole('radio', { name, exact: true }).focus()
        await p.keyboard.press('Shift+Tab')
        await p.keyboard.press('Tab')
        const focused = '[role=radiogroup][aria-label="Theme"] .settings-theme:has(input:focus-visible) .settings-theme-tile'
        expect(await p.locator(focused).evaluate((t) => { const s = getComputedStyle(t); return [s.outlineStyle, s.outlineWidth, s.outlineColor !== getComputedStyle(t.closest('.settings-layer') ?? document.body).backgroundColor] }), `${name}: ring`).toEqual(['solid', '2px', true])
        expect(await shows(p, focused, 'ring'), `${name}: ring in sight`).toBe(true)
      }
    } finally { await p.context().close() }
  }, 120_000)
