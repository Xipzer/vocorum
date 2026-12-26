// A phone on its side keeps the phone's layout, as Discord's iOS app does: the chat takes the whole
// window with the channel list behind the menu button, and Settings is the phone's list, not the wide
// layout's dialog with an X or page with "Esc". The rule is one (web/src/breakpoints.ts): a touch screen
// whose short side is a phone's. An iPad mini on its side (its short side 744) and a short desktop
// window with a mouse keep the wide layout. Synthetic channels on a test hub; both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const shots = process.env['LANDSCAPE_SHOTS']
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The layout as drawn: the chat's width, and whether the channel list stands beside it.
const layout = (p: Page) => p.evaluate(() => {
  const chat = [...document.querySelectorAll<HTMLElement>('.chat')].find((c) => c.getBoundingClientRect().width > 0)!.getBoundingClientRect()
  const list = [...document.querySelectorAll<HTMLElement>('.sidebar')].find((s) => {
    const r = s.getBoundingClientRect()
    return r.width > 0 && r.right > 0 && r.left < innerWidth && getComputedStyle(s).visibility !== 'hidden'
  })
  return { chat: Math.round(chat.width), window: innerWidth, beside: Boolean(list && list.getBoundingClientRect().right <= chat.left + 1) }
})

for (const phone of [{ name: 'an iPhone', width: 844, height: 390 }, { name: 'a large iPhone', width: 932, height: 430 }])
  test.skipIf(!ready)(`${phone.name} on its side keeps the phone layout and the phone's Settings`, async () => {
    const p = await f.page({ width: phone.width, height: phone.height }, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
      await p.waitForTimeout(400)
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: `${shots}/${phone.width}-chat.png` }) }
      expect(await layout(p)).toEqual({ chat: phone.width, window: phone.width, beside: false })
      // The list behind the menu button, its user bar leading to Settings as on a phone upright.
      await p.getByRole('button', { name: 'Channels' }).filter({ visible: true }).first().tap()
      await p.locator('.user-panel-me').filter({ visible: true }).first().tap()
      await p.locator('.profile-dock button').filter({ visible: true }).first().tap()
      await p.locator('.settings-phone-list').waitFor()
      expect(await p.locator('.settings-layer.dialog').count()).toBe(0)
      expect(await p.locator('.settings-layer').first().innerText()).not.toMatch(/\bEsc\b/)
    } finally { await p.context().close() }
  }, 60_000)

// A finger from the page (pointer, then touch), as sheet-keyboard-going's: it runs in WebKit as in Chromium.
const finger = (p: Page, down: boolean, x = 0, y = 0) => p.evaluate(({ down, x, y }) => {
  const w = window as unknown as { finger?: { el: Element; x: number; y: number } }
  if (down) w.finger = { el: document.elementFromPoint(x, y)!, x, y }
  const { el, x: fx, y: fy } = w.finger!
  const point = { identifier: 1, target: el, clientX: fx, clientY: fy, pageX: fx, pageY: fy, screenX: fx, screenY: fy }
  el.dispatchEvent(new PointerEvent(down ? 'pointerdown' : 'pointerup', { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: fx, clientY: fy, button: 0, buttons: down ? 1 : 0 }))
  const t = new Event(down ? 'touchstart' : 'touchend', { bubbles: true, cancelable: true, composed: true })
  Object.assign(t, { touches: down ? [point] : [], targetTouches: down ? [point] : [], changedTouches: [point] })
  el.dispatchEvent(t)
}, { down, x, y })

// The sheets follow the same rule (Sheet.tsx PHONE, viewport.ts isPhone): on its side a phone's menu
// is still the phone's sheet from the screen's foot, not the wide layout's menu, and as it opens the
// page lets go of the message box, so the keyboard goes down with it (keyboardGoing), as upright.
test.skipIf(!ready)("an iPhone on its side: a held message's menu is the phone's sheet, and the box lets go of the keyboard", async () => {
  const p = await f.page({ width: 844, height: 390 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').filter({ visible: true }).first()
    await box.waitFor()
    await p.locator('.message').last().waitFor()
    await box.focus()
    expect(await p.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
    const r = await p.evaluate(() => [...document.querySelectorAll('.message')].map((m) => m.getBoundingClientRect()).filter((b) => b.top > 60 && b.top + 24 < innerHeight - 80).map((b) => ({ x: b.x, y: b.y })).at(-1))
    expect(r, 'a message in view').toBeTruthy()
    await finger(p, true, r!.x + 60, r!.y + 12)
    const layer = p.locator('.sheet-layer').last()
    await layer.locator('.sheet').waitFor()
    await finger(p, false)
    await p.waitForTimeout(600)
    expect(await layer.evaluate((el) => [el.classList.contains('phone'), el.classList.contains('tablet')])).toEqual([true, false])
    // Its layer is the screen, with the dim over the chat. (A message's sheet rests at its half
    // height, lower than the foot by its own measure.)
    expect(await layer.evaluate((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height) === innerHeight, Math.round(b.width) === innerWidth] })).toEqual([0, true, true])
    expect(await p.evaluate(() => Boolean(document.elementFromPoint(12, 12)?.closest('.sheet-layer')))).toBe(true)
    expect(await p.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
  } finally { await p.context().close() }
}, 60_000)

for (const wide of [
  { name: 'an iPad mini on its side', width: 1133, height: 744, touch: true },
  { name: 'a short desktop window with a mouse', width: 1280, height: 520, touch: false },
])
  test.skipIf(!ready)(`${wide.name} keeps the wide layout`, async () => {
    const p = await f.page({ width: wide.width, height: wide.height }, { theme: 'dark' }, wide.touch ? { touch: true, ios: true } : {})
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
      await p.waitForTimeout(400)
      const got = await layout(p)
      expect(got.beside).toBe(true)
      expect(got.chat).toBeLessThan(wide.width)
    } finally { await p.context().close() }
  }, 60_000)

// The list over the box is cut to whole rows by the room it has when it opens. Opened while the box
// was still tall with a draft, it takes the rest as soon as the box has made room.
test.skipIf(!ready)('an iPhone on its side: a list opened in place of a long draft takes the room the draft leaves', async () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await f.demo.bot.application!.commands.create({ name: `check-${n}`, description: 'One more to scroll to' }, f.hub.options.config.guildId)
  const p = await f.page({ width: 844, height: 390 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').filter({ visible: true }).first(), list = p.locator('.composer-box .palette')
    const height = () => list.evaluate((e) => Math.round(e.getBoundingClientRect().height))
    await box.fill('/check')
    await list.waitFor()
    const whole = await height()
    expect(whole).toBeGreaterThan(150)
    await box.fill(Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n'))
    await list.waitFor({ state: 'detached' })
    await box.fill('/check')
    await list.waitFor()
    await expect.poll(height).toBe(whole)
  } finally { await p.context().close() }
}, 60_000)
