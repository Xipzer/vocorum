// The phone and iPad thread header's back control reads as Discord's: a whole left arrow, and the count of what
// waits elsewhere in a pill over its tail, cut out of it by a ring of the header's own ground (captures of 5 Dec, 008
// and 024: the arrow from 19, the pill from 27 and 32 down, 16 tall). Checked as a browser and as the app: nothing clips
// the arrow, and its head and the end of its shaft stay clear of the pill.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, MODES, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: ThreadChannel
let other: ThreadChannel

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'Back arrow' })
  await thread.send('The thread he is reading')
  // Unread elsewhere with a mention: the back badge counts it.
  other = await f.demo.kimaki.threads.create({ name: 'Elsewhere' })
  for (let i = 0; i < 4; i++) await other.send(`<@${f.owner}> waiting ${i}`)
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

// FILM_STILLS=<folder>: the header's corner, for the strip against Discord.
const stills = process.env['FILM_STILLS']

const geometry = (p: Page) => p.evaluate(() => {
  const button = document.querySelector('.app > .chat > .chat-header .icon-button.menu')!
  const svg = button.querySelector('svg.phone-only')!
  const path = svg.querySelector('path')!
  const badge = button.querySelector('.back-badge')
  // The glyph as drawn: the path's box with its stroke, in the page.
  const glyph = path.getBoundingClientRect()
  const half = parseFloat(getComputedStyle(path).strokeWidth || getComputedStyle(svg).strokeWidth) / 2 * (svg.getBoundingClientRect().width / 24)
  const g = { left: glyph.left - half, top: glyph.top - half, right: glyph.right + half, bottom: glyph.bottom + half }
  // Every box between the glyph and the page that clips what it holds.
  const clips: Array<{ name: string; left: number; top: number; right: number; bottom: number }> = []
  for (let el: Element | null = svg; el && el !== document.body; el = el.parentElement) {
    const s = getComputedStyle(el)
    if (el === svg || s.overflow !== 'visible' || s.clipPath !== 'none') {
      const r = el.getBoundingClientRect()
      clips.push({ name: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`, left: r.left, top: r.top, right: r.right, bottom: r.bottom })
    }
  }
  const b = badge?.getBoundingClientRect()
  return { glyph: g, clips, badge: b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null, text: badge?.textContent ?? '' }
})

for (const [name, mode] of MODES)
  test.skipIf(!behaviour)(`a phone as ${name}: the back arrow is whole and the count lies over its tail, cut out of it`, async () => {
    const p = await f.page('phone', {}, { touch: true, ...mode })
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator('.app > .chat .chat-history .message').first().waitFor()
      await p.locator('.app > .chat > .chat-header .back-badge').waitFor()
      const g = await geometry(p)
      if (stills) await p.screenshot({ path: `${stills}/x089-${mode.ios ? 'app' : 'browser'}.png`, clip: { x: 0, y: 0, width: 390, height: 80 } })
      for (const c of g.clips) {
        expect(g.glyph.left, `glyph inside ${c.name}`).toBeGreaterThanOrEqual(c.left - 0.5)
        expect(g.glyph.top, `glyph inside ${c.name}`).toBeGreaterThanOrEqual(c.top - 0.5)
        expect(g.glyph.right, `glyph inside ${c.name}`).toBeLessThanOrEqual(c.right + 0.5)
        expect(g.glyph.bottom, `glyph inside ${c.name}`).toBeLessThanOrEqual(c.bottom + 0.5)
      }
      expect(g.glyph.right - g.glyph.left).toBeGreaterThanOrEqual(15)
      const b = g.badge!, shaft = (g.glyph.top + g.glyph.bottom) / 2
      expect(Math.abs(g.glyph.left - 19), `arrow ${JSON.stringify(g.glyph)}`).toBeLessThanOrEqual(1)
      expect([b.left, b.bottom - b.top]).toEqual([27, 16])
      expect(b.top - shaft, 'the shaft runs clear over the pill and its ring').toBeGreaterThanOrEqual(3)
      expect(await p.locator('.app > .chat > .chat-header').evaluate((el) => {
        const badge = el.querySelector('.back-badge')!
        return getComputedStyle(badge).boxShadow.startsWith(getComputedStyle(el).backgroundColor)
      }), "the ring is the header's ground").toBe(true)
    } finally {
      await p.context().close()
    }
  }, 90_000)
