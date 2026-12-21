// A server's icon in the rail, as Discord's: on a phone a long press shows its name over Mark As
// Read, Notifications and More Options beside the icon, and More Options is the server's menu; on a
// computer a right click is the server's menu. A tap still opens the server.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const server = '.rail .rail-item:has(.rail-guild:not(.rail-home, .rail-dm, .rail-face))'

test.skipIf(!behaviour)('a long server rail scrolls to its last icon above the user panel', async () => {
  const p = await f.page({ width: 1024, height: 680 }, { 'developer-mode': '1' })
  try {
    const extra = Array.from({ length: 24 }, (_, i) => ({ id: String(1000 + i), name: `Dock ${i}`, icon: null }))
    await rewriteState(p, state => ({ ...state, guilds: [...state.guilds, ...extra] }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const icons = p.locator(server), last = icons.last()
    // A locator click would first scroll even a clipped rail into view.
    const reachable = (icon: typeof last) => icon.evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(await reachable(last)).toBe(false)
    await icons.first().hover()
    await p.mouse.wheel(0, 2000)
    await expect.poll(() => reachable(last)).toBe(true)
    await last.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Server ID' }).waitFor()
    await p.keyboard.press('Escape')
    // Tabbing past the bottom must not leave focus under the floating panel.
    await icons.first().focus()
    const count = await icons.count()
    for (let i = 1; i < count; i++) {
      await p.keyboard.press('Tab')
      expect(await reachable(icons.nth(i))).toBe(true)
    }
  } finally { await p.context().close() }
}, 60_000)

// The hold is a CDP touch, which only Chromium has.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a long press on a server icon shows its name, Mark As Read, Notifications and More Options beside it; More Options is its menu', async () => {
  const p = await f.page('phone', { 'developer-mode': '1' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const icon = p.locator(server).first()
    await icon.waitFor()
    const name = (await icon.getAttribute('aria-label'))!.split(',')[0]!
    const r = (await icon.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const card = p.locator('.sheet-layer:not(.phone) .sheet')
    await card.waitFor()
    expect(await card.locator('.sheet-title').innerText()).toBe(name)
    expect(await card.locator('.sheet-item').allInnerTexts()).toEqual(['Mark As Read', 'Notifications', 'More Options'])
    // Beside the icon, not over it, and inside the screen.
    const c = (await card.boundingBox())!
    const g = (await icon.locator('.rail-guild').boundingBox())!
    expect(c.x).toBeGreaterThanOrEqual(g.x + g.width)
    expect(c.x + c.width).toBeLessThanOrEqual(390)
    await card.locator('.sheet-item', { hasText: 'More Options' }).tap()
    const menu = p.locator('.sheet-layer.phone .sheet')
    await menu.waitFor()
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Mark As Read', 'Copy Server ID']))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a tap on a server icon still opens the server and shows no menu', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator(server).first().tap()
    await p.waitForTimeout(300)
    expect(await p.locator('.sheet-layer').count()).toBe(0)
    expect(await p.locator(server).first().getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: a right click on a server icon is the server's menu", async () => {
  const p = await f.page('desktop', { 'developer-mode': '1' })
  // WebKit gets live events only through a paired socket; without one the hub drops it and the menu retires.
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator(server).first().click({ button: 'right' })
    const menu = p.locator('.sheet-layer .sheet')
    await menu.waitFor()
    // WebKit's innerText keeps a trailing line break from the item's inner layout.
    expect((await menu.locator('.sheet-item').allInnerTexts()).map(t => t.trim())).toEqual(expect.arrayContaining(['Notification Settings', 'Mark As Read', 'Copy Server ID']))
  } finally { await p.context().close() }
}, 60_000)
