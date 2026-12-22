// A phone's Settings, closed, falls as Discord's does on the iPhone (its film of 5 Dec, 60 fps): off at
// once and a soft landing, and what it was opened over comes forward and clears with it, not after it.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const open = async (motion: 'no-preference' | 'reduce') => {
  const p = await f.page('phone', { theme: 'dark' })
  await p.emulateMedia({ reducedMotion: motion })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel-me').tap()
  await p.locator('.profile-dock button').tap()
  await p.locator('.settings-phone-list').waitFor()
  await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime as number)))
  return p
}
// Back, with every move it starts held at its first frame.
const shut = (p: Page) => p.evaluate(async () => {
  history.back()
  const layer = document.querySelector('.settings-layer')!
  while (layer.getAttribute('data-leaving') === null) await new Promise(requestAnimationFrame)
  for (const a of document.getAnimations()) a.pause()
})
// Where each part is at `ms`, 0 at rest and 1 gone; the profile, 0 stepped back and 1 forward.
const at = (p: Page, ms: number) => p.evaluate((ms) => {
  for (const a of document.getAnimations()) a.currentTime = Math.min(ms, Number(a.effect!.getComputedTiming().endTime))
  const layer = document.querySelector<HTMLElement>('.settings-layer')!, profile = document.querySelector('.sheet.self-sheet')!
  return {
    sheet: new DOMMatrix(getComputedStyle(layer).transform).m42 / layer.clientHeight,
    // His profile dimmed is all the dark there is over it: 0 dimmed, 1 as it is by itself.
    lit: (Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(profile).filter)?.[1] ?? 1) - 0.71) / 0.29,
    profile: (Number(getComputedStyle(profile).scale.replace('none', '1')) - 0.94) / 0.06,
  }
}, ms)

test.skipIf(!ready)('Settings closed falls fast and lands softly, and the profile comes forward with it', async () => {
  const p = await open('no-preference')
  try {
    expect(await p.locator('.settings-dim').isVisible()).toBe(false)
    await shut(p)
    for (const [ms, gone] of [[0, 0], [100, 0.43], [167, 0.68], [317, 0.93], [430, 1]] as const) {
      const now = await at(p, ms)
      expect(now.sheet, `the sheet at ${ms} ms`).toBeGreaterThan(gone - 0.04)
      expect(now.sheet, `the sheet at ${ms} ms`).toBeLessThan(gone + 0.04)
      if (ms > 0) expect(now.profile, `the profile at ${ms} ms`).toBeGreaterThan(gone - 0.04)
      expect(now.lit, `the profile's light at ${ms} ms`).toBeCloseTo(now.profile, 1)
    }
    await p.evaluate(() => { for (const a of document.getAnimations()) a.play() })
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    expect(await p.locator('.settings-dim').count()).toBe(0)
    // Back where it was opened from, in reach again.
    expect(await p.locator('.profile-dock button').evaluate((el) => [el === document.activeElement, Boolean(el.closest('[data-away]'))])).toEqual([true, false])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('with motion reduced Settings goes at once, and nothing dark is left', async () => {
  const p = await open('reduce')
  try {
    await p.evaluate(() => history.back())
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    expect(await p.locator('.settings-dim').count()).toBe(0)
    expect(await p.locator('.sheet.self-sheet').evaluate((el) => el.hasAttribute('data-under'))).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
