// The Workspace under each of the five themes reads as the theme does. The picture viewer sits on
// its own black backdrop in every theme, so its words and buttons are light in every theme, Light
// included.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx']
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let f: Fold
let files: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const w = await f.demo.kimaki.threads.create({ name: 'Pictures look' })
  await w.send({ content: 'Two pictures', files: [{ name: 'a.png', attachment: png }, { name: 'b.png', attachment: png }] })
  files = w.id
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${files}/items/shot`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.bot.token}`, 'content-type': 'image/png', 'x-ws-kind': 'doc', 'x-ws-title': 'Shot' }, body: png })
  if (!r.ok) throw new Error(`shot ${r.status}`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// In the page: the contrast of each element's words (or its own colour, for a mark) on the ground
// under it, the ground composed from every layer down to an opaque one, a ::before backdrop included.
const contrast = (els: Element[], what: 'text' | 'mark') => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1
  const cx = cv.getContext('2d', { willReadFrequently: true })!
  const rgba = (c: string) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = 'rgba(0,0,0,0)'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255] }
  const over = (t: number[], u: number[]) => [0, 1, 2].map(i => t[i]! * t[3]! + u[i]! * (1 - t[3]!)).concat(1)
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  return els.map(el => {
    const layers: number[][] = []
    for (let e: Element | null = el.parentElement; e; e = e.parentElement) {
      const b = getComputedStyle(e, '::before')
      if (b.content !== 'none' && b.position === 'absolute') { const c = rgba(b.backgroundColor); if (c[3]! > 0) layers.push(c); if (c[3] === 1) break }
      const c = rgba(getComputedStyle(e).backgroundColor); if (c[3]! > 0) layers.push(c); if (c[3] === 1) break
    }
    if (what === 'text') { const c = rgba(getComputedStyle(el).backgroundColor); if (c[3]! > 0) layers.unshift(c) }
    let g = layers.at(-1)?.[3] === 1 ? layers.pop()! : [255, 255, 255, 1]
    for (const l of layers.reverse()) g = over(l, g)
    const s = getComputedStyle(el)
    // A mark's colour: a chart shape's paint, an icon's currentColor, a swatch's fill.
    const paint = what === 'text' ? s.color : el.hasAttribute('data-series') ? (s.fill !== 'none' ? s.fill : s.stroke) : el.tagName.toLowerCase() === 'svg' ? s.color : s.backgroundColor
    const fg = over(rgba(paint), g)
    const x = lum(fg), y = lum(g)
    return { name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30) || el.className.toString(), ratio: +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2), color: s.color }
  })
}
const below = (p: Page, selector: string, min: number, what: 'text' | 'mark' = 'text') =>
  p.locator(selector).evaluateAll((els, [what]) => (window as any).contrast(els, what), [what] as const).then((rows: { name: string; ratio: number }[]) => {
    expect(rows.length, selector).toBeGreaterThan(0)
    return rows.filter(r => r.ratio < min).map(r => `${r.name} ${r.ratio}`)
  })

async function page(theme: string, size: 'desktop' | 'phone', accent?: string) {
  const p = await f.page(size, { theme, ...(accent && { accentColour: accent }) })
  await p.route('**/client/**', r => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ json: {} })))
  await p.addInitScript(`window.contrast = ${contrast.toString()}`)
  await p.addInitScript(() => { if (top === window) window.open = () => null })
  const close = async () => { await p.context().route('**/*', r => r.abort().catch(() => {})); await p.unrouteAll({ behavior: 'wait' }); await p.context().close() }
  return { p, close }
}
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
})

for (const theme of THEMES) {
  for (const size of ['desktop', 'phone'] as const) {
    test.skipIf(!behaviour)(`themes ${theme} ${size}: the picture viewer's words and buttons are light on its backdrop`, async () => {
      const { p, close } = await page(theme, size)
      try {
        await f.go(p, `#/c/${files}?w=shot`)
        await p.locator('.workspace-pop img.look-image').click({ timeout: 15_000 })
        await p.locator('.lightbox .lightbox-bar').waitFor()
        await settle(p)
        expect(await below(p, '.lightbox-name, .lightbox-meta, .lightbox-count, .lightbox-bar .viewer-action', 4.5)).toEqual([])
        expect(await below(p, '.lightbox-bar .icon-button svg, .lightbox-bar .viewer-action svg', 3)).toEqual([])
        await p.keyboard.press('Escape')
        await p.locator('.lightbox').waitFor({ state: 'detached' })
        // The chat's viewer, the same one, with its author and its arrows.
        await f.go(p, `#/c/${files}`)
        await p.locator('.chat-history img').first().click({ timeout: 10_000 })
        await p.locator(size === 'phone' ? '.lightbox .lightbox-foot' : '.lightbox .lightbox-nav').first().waitFor()
        await settle(p)
        expect(await below(p, '.lightbox-name, .lightbox-meta, .lightbox-count, :is(.lightbox-by, .lightbox-foot) :is(.lightbox-author, time), .lightbox-react, .lightbox-bar .viewer-action', 4.5)).toEqual([])
        expect(await below(p, '.lightbox-nav svg, .lightbox-bar .icon-button svg', 3)).toEqual([])
        if (size === 'desktop') {
          const next = p.locator('.lightbox-nav.next')
          await next.hover()
          await settle(p)
          expect(await below(p, '.lightbox-nav.next svg', 3)).toEqual([])
          await p.locator('.lightbox-bar .viewer-action').first().hover()
          await settle(p)
          expect(await below(p, '.lightbox-bar .viewer-action', 4.5)).toEqual([])
        }
      } finally { await close() }
    }, 40_000)
  }
}
