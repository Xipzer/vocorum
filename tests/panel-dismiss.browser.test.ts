import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { TAPS_APART } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

// Agents: a popover on an iPad (Notifications is the whole page there, with nothing outside it).
test.skipIf(!behaviour)('an outside tap on a tablet popover dismisses it without activating Search', async () => {
  const p = await f.page({ width: 1032, height: 1376 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const search = p.locator('.chat-header [aria-label="Search messages"]:visible').first()
    const button = (await search.boundingBox())!
    await search.evaluate(el => {
      for (const key of ['pointerdown', 'touchstart', 'click']) el.addEventListener(key, () => el.setAttribute('data-hit', key), true)
    })
    await p.locator('.user-panel > .agents-button').tap()
    const inbox = p.locator('.agents-panel')
    await inbox.waitFor()
    const panel = (await inbox.boundingBox())!
    expect(button.x).toBeGreaterThan(panel.x + panel.width)
    await p.touchscreen.tap(button.x + button.width / 2, button.y + button.height / 2)
    await inbox.waitFor({ state: 'detached' })
    expect(await search.getAttribute('data-hit')).toBeNull()
    expect(await p.locator('.search-panel').count()).toBe(0)
    // Only the first press is consumed. The same point is live again, once it can be no second tap of the same press.
    await p.waitForTimeout(TAPS_APART)
    await search.tap()
    await p.locator('.search-panel').waitFor()
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour || engine !== 'chromium')('a closing bottom drawer cannot take a newly opened Inbox with it', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .menu').tap()
    await p.locator('.sidebar.open').waitFor()
    await p.locator('.user-panel > .agents-button').tap()
    const drawer = p.locator('.agents-panel')
    await drawer.waitFor()
    await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}))
    const title = (await p.locator('.sidebar .side-title-pill').boundingBox())!
    const x = title.x + title.width / 2, y = title.y + title.height / 2
    await p.touchscreen.tap(x, y)
    // Hold the exit at its midpoint so the shortcut is definitely newer.
    await drawer.evaluate(el => {
      const motion = el.getAnimations()[0]!
      motion.pause()
      motion.currentTime = Number(motion.effect!.getTiming().duration) / 2
      ;(window as Window & { exit?: Animation }).exit = motion
    })
    await p.touchscreen.tap(x, y)
    expect(await p.locator('.sheet-layer').count()).toBe(0)
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    await inbox.waitFor()
    await p.evaluate(async () => {
      const motion = (window as Window & { exit?: Animation }).exit!
      motion.finish()
      await motion.finished
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    expect(await inbox.count()).toBe(1)
  } finally { await p.context().close() }
}, 30_000)
