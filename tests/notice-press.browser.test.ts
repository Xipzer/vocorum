// The in-app banner on a phone, as Discord's: a tap opens the message; a long press shows that
// place's notification settings instead, and opens nothing (NAV0217).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [mode, app] of MODES) test.skipIf(!behaviour)(`phone: a long press on the banner is its place's notification settings; a tap still opens it (as ${mode})`, async () => {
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
