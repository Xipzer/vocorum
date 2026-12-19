// The in-app banner on a phone, as Discord's: a tap opens the message; a long press shows that
// place's notification settings instead, and opens nothing (NAV0217).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Chromium only: the banner is held with the browser's own touch, through a CDP session, which WebKit
// has none of (there both ended as "CDP session is only available in Chromium"). The shared hold kit
// (events made in the page) does not carry these two over as it did the picture cases, 19 Dec: as a
// browser the banner's hold does not come of it (no sheet), and as the app the hold fires and the kit's
// lift then looks for the banner, which the hold has just closed.
for (const [mode, app] of MODES) test.skipIf(!behaviour || engine !== 'chromium')(`phone: a long press on the banner is its place's notification settings; a tap still opens it (as ${mode})`, async () => {
  const p = await f.page('phone', {}, app)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer textarea').waitFor()
    const owner = f.hub.options.config.ownerUserId
    await f.demo.website.send(`<@${owner}> the preview deploy is up`)
    const notice = p.locator('.notice', { hasText: 'the preview deploy is up' })
    await notice.waitFor()
    const r = (await notice.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').innerText()).toBe('Notifications')
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Mute Channel']))
    expect(await sheet.getByRole('menuitemradio', { name: 'Nothing' }).isVisible()).toBe(true)
    await notice.waitFor({ state: 'detached' })
    expect(await p.evaluate(() => location.hash)).toContain(f.demo.kimaki.id)
    await p.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    await f.demo.website.send(`<@${owner}> and the docs`)
    const next = p.locator('.notice', { hasText: 'and the docs' })
    await next.tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  } finally { await p.context().close() }
}, 60_000)

// The banner's 5 s are counted on the page's own clock. Counted on the wall clock, a clock set forward
// while it showed (a network time correction; a machine here steps 2 s every 32 s) used them all up:
// hovered and let go, the banner went that moment.
test.skipIf(!behaviour)('desktop: a clock set forward while the banner shows takes none of its time', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer textarea').waitFor()
    // The wall clock, which the test sets forward; the page's own time runs on as it did. `left`: when
    // the pointer left the banner, `gone`: when the banner went, both on the page's own clock.
    type Watch = { setForward: (ms: number) => void; left: number; gone: number }
    await p.evaluate(() => {
      const real = Date.now.bind(Date)
      let ahead = 0
      Date.now = () => real() + ahead
      const w = ((window as unknown as { banner: Watch }).banner = { setForward: (ms) => { ahead += ms }, left: 0, gone: 0 })
      const inBanner = (el: EventTarget | null) => el instanceof Element && Boolean(el.closest('.notice'))
      addEventListener('pointerout', (e) => { if (inBanner(e.target) && !inBanner(e.relatedTarget)) w.left = performance.now() }, { capture: true })
      new MutationObserver(() => { if (w.left && !w.gone && !document.querySelector('.notice')) w.gone = performance.now() }).observe(document.body, { childList: true, subtree: true })
    })
    const owner = f.hub.options.config.ownerUserId
    await f.demo.website.send(`<@${owner}> the clock is being set`)
    const notice = p.locator('.notice', { hasText: 'the clock is being set' })
    await notice.waitFor()
    await p.evaluate(() => (window as unknown as { banner: Watch }).banner.setForward(60_000))
    // Hovered (its countdown pauses), then the pointer leaves: nearly all of its 5 s are still to run.
    await notice.hover()
    await p.locator('.notice.paused').waitFor()
    const r = (await notice.boundingBox())!
    await p.mouse.move(r.x + r.width / 2, r.y + r.height + 300)
    await notice.waitFor({ state: 'detached', timeout: 10_000 })
    const { left, gone } = await p.evaluate(() => { const w = (window as unknown as { banner: Watch }).banner; return { left: w.left, gone: w.gone } })
    expect(gone - left, 'from the pointer leaving to the banner going, ms').toBeGreaterThan(1500)
    expect(gone - left, 'from the pointer leaving to the banner going, ms').toBeLessThan(6000)
  } finally { await p.context().close() }
}, 60_000)
