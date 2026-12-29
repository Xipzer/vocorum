// A chosen accent holds in every theme, so it can be nearly the colour of the page it is drawn on
// (White on Light, a near-black of his own on Dark). What it draws there must still be seen: the
// focus ring, a switch that is on, the open server's initial, the send arrow.
import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Rgb = [number, number, number]
const lum = (c: Rgb) => { const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: Rgb, b: Rgb) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
/** The colour drawn at a point of the page, in CSS pixels. */
async function drawn(p: Page, x: number, y: number): Promise<Rgb> {
  const { data } = await sharp(await p.screenshot({ clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 }, animations: 'disabled' })).resize(1, 1).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return [data[0]!, data[1]!, data[2]!]
}
const painted = (p: Page, sel: string, prop: 'color' | 'backgroundColor') => p.locator(sel).first().evaluate((el, prop) => {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  c.fillStyle = getComputedStyle(el)[prop]
  c.fillRect(0, 0, 1, 1)
  return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3) as [number, number, number]
}, prop)

const looks: Array<[theme: string, accent: string]> = [['ash', 'blurple'], ['ash', 'violet'], ['light', 'white'], ['light', '#ffe600'], ['light', 'cyan'], ['dark', '#101014'], ['vocorum', '#101014'], ['onyx', '#000000'], ['dark', 'white'], ['dark', '#ffe600']]
for (const [theme, accentColour] of looks) {
  test.skipIf(!behaviour)(`${accentColour} on ${theme}: what the accent draws is seen`, async () => {
    const p = await f.page({ width: 1440, height: 900 }, { theme, accentColour })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      // The open server's initial, and the arrow on Send.
      expect(contrast(await painted(p, '.rail-item.active .rail-guild', 'color'), await painted(p, '.rail-item.active .rail-guild', 'backgroundColor')), 'server initial').toBeGreaterThan(4.5)
      // A computer's message box has no Send: stand one in it.
      await p.evaluate(() => { const b = document.createElement('button'); b.className = 'send'; b.id = 'sample-send'; document.querySelector('.composer')!.append(b) })
      expect(contrast(await painted(p, '#sample-send', 'color'), await painted(p, '#sample-send', 'backgroundColor')), 'send arrow').toBeGreaterThan(1.5)
      await p.locator('#sample-send').evaluate((el) => el.remove())

      await p.getByRole('button', { name: 'Open settings' }).first().click()
      await p.locator('.settings-nav-item', { hasText: /^Accessibility$/ }).click()
      const toggle = p.getByRole('switch', { name: 'Reduce motion' })
      if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click()
      await toggle.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      // Come to it with the keyboard, so the ring shows (WebKit too).
      await toggle.focus()
      await p.keyboard.press('Shift+Tab')
      await p.keyboard.press('Tab')
      await p.waitForTimeout(100)
      const at = await toggle.evaluate((el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { x: r.left, y: r.top, w: r.width, h: r.height, off: parseFloat(s.outlineOffset), line: parseFloat(s.outlineWidth), focused: document.activeElement === el } })
      expect(at.focused).toBe(true)
      const page = await drawn(p, at.x - at.off - at.line - 6, at.y + at.h / 2)
      const ring = await drawn(p, at.x + at.w / 2, at.y - at.off - at.line / 2)
      expect(contrast(ring, page), `focus ring ${ring} on ${page}`).toBeGreaterThanOrEqual(3)
      const track = await drawn(p, at.x + 8, at.y + at.h / 2)
      expect(contrast(track, page), `switch ${track} on ${page}`).toBeGreaterThanOrEqual(3)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

test.skipIf(!behaviour)('an accent already seen is drawn as it was picked', async () => {
  for (const [theme, accentColour, want] of [['dark', 'pink', [255, 46, 136]], ['vocorum', 'cyan', [0, 210, 255]], ['dark', 'blurple', [88, 101, 242]], ['light', 'blurple', [88, 101, 242]], ['dark', 'violet', [139, 92, 246]], ['light', null, [88, 101, 242]], ['vocorum', null, [0, 210, 255]]] as const) {
    const p = await f.page({ width: 1440, height: 900 }, { theme, ...(accentColour && { accentColour }) })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const mark = await p.evaluate(() => {
        const el = document.createElement('i'); el.style.color = 'var(--accent-mark)'; document.body.append(el)
        const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        c.fillStyle = getComputedStyle(el).color; c.fillRect(0, 0, 1, 1); el.remove()
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3)
      })
      for (const i of [0, 1, 2]) expect(Math.abs(mark[i]! - want[i]!), `${theme} ${accentColour}: ${mark}`).toBeLessThanOrEqual(1)
    } finally {
      await p.context().close()
    }
  }
}, 60_000)

test.skipIf(!behaviour)('Ash draws its accent as light as its grey cards need, chosen or not', async () => {
  for (const accentColour of [null, 'blurple', 'violet']) {
    const p = await f.page({ width: 1440, height: 900 }, { theme: 'ash', ...(accentColour && { accentColour }) })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.evaluate(() => { const el = document.createElement('i'); el.id = 'sample'; el.style.cssText = 'color: var(--accent-mark); background: var(--group)'; document.body.append(el) })
      expect(contrast(await painted(p, '#sample', 'color'), await painted(p, '#sample', 'backgroundColor')), `${accentColour}`).toBeGreaterThanOrEqual(2.9)
    } finally {
      await p.context().close()
    }
  }
}, 60_000)
