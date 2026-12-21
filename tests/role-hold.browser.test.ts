// A role's menu (Edit, Duplicate, Delete, Copy ID) opened only on a right click. iOS sends no
// contextmenu for a long press, so on an iPhone or an iPad Duplicate and Copy ID had no way in
// (mobile sweep, 18 Dec: right-click-only menus). A hold opens it, as on every other row.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// A finger held still, as WebKit on iOS sends it: touch and pointer events, no contextmenu.
const hold = async (p: Page, x: number, y: number) => {
  const fire = (type: string) => p.evaluate(([type, x, y]) => {
    const el = document.elementFromPoint(x as number, y as number)!
    const init = { pointerType: 'touch', clientX: x as number, clientY: y as number, bubbles: true, cancelable: true, isPrimary: true, pointerId: 7 }
    el.dispatchEvent(new PointerEvent(type as string, init))
  }, [type, x, y])
  await fire('pointerdown')
  await p.waitForTimeout(800)
  await fire('pointerup')
}

for (const size of [{ width: 1180, height: 820 }, { width: 844, height: 390 }])
  test.skipIf(!ready)(`a touch screen ${size.width}x${size.height}: holding a role opens its menu, without a right click`, async () => {
    const p = await f.page(size, { theme: 'dark', 'developer-mode': '1' }, { ios: true, touch: true })
    try {
      // No contextmenu reaches the page, as on iOS.
      await p.addInitScript(() => window.addEventListener('contextmenu', (e) => e.stopImmediatePropagation(), true))
      await p.reload()
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      // A phone on its side is a phone: its channel list is behind the menu button.
      if (size.height < 600) await p.getByRole('button', { name: 'Channels' }).filter({ visible: true }).first().tap()
      await p.locator('.side-title').filter({ visible: true }).first().tap()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).tap()
      const settings = p.locator('.settings-layer')
      await settings.locator('.settings-nav-item, .settings-phone-row', { hasText: /^Roles$/ }).first().tap()
      const row = settings.getByRole('region', { name: 'Roles' }).locator('.settings-channel', { hasText: '@everyone' })
      await row.waitFor()
      const b = (await row.locator('.settings-item-text').boundingBox())!
      await hold(p, b.x + 20, b.y + b.height / 2)
      await expect.poll(() => p.locator('.sheet-item').allInnerTexts().then((t) => t.map((x) => x.trim()))).toEqual(['Edit', 'Copy Role ID'])
    } finally { await p.context().close() }
  }, 60_000)
