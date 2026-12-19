// A phone's thread or channel settings go with one pull down, as Discord's Thread Settings in its
// sheet (his film of 12 Dec: Discord's whole sheet gone in 217 ms; ours took a close, then Back):
// opened from the channel's page, the pull takes the page with it, back to the chat. A light pull
// springs back.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold, engine } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// A finger down at (x, y), moved `by` down in steps a frame apart, then lifted.
const pull = async (p: Page, x: number, y: number, by: number, steps = 8) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (by * i) / steps }] })
    await p.waitForTimeout(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

const openSettings = async (p: Page, threadId: string) => {
  await f.go(p, `#/c/${threadId}`)
  await p.locator('.chat-header .chat-title').tap()
  await p.locator('.channel-panel').waitFor()
  await p.getByRole('button', { name: 'Edit thread' }).tap()
  const layer = p.locator('.settings-layer.phone')
  await layer.getByRole('button', { name: 'Overview', exact: true }).waitFor()
  await p.waitForTimeout(500)
  return layer
}

for (const [mode, app] of MODES)
  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!behaviour || engine !== 'chromium')(`phone: one pull down on a thread's settings goes back to the chat; a light pull springs back (as ${mode})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Pull test ${mode}` })
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ...app })
    try {
      const layer = await openSettings(p, thread.id)
      const top = () => layer.evaluate((el) => Math.round(el.getBoundingClientRect().top))
      const rest = await top()
      // A light pull: it follows, then springs back and stays.
      await pull(p, 220, 400, 120, 30)
      await p.waitForTimeout(600)
      expect(await layer.count()).toBe(1)
      expect(await top()).toBe(rest)
      // The same pull on a section pushed over the list, further: settings and the page go together.
      await layer.getByRole('button', { name: 'Notifications', exact: true }).tap()
      await p.waitForTimeout(600)
      await pull(p, 220, 300, 400, 40)
      await layer.waitFor({ state: 'detached', timeout: 3000 })
      await p.locator('.channel-panel').waitFor({ state: 'detached', timeout: 3000 })
      expect(new URL(p.url()).hash).toBe(`#/c/${thread.id}`)
      await p.locator('.chat-header .chat-title').waitFor()
      // Back from the chat goes on from it: no settings or page come back.
      await p.waitForTimeout(300)
      expect(await p.locator('.settings-layer, .channel-panel').count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

for (const axis of ['back', 'down'] as const) for (const stop of ['interrupt', 'pause'] as const)
  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!behaviour || engine !== 'chromium')(`phone: ${stop} during a ${axis} swipe keeps the current settings and allows a fresh gesture`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Gestures ${axis} ${stop}` })
    const p = await f.page({ width: 440, height: 956 }, { theme: stop === 'pause' ? 'dark' : 'vocorum' }, { touch: true, ios: true })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      const layer = await openSettings(p, thread.id)
      await layer.getByRole('button', { name: 'Notifications', exact: true }).tap()
      const page = layer.locator('.settings-push.page')
      await page.waitFor()
      const settle = () => p.evaluate(async () => {
        const el = document.querySelector('.settings-layer')
        if (el) await Promise.all(el.getAnimations({ subtree: true }).filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      })
      await settle()
      const before = await page.boundingBox()
      const cdp = await p.context().newCDPSession(p)
      const point = (d: number) => axis === 'back' ? [{ x: 8 + d, y: 330 }] : [{ x: 200, y: 330 + d }]
      const swipe = async (distance: number) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) })
        for (let i = 1; i <= 3; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(i * distance / 3) })
      }
      await swipe(stop === 'pause' ? 105 : 290)
      expect(await page.boundingBox()).not.toEqual(before)
      if (stop === 'pause') await p.waitForTimeout(260)
      await cdp.send('Input.dispatchTouchEvent', { type: stop === 'pause' ? 'touchEnd' : 'touchCancel', touchPoints: [] })
      await settle()
      expect(await page.count()).toBe(1)
      expect(await page.boundingBox()).toEqual(before)
      await swipe(290)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitFor({ state: 'detached', timeout: 3000 })
      if (axis === 'back') await layer.getByRole('button', { name: 'Notifications', exact: true }).waitFor()
      else await layer.waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 30_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a flick down from the list closes it at once', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Flick test' })
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
  try {
    const layer = await openSettings(p, thread.id)
    await pull(p, 220, 500, 90, 3)
    await layer.waitFor({ state: 'detached', timeout: 3000 })
    await p.locator('.channel-panel').waitFor({ state: 'detached', timeout: 3000 })
  } finally { await p.context().close() }
}, 60_000)
