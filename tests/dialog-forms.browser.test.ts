// MOD-002: how a dialog presents on a phone and an iPad, as iOS presents a form. On a phone, upright or on
// its side, it is a sheet from the foot: the window's width, on its bottom edge, with its grab bar. On an
// iPad, either way up, it is a form sheet: a card in the middle of the dimmed app, which a tap on the dim
// puts away. Neither draws an X on a touch screen. With the keyboard up, the lowest field
// and the dialog's own action stand above the keyboard, where a finger can reach them. The dialogs with
// fields that a person opens most: Set a custom status, Create Channel, and a bot's form. Synthetic
// channels on a test hub; each device opened as the iPhone or iPad app (its keyboard lies over the page).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { appKeyboard, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Device = { name: string; width: number; height: number; phone: boolean; keyboard: number }
const DEVICES: Device[] = [
  { name: 'an iPhone upright', width: 390, height: 844, phone: true, keyboard: 336 },
  { name: 'an iPhone on its side', width: 844, height: 390, phone: true, keyboard: 200 },
  { name: 'an iPad on its side', width: 1376, height: 1032, phone: false, keyboard: 420 },
  { name: 'an iPad upright', width: 820, height: 1180, phone: false, keyboard: 320 },
]

const tap = (p: Page, l: Locator) => l.filter({ visible: true }).first().tap()
// The channel list: behind the menu button on a phone, beside the chat on an iPad.
const list = async (p: Page, d: Device) => {
  if (d.phone) await tap(p, p.getByRole('button', { name: 'Channels' }))
  await p.locator('.user-panel-me').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
}
type Opened = { name: string; at?: () => string; open: (p: Page, d: Device) => Promise<void> }
const DIALOGS: Opened[] = [
  { name: 'Set a custom status', open: async (p, d) => {
    await list(p, d)
    await tap(p, p.locator('.user-panel-me'))
    // A phone's and an iPad's own profile (the iPad's in a form card) has the custom status at once.
    await tap(p, p.getByText(/Set Custom Status|Add Status|custom status/i))
  } },
  { name: 'Create Channel', open: async (p, d) => {
    await list(p, d)
    await tap(p, p.locator('.sidebar .side-title'))
    await tap(p, p.getByRole('menuitem', { name: /^Create Channel$/i }))
  } },
  // A bot's form (Discord's modal): its paragraph field, the lowest there is.
  { name: "a bot's form (Your answer)", at: () => f.demo.thread.id, open: async (p) => {
    await tap(p, p.getByRole('button', { name: 'Other…' }))
  } },
]

// The card as drawn, and what lies around it.
const shape = (dialog: Locator) => dialog.evaluate((el) => {
  const r = el.getBoundingClientRect()
  const shown = (s: string) => [...el.querySelectorAll<HTMLElement>(s)].filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').length
  const overlay = el.parentElement!
  const dim = getComputedStyle(overlay).backgroundColor
  return {
    left: Math.round(r.left), right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom),
    centred: Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1 && Math.abs(r.top + r.height / 2 - innerHeight / 2) <= 1,
    narrower: r.width < innerWidth * 0.8,
    dimmed: dim !== 'rgba(0, 0, 0, 0)' && dim !== 'transparent',
    grab: shown('.grab'),
    x: shown('.sheet-dismiss, .modal-header .icon-button'),
  }
})

// A control a finger can reach: inside the window above the keyboard, and the one a tap at its middle hits.
const reachable = (control: Locator, above: number) => control.evaluate((el, above) => {
  const r = el.getBoundingClientRect()
  return r.top >= 0 && r.bottom <= above + 0.5 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
}, above)

for (const d of DEVICES) for (const s of DIALOGS)
  test.skipIf(!ready)(`${d.name}: ${s.name} is ${d.phone ? 'a sheet from the foot' : 'a form sheet in the middle'}, with no X, its field and action above the keyboard`, async () => {
    const p = await f.page({ width: d.width, height: d.height }, { theme: 'dark' }, { touch: true, ios: true })
    try {
      // A bot's form comes back as a live event: WebKit gets those through the paired socket.
      if (engine === 'webkit') await pairedEvents(f, p)
      await f.go(p, `#/c/${s.at?.() ?? f.demo.website.id}`)
      await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
      await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
      await p.waitForTimeout(400)
      await s.open(p, d)
      const dialog = p.locator('.overlay > [role="dialog"]').filter({ visible: true }).first()
      await dialog.waitFor()
      await p.waitForTimeout(500)
      const got = await shape(dialog)
      console.log('measure', d.name, s.name, JSON.stringify(got))
      if (d.phone) expect(got).toMatchObject({ left: 0, right: 0, bottom: 0, x: 0, grab: 1 })
      else expect(got).toMatchObject({ centred: true, narrower: true, dimmed: true, x: 0, grab: 0 })
      // The lowest field, focused, then the keyboard: it and the dialog's action stand above it.
      const fields = dialog.locator('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea').filter({ visible: true })
      const field = fields.last()
      // One thing asked in the words of the title: written once, and still the field's name.
      if (s.name.startsWith("a bot's form")) {
        await expect.poll(() => dialog.getByRole('textbox', { name: 'Your answer' }).count()).toBe(1)
        expect(await dialog.locator('.field-label').count()).toBe(0)
      }
      await field.focus()
      await appKeyboard(p, d.keyboard)
      const above = d.height - d.keyboard
      await expect.poll(() => reachable(field, above), { message: 'the lowest field above the keyboard' }).toBe(true)
      const action = dialog.locator('.modal-footer button, button[type=submit]').filter({ visible: true }).last()
      await action.scrollIntoViewIfNeeded()
      expect(await reachable(action, above), "the dialog's action above the keyboard").toBe(true)
      await appKeyboard(p, 0)
      await p.waitForTimeout(300)
      // Put away as a touch screen's form is: Back on a phone, a tap on the dim on an iPad.
      if (d.phone) await p.goBack()
      else {
        await p.locator('input, textarea').filter({ visible: true }).first().blur()
        await p.touchscreen.tap(d.width - 10, 10)
      }
      await expect.poll(() => p.locator('.overlay > [role="dialog"]').filter({ visible: true }).count()).toBe(0)
    } finally { await p.context().close() }
  }, 90_000)
