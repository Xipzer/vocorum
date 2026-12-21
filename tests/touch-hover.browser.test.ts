// A finger leaves no hover behind. iOS keeps the last tapped element under :hover until something
// else is tapped, so a button that opened a sheet stayed lit after the sheet went by a swipe, Escape
// or Back (Xipz, 21 Dec: his own button in the list's bar). Each way out returns every opener in the
// bar and the header to how it looked before the tap, as the app on a phone, keyboard over the page.
// Swiping is Chromium's alone (touches moved through its devtools protocol).
import type { CDPSession, Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const look = (el: Locator) => el.evaluate(e => {
  const s = getComputedStyle(e)
  return { background: s.backgroundColor, outline: s.outlineStyle === 'none' ? 'none' : `${s.outlineStyle} ${s.outlineColor}` }
})
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise(requestAnimationFrame)
  await Promise.allSettled(document.getAnimations().map(a => a.finished))
  await new Promise(requestAnimationFrame)
})
const swipe = async (cdp: CDPSession, x: number, y: number) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (const d of [15, 36, 68, 101, 146, 204, 260]) if (y + d < 843) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + d }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

type Opener = { name: string; trigger: string; layer: string; list?: boolean; ways: string[] }
const OPENERS: Opener[] = [
  { name: 'his own button', trigger: '.sidebar .user-panel-me', layer: '.sheet.self-sheet', list: true, ways: ['backdrop', 'swipe', 'close', 'back', 'escape'] },
  { name: 'Agents', trigger: '.sidebar .user-panel .agents-button', layer: '.dashboard-sheet, .panel-sheet, .side-panel, [role=dialog]', list: true, ways: ['back', 'escape'] },
  { name: 'Inbox', trigger: '.sidebar .user-panel .inbox-button', layer: '.inbox-sheet, .panel-sheet, .side-panel, [role=dialog]', list: true, ways: ['back', 'escape'] },
  { name: 'the channel title', trigger: '.chat-header .chat-title', layer: '.sheet.panel-sheet', ways: ['backdrop', 'back', 'escape'] },
]

for (const o of OPENERS) {
  test.skipIf(!behaviour)(`as the app on a phone, ${o.name} looks as it did once what it opened is gone`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : undefined
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      expect(await p.evaluate(() => matchMedia('(hover: none)').matches), 'a phone has no hover').toBe(true)
      if (o.list) {
        await p.locator('.chat-header .menu').tap()
        await p.locator('.sidebar.open').waitFor()
      }
      const trigger = p.locator(o.trigger).locator('visible=true').first()
      await trigger.waitFor()
      await settle(p)
      const rest = await look(trigger)
      const lit: string[] = []
      for (const way of o.ways) {
        if (way === 'swipe' && !cdp) continue
        await trigger.tap()
        const layer = p.locator(o.layer).locator('visible=true').first()
        await layer.waitFor()
        await settle(p)
        const box = (await layer.boundingBox())!
        if (way === 'backdrop') await p.touchscreen.tap(25, Math.max(4, Math.floor(box.y / 2)))
        else if (way === 'swipe') await swipe(cdp!, 195, Math.round(box.y + 10))
        else if (way === 'close') await layer.getByRole('button', { name: 'Close', exact: true }).tap()
        else if (way === 'escape') await p.keyboard.press('Escape')
        else await p.evaluate(() => history.back())
        await layer.waitFor({ state: 'hidden' })
        await settle(p)
        if (o.list) await p.locator('.sidebar.open').waitFor()
        const now = await look(trigger)
        // A key pressed puts the browser in keyboard mode: focus back on the opener then shows its
        // ring, as it must for a keyboard. Only its fill must be as it was. Escape goes last for that.
        if (way === 'escape') now.outline = rest.outline
        if (JSON.stringify(now) !== JSON.stringify(rest)) lit.push(`${way}: ${JSON.stringify(now)} (at rest ${JSON.stringify(rest)})`)
      }
      expect(lit).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
}

// A mouse still lights what it is over.
test.skipIf(!behaviour)('on a computer, his own button lights under the pointer and goes back when it leaves', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const me = p.locator('.user-panel-me').locator('visible=true').first()
    await p.mouse.move(800, 400)
    await settle(p)
    const rest = await look(me)
    await me.hover()
    await expect.poll(async () => (await look(me)).background).not.toBe(rest.background)
    await p.mouse.move(800, 400)
    await expect.poll(async () => (await look(me)).background).toBe(rest.background)
  } finally { await p.context().close() }
}, 30_000)
