// A server's icon in the rail, as Discord's: on a phone a long press shows its name over Mark As
// Read, Notifications and More Options beside the icon, and More Options is the server's menu; on a
// computer a right click is the server's menu. A tap still opens the server.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const server = '.rail .rail-item:has(.rail-guild:not(.rail-home, .rail-dm, .rail-face))'

test.skipIf(!behaviour)('phone: a long press on a server icon shows its name, Mark As Read, Notifications and More Options beside it; More Options is its menu', async () => {
  const p = await f.page('phone')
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
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Mark server as read', 'Copy server ID']))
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
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator(server).first().click({ button: 'right' })
    const menu = p.locator('.sheet-layer .sheet')
    await menu.waitFor()
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Notification settings', 'Mark server as read', 'Copy server ID']))
  } finally { await p.context().close() }
}, 60_000)
