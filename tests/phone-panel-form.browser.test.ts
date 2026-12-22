// Phone panels: what a panel is on a phone (a sheet from the foot, or a page from the side) is the panel's
// own, one rule for how it comes in, how it goes and whether a pull puts it away, never what the viewer may
// do in it. A sheet is pulled down from anywhere in it, its list's own scroll first; a page is not pulled
// (the Inbox excepted), and Back closes either before it changes the channel. Synthetic channels and rows on a test hub; the phone
// opened as the iPhone app, in both engines (the touches are sent from inside the page).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let bare = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const note = await f.demo.kimaki.send('Garden notes')
  await note.reply(`<@${f.owner}> Spring planting`)
  // A channel under no machine's category: no one can start a thread there from the app.
  const notes = await f.demo.kimaki.guild.channels.create({ name: 'notes', type: 0 })
  bare = notes.id
  for (let i = 0; i < 3; i++) await f.demo.kimaki.threads.create({ name: `Bed ${i}` })
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function phone() {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // How each panel comes in: the first frame of its slide.
  await p.addInitScript(() => {
    const w = window as unknown as { entered: string[] }
    w.entered = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, frames, options) {
      if (this.matches('aside.side-panel') && typeof options === 'object' && ['panel-move', 'page-move'].includes(options?.id ?? '') && Array.isArray(frames) && !w.entered.length) w.entered.push(String(frames[0]?.transform))
      return animate.call(this, frames, options)
    }
  })
  return p
}
// The way out its head shows (SheetDismiss): a sheet's X at the end, or a page's arrow at the start.
const glyph = (p: Page, host: string) => p.locator(host).first().evaluate(el => {
  const shown = [...el.querySelectorAll<HTMLElement>(':scope > .panel-head > .sheet-dismiss')].filter(b => b.getBoundingClientRect().width > 0)
  return shown.length === 1 ? (shown[0]!.dataset['mode'] === 'modal' ? 'close' : 'arrow') : 'none'
})
const entered = (p: Page) => p.evaluate(() => (window as unknown as { entered: string[] }).entered[0])

// A one-finger pull from the middle of an element, as a phone's touch events.
const pull = (p: Page, selector: string, by: number) => p.locator(selector).filter({ visible: true }).first().evaluate(async (el, by) => {
  const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y0 = r.top + r.height / 2
  // WebKit has no Touch constructor off a real touch screen: the event carries its points as a TouchEvent would.
  const send = (type: string, y: number) => {
    const touch = { identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }
    const down = type === 'touchend' ? [] : [touch]
    const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
    Object.assign(event, { touches: down, targetTouches: down, changedTouches: [touch] })
    el.dispatchEvent(event)
  }
  send('touchstart', y0)
  for (let d = 20; d <= by; d += 20) { send('touchmove', y0 + d); await new Promise(r => setTimeout(r, 16)) }
  send('touchend', y0 + by)
}, by)

const fromYouBar = (key: string) => async (p: Page) => {
  await p.locator('.chat-header .menu').first().tap()
  await p.locator(`.user-panel > .${key}-button`).tap()
}
// A channel's own menu, as a hold on its row opens it, then its Threads.
const threadsOf = (name: string) => async (p: Page) => {
  await p.locator('.chat-header .menu').first().tap()
  const row = p.locator('.sidebar .channel', { hasText: name }).filter({ visible: true }).first()
  const at = (await row.boundingBox())!
  await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
  const threads = p.locator('.sheet-layer').getByRole('menuitem', { name: 'Threads', exact: true })
  // Drawn up first: the sheet opens part way.
  await threads.focus()
  await p.waitForTimeout(700)
  await threads.tap()
}

const SHEETS: { name: string; open: (p: Page) => Promise<void>; host: string; row: string; from: () => string; enters?: string; title?: string }[] = [
  // The one deliberate exception: the Inbox is a page from the side that a pull also puts away.
  { name: 'the Inbox', title: 'the Inbox comes in from the side as a page, and a pull down anywhere in it puts it away', enters: 'translateX(100%)', open: fromYouBar('inbox'), host: '.inbox-panel', row: '.inbox-panel .notif-open', from: () => f.demo.kimaki.id },
  { name: 'Agents', open: fromYouBar('agents'), host: '.agents-panel', row: '.agents-panel .panel-body', from: () => f.demo.kimaki.id },
  { name: 'Threads where he can start one', open: threadsOf('kimaki'), host: '.threads-panel', row: '.threads-panel .thread-open', from: () => f.demo.kimaki.id },
  { name: 'Threads where he cannot start one', open: threadsOf('notes'), host: '.threads-panel', row: '.threads-panel .panel-body', from: () => bare },
]

for (const s of SHEETS) test.skipIf(!ready)(`a phone: ${s.title ?? `${s.name} comes up from the foot, and a pull down anywhere in it puts it away`}, keeping the channel and leaving no step behind`, async () => {
  const p = await phone()
  try {
    await f.go(p, `#/c/${s.from()}`)
    await p.locator('.chat-header').first().waitFor()
    const layers = await p.evaluate(() => history.state?.layers?.length ?? 0)
    await s.open(p)
    await p.locator(s.host).first().waitFor()
    await p.locator(s.row).filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(700)
    expect(await entered(p)).toBe(s.enters ?? 'translateY(100%)')
    // Its way back says which it is: a page's is the arrow; a sheet draws none on a touch screen.
    expect(await glyph(p, s.host)).toBe(s.enters ? 'arrow' : 'none')
    const hash = await p.evaluate(() => location.hash)
    await pull(p, s.row, 400)
    await p.locator(s.host).first().waitFor({ state: 'detached' })
    expect(await p.evaluate(() => location.hash)).toBe(hash)
    expect(await p.evaluate(() => history.state?.layers?.length ?? 0)).toBe(layers)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a phone: Search is a page from the side; a pull does not move or close it, and Back does', async () => {
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.phone-only-button[aria-label="Search messages"]').tap()
    const host = p.locator('.search-panel').first()
    await host.waitFor()
    await p.waitForTimeout(700)
    expect(await entered(p)).toBe('translateX(100%)')
    expect(await glyph(p, '.search-panel')).toBe('arrow')
    const hash = await p.evaluate(() => location.hash)
    await pull(p, '.search-panel .panel-body', 400)
    await p.waitForTimeout(500)
    expect(await host.count()).toBe(1)
    expect(await host.evaluate(el => Math.round(el.getBoundingClientRect().top))).toBe(0)
    await p.goBack()
    await host.waitFor({ state: 'detached' })
    expect(await p.evaluate(() => location.hash)).toBe(hash)
  } finally { await p.context().close() }
}, 60_000)
