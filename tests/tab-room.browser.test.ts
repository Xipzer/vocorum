// The last tab of a strip wider than the screen, chosen: it stands clear of the edge, as the first does.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('phone: Files, chosen in Search, keeps the room beside it', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('harbour')
    const files = p.locator('.search-tabs [role=tab]', { hasText: 'Files' })
    await files.tap()
    await expect.poll(() => files.getAttribute('aria-selected')).toBe('true')
    const room = () => files.evaluate((el) => {
      let strip = el.parentElement!
      while (strip.scrollWidth <= strip.clientWidth) strip = strip.parentElement!
      return Math.round(strip.getBoundingClientRect().right - el.getBoundingClientRect().right)
    })
    await expect.poll(room).toBeGreaterThanOrEqual(12)
  } finally { await p.context().close() }
}, 60_000)
