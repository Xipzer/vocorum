// A chat left while something of it is still on its way (NAV0308, NAV0309): with the keyboard up, by the
// swipe and by Back, and with a sheet still sliding off. Nothing is left behind: the list stands at its
// full height, the box is back at the foot next time, and no layer holds the page. As the app, both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { FLICK, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const foot = (p: Page) => p.locator('.composer-box').first().evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
const list = (p: Page) => p.locator('.sidebar.open').evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.bottom)] })
const rest = async (p: Page) => { await p.waitForTimeout(150); await settle(p) }

for (const way of ['swipe', 'Back'] as const)
  test.skipIf(!behaviour)(`as the app on a phone, a chat left by the ${way} with the keyboard up leaves nothing raised`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.composer textarea').first().waitFor()
      await rest(p)
      const low = await foot(p)
      await p.locator('.composer textarea').first().tap()
      await appKeyboard(p, 336)
      await expect.poll(() => foot(p)).toBeLessThan(low - 200)
      await rest(p)
      if (way === 'swipe') await stroke(p, { x: 60, y: 300 }, 'right', FLICK)
      else await p.locator('.chat-header .menu').tap()
      await p.locator('.sidebar.open').waitFor()
      await expect.poll(() => p.evaluate(() => document.activeElement?.matches('textarea, input') ?? false)).toBe(false)
      await appKeyboard(p, 0)
      await rest(p)
      expect(await list(p)).toEqual([0, 0, 844])
      await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).first().tap()
      await expect.poll(() => p.locator('.sidebar.open').count()).toBe(0)
      await rest(p)
      expect(await foot(p)).toBe(low)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('as the app on a phone, Back pressed while a sheet is still sliding off goes to the list, and the list answers', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-history .message .markdown').last().waitFor()
    await rest(p)
    await p.locator('.chat-history .message .markdown').last().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, clientX: r.x + 20, clientY: r.y + r.height / 2 })) })
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await rest(p)
    // Closed by a tap above it, and Back pressed in the middle of its way off.
    await p.touchscreen.tap(195, 120)
    await p.locator('.sheet-layer[data-leaving]').waitFor()
    await p.locator('.chat-header .menu').evaluate((el: HTMLElement) => el.click())
    await expect.poll(() => p.locator('.sidebar.open').count()).toBe(1)
    await rest(p)
    expect(await p.locator('.sheet-layer').count()).toBe(0)
    expect(await list(p)).toEqual([0, 0, 844])
    expect(await p.evaluate(() => [...document.querySelectorAll('[inert]')].filter((el) => el.matches('.app, .sidebar, .sidebar *')).length)).toBe(0)
    await p.locator(`.channel-list [data-nav="${f.demo.website.id}"]`).first().tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  } finally { await p.context().close() }
}, 60_000)
