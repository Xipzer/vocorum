// The way out of a phone panel gives focus back to what opened it, whichever way it is taken (a pull,
// Back, its arrow); and the server menu's Server settings opens that server's own list as the root of
// its stack, which one Back closes, with its sections pushed over it. A touch screen's drawer
// draws no X (SheetDismiss), and a title with nothing beside it stands in the middle. Synthetic channels on a test hub; the phone opened as the iPhone app,
// Discord Dark, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const phone = async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
  return p
}
/** How much more room the words have on one side of their drawer than on the other. */
const aslant = (title: Locator) => title.evaluate((el) => {
  const words = document.createRange(); words.selectNodeContents(el)
  const at = words.getBoundingClientRect(), drawer = el.closest('[role=dialog]')!.getBoundingClientRect()
  return Math.round(Math.abs(at.left - drawer.left - (drawer.right - at.right)))
})
const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
const focused = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  return a === document.body || !a ? "body" : `${a.tagName}|${a.getAttribute("aria-label") ?? a.textContent?.trim().slice(0, 30)}`
})

for (const [name, host, opener] of [
  ['the Inbox', '.inbox-panel', '.user-panel > .inbox-button'],
  ['Agents', '.agents-panel', '.user-panel > .agents-button'],
  ['Machines', '.machines-panel', '.user-panel > .machines-button'],
] as const) test.skipIf(!ready)(`a phone: Back closing ${name} gives focus back to the button that opened it`, async () => {
  const p = await phone()
  try {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await tap(p, opener)
    await p.locator(host).filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(500)
    await p.goBack()
    await p.locator(host).waitFor({ state: 'detached' })
    await p.waitForTimeout(200)
    expect(await p.evaluate((sel) => document.activeElement === document.querySelector(sel), opener), await focused(p)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a phone: Threads from a channel's menu, closed by Back, gives focus back to that channel's row", async () => {
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const row = p.locator('.sidebar .channel', { hasText: 'kimaki' }).filter({ visible: true }).first()
    // As a keyboard or VoiceOver reaches it: the row has focus as its menu opens.
    await row.focus()
    const opener = await focused(p)
    expect(opener).not.toBe('body')
    const at = (await row.boundingBox())!
    await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
    const threads = p.locator('.sheet-layer').getByRole('menuitem', { name: 'Threads', exact: true })
    // Drawn up first: the sheet opens part way.
    await threads.focus()
    await p.waitForTimeout(700)
    await threads.tap()
    await p.locator('.threads-panel').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(500)
    await p.goBack()
    await p.locator('.threads-panel').waitFor({ state: 'detached' })
    await p.waitForTimeout(200)
    // The menu's item that opened it is gone with the menu: focus goes where the menu's would, its row.
    expect(await focused(p)).toBe(opener)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a phone: Server settings opens on the server's own list, the root of its stack, closed by one Back", async () => {
  const p = await phone()
  try {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await tap(p, '.sidebar .side-title')
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap()
    const list = p.locator('.settings-push.list')
    await list.waitFor()
    await p.waitForTimeout(600)
    // The server's sections, and none of his own: Discord iOS's Server Settings.
    const rows = (await list.locator('.settings-phone-row').allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
    expect(rows).toEqual(expect.arrayContaining(['Overview', 'Members']))
    expect(rows).not.toContain('Appearance')
    // No back arrow on the root, and no X on a touch screen's drawer.
    expect(await list.locator('.settings-phone-head .sheet-dismiss').count()).toBe(0)
    expect(await aslant(list.locator('.settings-phone-head h1')), 'the title stands in the middle').toBeLessThanOrEqual(1)
    // A section pushes over it with its arrow back to the list, as on Discord.
    await list.locator('.settings-phone-row', { hasText: /^Members$/ }).tap()
    const page = p.locator('.settings-push.page')
    await page.waitFor()
    await page.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).tap()
    await page.waitFor({ state: 'detached', timeout: 5000 })
    // One Back takes the list away.
    await p.goBack()
    await p.locator('.settings-layer').waitFor({ state: 'detached', timeout: 5000 })
  } finally { await p.context().close() }
}, 60_000)

// A finger's pull, as the iOS sheet takes it, from the touch's own points (WebKit has no Touch constructor).
const pull = (p: Page, selector: string, by: number) => p.locator(selector).filter({ visible: true }).first().evaluate(async (el, by) => {
  const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y0 = r.top + r.height / 2
  const send = (type: string, y: number) => {
    const touch = { identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }
    const down = type === 'touchend' ? [] : [touch]
    const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
    Object.assign(event, { touches: down, targetTouches: down, changedTouches: [touch] })
    el.dispatchEvent(event)
  }
  send('touchstart', y0)
  for (let d = 20; d <= by; d += 20) { send('touchmove', y0 + d); await new Promise(r => setTimeout(r, 16)) }
  await new Promise(r => setTimeout(r, 120))
  send('touchend', y0 + by)
}, by)

test.skipIf(!ready)("a phone: a dialog's grab bar follows a pull: a short one springs back, a long one puts it away", async () => {
  const p = await phone()
  try {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await tap(p, '.sidebar .side-title')
    await p.getByRole('menuitem', { name: 'Create Channel', exact: true }).tap()
    const dialog = p.getByRole('dialog', { name: 'Create Channel' })
    await dialog.waitFor()
    await p.waitForTimeout(500)
    // No X on a touch screen's sheet: its grab bar is the way out it shows.
    expect(await dialog.locator('.grab').isVisible()).toBe(true)
    expect(await dialog.locator('.sheet-dismiss').count()).toBe(0)
    expect(await aslant(dialog.locator('.modal-header h2')), 'the title stands in the middle').toBeLessThanOrEqual(1)
    await pull(p, '[role=dialog] .grab', 40)
    await p.waitForTimeout(600)
    expect(await dialog.isVisible()).toBe(true)
    await pull(p, '[role=dialog] .grab', 400)
    await dialog.waitFor({ state: 'detached', timeout: 5000 })
  } finally { await p.context().close() }
}, 60_000)
