// The colours of an agent at work and of what waits for him: pink and the accent, as always, unless he
// picks another pair in Appearance; a pick holds in every theme, under any accent and over a reload.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const drawn = (p: Page) => p.evaluate(() => {
  const all = ['busy', 'waiting'].map((state) => {
    const dot = document.createElement('i')
    dot.className = `st ${state}`
    document.body.append(dot)
    const canvas = document.createElement('canvas').getContext('2d')!
    canvas.fillStyle = getComputedStyle(dot).backgroundColor
    canvas.fillRect(0, 0, 1, 1)
    dot.remove()
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3)
  })
  return all as [number[], number[]]
})
const PINK = [255, 46, 136], CYAN = [0, 210, 255], BLURPLE = [88, 101, 242]
const near = (got: number[], want: number[]) => { for (const i of [0, 1, 2]) expect(Math.abs(got[i]! - want[i]!), `${got} for ${want}`).toBeLessThanOrEqual(2) }

test.skipIf(!behaviour)('each pair is drawn in every theme and under a pink accent', async () => {
  for (const [theme, accentColour, activityColours, busy, waiting] of [
    ['dark', '', '', PINK, BLURPLE], ['vocorum', '', '', PINK, CYAN], ['dark', 'pink', '', CYAN, PINK],
    ['dark', '', 'blurple-pink', BLURPLE, PINK], ['dark', 'pink', 'blurple-pink', BLURPLE, PINK], ['vocorum', '', 'blurple-pink', BLURPLE, PINK],
    ['dark', '', 'pink-cyan', PINK, CYAN], ['dark', 'pink', 'pink-cyan', PINK, CYAN],
  ] as const) {
    const p = await f.page('desktop', { theme, ...(accentColour && { accentColour }), ...(activityColours && { activityColours }) })
    try {
      await f.go(p, '#/overview')
      const [b, w] = await drawn(p)
      near(b, busy)
      near(w, waiting)
    } finally { await p.context().close() }
  }
}, 120_000)

test.skipIf(!behaviour)('a pair is picked in Appearance, and the default again', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
    await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
    const pairs = p.getByRole('radiogroup', { name: 'Activity colours' })
    const on = () => pairs.locator('[aria-checked=true]').innerText()
    const shown = () => pairs.locator('.activity-pair i').evaluateAll((all) => all.map((i) => getComputedStyle(i).backgroundColor))
    const before = await shown()
    expect(await on()).toBe('Default')
    await pairs.getByRole('radio', { name: 'Blurple and pink' }).click()
    expect(await on()).toBe('Blurple and pink')
    near((await drawn(p))[0], BLURPLE)
    near((await drawn(p))[1], PINK)
    expect(await p.evaluate(() => localStorage.getItem('activityColours'))).toBe('blurple-pink')
    // Every choice still shows its own colours.
    expect(await shown()).toEqual(before)
    const shot = process.env['ACTIVITY_SHOT']
    if (shot) { await pairs.scrollIntoViewIfNeeded(); await p.waitForTimeout(400); await p.screenshot({ path: shot }) }
    await pairs.getByRole('radio', { name: 'Default' }).click()
    near((await drawn(p))[0], PINK)
    near((await drawn(p))[1], BLURPLE)
    expect(await p.evaluate(() => localStorage.getItem('activityColours'))).toBeNull()
  } finally { await p.context().close() }
}, 90_000)
