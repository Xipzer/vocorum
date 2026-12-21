// For a server with no picture the fill in Dark is #222225, the rail's button colour.
// Hover fills it with the accent. Vocorum's theme has no
// rail button colour and keeps its third surface.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['dark', 'vocorum', 'light', 'onyx', 'ash'] as const) test.skipIf(!behaviour)(`a computer, ${theme}: the rail's own tiles`, async () => {
  const p = await f.page({ width: 1600, height: 1000 }, { theme })
  try {
    await rewriteState(p, s => ({ ...s, guilds: [...s.guilds, { id: '3001', name: 'Grey Stone', icon: null }] }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const home = p.locator('.rail .rail-item[aria-label="Direct messages"] .rail-guild.rail-home')
    const plain = p.locator('.rail .rail-item:not(.active) .rail-guild:not(.has-icon, .rail-home)').first()
    await home.waitFor()
    await plain.waitFor()
    const fill = (l: typeof home) => l.evaluate(el => getComputedStyle(el).backgroundColor)
    const bg3 = await p.evaluate(() => { const i = document.createElement('i'); i.style.color = 'var(--bg-3)'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c })
    const want = theme === 'dark' ? 'rgb(34, 34, 37)' : bg3
    expect(await fill(home)).toBe(want)
    expect(await home.evaluate(el => {
      const box = el.getBoundingClientRect()
      const mark = el.querySelector('svg')!.getBoundingClientRect()
      return [box.width, box.height, getComputedStyle(el).borderRadius, mark.width, mark.height, getComputedStyle(el.querySelector('path')!).stroke]
    })).toEqual([40, 40, '12px', 40, 40, theme === 'light' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)'])
    expect(await fill(plain)).toBe(want)
    await p.mouse.move(800, 500)
    await plain.hover()
    await expect.poll(() => fill(plain)).not.toBe(want)
    const accent = await fill(plain)
    await home.hover()
    await expect.poll(() => fill(home)).toBe(accent)
    await home.click()
    await p.mouse.move(800, 500)
    await p.locator('.rail-item.active .rail-home').waitFor()
    expect(await fill(home)).toBe(accent)
  } finally { await p.context().close() }
}, 60_000)
