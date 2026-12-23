// A screen with no mouse has no column grip (mobile sweep, 18 Dec: the landscape phone's desktop-only
// affordances). The grip, an invisible 8px edge over the chat, took a finger scrolling the chat there
// and widened the channel list instead.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, IOS_APP_FEATURES, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size] of [['a phone on its side', { width: 844, height: 390 }], ['an iPad', { width: 1180, height: 820 }]] as const)
  test.skipIf(!ready)(`${name}: no column grip, and a finger at the chat's edge scrolls the chat`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { ios: IOS_APP_FEATURES, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const messages = p.locator('.messages').first()
      await messages.waitFor()
      await p.waitForTimeout(500)
      expect(await p.locator('.col-handle').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().width > 0).length)).toBe(0)
      if (engine !== 'chromium') return
      const list = (await p.locator('.sidebar').boundingBox())!, chat = (await p.locator('.app > .chat').boundingBox())!
      const before = { list: Math.round(list.width), top: await messages.evaluate((el) => el.scrollTop) }
      const cdp = await p.context().newCDPSession(p)
      const x = chat.x + 4, y = chat.y + 120
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * 3, y: y + i * 20 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await p.waitForTimeout(600)
      expect(Math.round((await p.locator('.sidebar').boundingBox())!.width)).toBe(before.list)
      expect(await messages.evaluate((el) => el.scrollTop)).toBeLessThan(before.top)
    } finally { await p.context().close() }
  }, 60_000)
