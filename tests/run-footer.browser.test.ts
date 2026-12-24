// A run's footer (web/src/RunFooter.tsx) on a phone: one row, and all of its words after a press. A computer shows all of them.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
// What the bot wrote, and what of it a phone shows.
const FEET = [
  ['main ⋅ 48m 37s ⋅ 71% ⋅ claude-opus-5-6#high ⋅ 12 bg shells', '48m ⋅ 71% ⋅ Opus 5.6 high ⋅ 12 bg shells'],
  ['reports ⋅ master ⋅ 1h 2m 9s ⋅ 71% ⋅ claude-opus-5-6 ⋅ 1 bg shell', 'reports ⋅ 1h 2m ⋅ 71% ⋅ Opus 5.6 ⋅ 1 bg shell'],
  ['the-photos-of-the-trip-to-the-coast ⋅ 54s ⋅ 11% ⋅ claude-opus-5-6 ⋅ 2 bg shells', 'the-photos-of-the-trip-to-the-coast ⋅ 54s ⋅ 11% ⋅ Opus 5.6 ⋅ 2 bg shells'],
  ['reports ⋅ 12m 59s ⋅ 71% ⋅ gemini-3-pro', 'reports ⋅ 12m ⋅ 71% ⋅ Gemini 3 Pro'],
] as const
const all = (foot: string) => foot.replace('claude-opus-5-6', 'Claude Opus 5.6').replace('gemini-3-pro', 'Gemini 3 Pro').replace('#', ' ')

for (const size of [375, 393, 'desktop'] as const) test.skipIf(!behaviour)(`a run's footer on ${size === 'desktop' ? 'a computer has all of its words' : `a phone ${size} wide is one row, and a press shows all of it`}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Trip to the coast' }), ids: string[] = []
  for (const [foot] of FEET) ids.push((await thread.send(`The photos are on the map.\n-# *${foot}*`)).id)
  const phone = size !== 'desktop', p = await f.page(phone ? { width: size, height: 812 } : size, {}, { touch: phone, ios: phone })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${ids.at(-1)} .run-footer`).waitFor()
    for (const [i, [foot, shown]] of FEET.entries()) {
      const line = p.locator(`#m-${ids[i]} .run-footer`)
      const words = () => line.evaluate((el) => {
        const seen = (e: Element): string => [...e.childNodes].map((n) => n instanceof Element ? (getComputedStyle(n).display === 'none' ? '' : seen(n)) : n.textContent).join('')
        return seen(el).trim().replace(/^⋅ /, '')
      })
      const rows = () => line.evaluate((el) => new Set([...el.children].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 12) })).size)
      expect(await words()).toBe(phone ? shown : all(foot))
      expect(await rows()).toBe(1)
      if (!phone) continue
      expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await line.locator('span', { hasText: /%$/ }).last().tap()
      expect(await words()).toBe(all(foot))
      expect(await line.locator('.run-place').first().evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
      await line.locator('span', { hasText: /%$/ }).last().tap()
      expect(await words()).toBe(shown)
    }
    // The model stays a press of its own, by its full name.
    expect(await p.locator(`#m-${ids[0]} button.model-name`).getAttribute('aria-label')).toContain('Claude Opus 5.6')
  } finally { await p.context().close() }
}, 60_000)
