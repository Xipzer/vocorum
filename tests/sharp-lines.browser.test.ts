// On a screen that has no whole number of dots for a pixel of ours (Windows at 125 and 150 %, a page made larger), lines of one
// kind are of one strength, whatever row they stand in.
import sharp from 'sharp'
import { expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { behaviour, startFold } from './fold-kit.ts'

/** Each line's strength, in dots of the screen: how many differ from the ground it stands on. */
async function strengths(lines: Locator, scale: number) {
  const p = lines.page(), at = await lines.evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top } }))
  const { data, info } = await sharp(await p.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return at.filter(({ y }) => y > 8 && y < info.height / scale - 8).map(({ x, y }) => {
    const dot = (row: number) => [...data.subarray((row * info.width + Math.round(x * scale)) * 3).subarray(0, 3)].join()
    const from = Math.round((y - 3) * scale), ground = dot(from)
    return Array.from({ length: Math.round(6 * scale) }, (_, i) => dot(from + i)).filter((c) => c !== ground).length
  })
}

for (const scale of [1.25, 1.5]) test.skipIf(!behaviour)(`the lines of a list are of one strength at ${scale * 100} %`, async () => {
  const f = await startFold({ glass: { width: 1280, height: 720, scale } })
  try {
    const p = await f.page('desktop', { theme: 'dark' })
    expect(await p.evaluate(() => devicePixelRatio)).toBe(scale)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+,')
    const groups = p.locator('.settings-nav-group + .settings-nav-group')
    await groups.first().waitFor()
    // Wherever they come to stand.
    const read: number[] = []
    for (const by of [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4]) {
      await groups.first().evaluate((el, by) => { el.parentElement!.style.paddingTop = `${20 + by}px` }, by)
      read.push(...await strengths(groups, scale))
    }
    expect(read.length).toBeGreaterThan(7)
    expect(new Set(read)).toEqual(new Set([1]))
  } finally { await f.stop() }
}, 90_000)

// A border is a whole dot of the screen, more than a pixel of ours on a page made smaller: his bar lost its last pixel by that, and
// with it Agents, Machines and the Inbox to its More.
for (const scale of [0.9, 0.67]) test.skipIf(!behaviour)(`his bar keeps its buttons at ${scale * 100} %`, async () => {
  const f = await startFold({ glass: { width: 1500, height: 900, scale } })
  try {
    const p = await f.page('desktop', { theme: 'dark' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const one of ['agents', 'machines', 'inbox']) expect(await p.locator(`.user-panel > .${one}-button`).isVisible()).toBe(true)
    expect(await p.locator('.user-panel > .user-panel-more').isVisible()).toBe(false)
  } finally { await f.stop() }
}, 60_000)

// The system's three buttons of a Mac's window end 66 points from its left and stand 32 high, whatever the size of the page under them.
test.skipIf(!behaviour)('on a Mac the arrows and the bar keep clear of the window\u2019s own buttons on a page made smaller', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', { theme: 'dark' }, { windows: true })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const at = (zoom: number) => p.evaluate((zoom) => {
      const page = document.documentElement
      page.dataset['chrome'] = 'mac'
      page.style.setProperty('--page-zoom', `${zoom}`)
      const bar = document.querySelector('.titlebar')!.getBoundingClientRect(), back = document.querySelector('.history-buttons button')!.getBoundingClientRect()
      return { high: Math.round(bar.height * zoom), left: Math.round(back.left * zoom), middle: Math.round((back.top + back.height / 2 - bar.height / 2) * 10) || 0, under: document.querySelector('.app')!.getBoundingClientRect().top - bar.bottom }
    }, zoom)
    for (const zoom of [0.5, 0.75, 1]) expect(await at(zoom)).toEqual({ high: 32, left: 82, middle: 0, under: 0 })
    expect(await at(2)).toEqual({ high: 64, left: 82, middle: 0, under: 0 })
  } finally { await f.stop() }
}, 60_000)
