import type { Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const run = ready && engine === 'chromium'
beforeAll(async () => { if (run) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const kind of ['profile', 'topic']) {
  test.skipIf(!run)(`phone ${kind}: touch, Back and labelled keyboard dismissal (${theme})`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    const reducedMotion = theme === 'dark' ? 'reduce' : 'no-preference'
    const shots = process.env['HUB_SCREENSHOTS']
    const shot = async (key: string) => { if (shots) await p.screenshot({ path: `${shots}/${theme}-${kind}-${key}.png` }) }
    p.setDefaultTimeout(2800)
    const cdp = await p.context().newCDPSession(p)
    const settled = (el: Locator) => el.evaluate(async e => {
      await new Promise(requestAnimationFrame)
      await Promise.allSettled(e.getAnimations().map(a => a.finished))
    })
    try {
      await p.emulateMedia({ reducedMotion })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const parent = p.locator(kind === 'topic' ? '.sheet.panel-sheet' : '.sidebar.open')
      await p.locator(kind === 'topic' ? '.chat-header .chat-title' : '.chat-header .menu').tap()
      await parent.waitFor()
      await settled(parent)
      const trigger = parent.locator(kind === 'topic' ? '.channel-page-topic' : '.user-panel-me')
      const drawer = p.locator(kind === 'topic' ? '.sheet.topic-sheet' : '.sheet.self-sheet')
      const close = drawer.getByRole('button', { name: 'Close', exact: true })
      for (const way of ['backdrop', 'back', 'keyboard', 'tap', 'swipe', 'escape']) {
        await trigger.focus()
        await trigger.tap()
        await drawer.waitFor()
        await settled(drawer)
        const box = (await drawer.boundingBox())!
        expect(box.y).toBeGreaterThan(0)
        if (way === 'swipe') {
          await shot('open')
          const y = Math.round(box.y + 10), x = 195
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
          for (const d of [15, 36, 68, 101, 146, 204]) {
            if (y + d >= 843) break
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + d }] })
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        } else if (way === 'backdrop') await p.touchscreen.tap(25, Math.floor(box.y / 2))
        else if (way === 'back') await p.evaluate(() => history.back())
        else if (way === 'escape') await p.keyboard.press('Escape')
        else if (way === 'keyboard') {
          await close.focus()
          await p.keyboard.press('Tab')
          if (!await close.evaluate(e => e === document.activeElement)) await p.keyboard.press('Shift+Tab')
          expect(await close.evaluate(e => e === document.activeElement && e.matches(':focus-visible') && parseFloat(getComputedStyle(e).fontSize) > 0)).toBe(true)
          await shot('keyboard')
          await p.keyboard.press('Enter')
        } else {
          expect(await close.locator('svg').count()).toBe(0)
          expect(await close.evaluate(el => el.contains(document.elementFromPoint(innerWidth / 2, el.getBoundingClientRect().top + 10)))).toBe(true)
          const target = (await close.boundingBox())!
          expect(target.width).toBeGreaterThanOrEqual(44)
          expect(target.height).toBeGreaterThanOrEqual(44)
          await close.tap()
        }
        await drawer.waitFor({ state: 'detached' })
        expect(await parent.isVisible(), way).toBe(true)
        if (way === 'keyboard' || way === 'escape') expect(await trigger.evaluate(el => el === document.activeElement), 'focus returns to opener').toBe(true)
        expect(await p.locator('.sheet-layer').count()).toBe(kind === 'topic' ? 1 : 0)
        console.log(theme, kind, way, 'closed only this layer')
      }
    } finally { await p.context().close() }
  }, 30_000)
}
