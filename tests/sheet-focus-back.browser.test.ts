// What a phone's sheet leaves behind it and beside it (review batch530, K3 and K4).
// Focus: a sheet opened while he types took the focus from the box as the keyboard went, and gave it
// to nothing as it closed (the page's body): the next key or a screen reader started from the top of
// the page. On an iPhone and an iPad a tap moves no focus, so what "opened" the sheet was the box, and
// a touch screen puts no focus back into a text field by itself (the keyboard would come up again).
// Now it goes to the control that was pressed; and a box a hardware keyboard was typing into (an iPad,
// no on-screen keyboard up) takes the focus back, so the typing goes on.
// The chat's snackbar (an error, a notice) stands in the chat's foot: with a layer open over the app it
// lay under that layer's dim and behind the sheet, its Dismiss out of reach. On a phone it is drawn at
// the screen's head over the layer for as long as one is open.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, overlayOn, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // A project channel whose new threads can start on a chosen model: the pills over its box.
  await kimakiModel(f.demo)
  const guild = f.demo.kimaki.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'new-session').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'new-session', description: 'Start a new session in this channel', options: [
    { name: 'prompt', description: 'The first prompt', type: 3 },
    { name: 'model', description: 'Model for this session', type: 3, autocomplete: true },
    { name: 'variant', description: 'Thinking level, or none', type: 3, autocomplete: true },
  ] }])
  await f.demo.thread.send('A message to hold, and to fail to delete')
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const KEYBOARD = 336
const focusNow = (p: Page) => p.evaluate(() => {
  const el = document.activeElement
  return { tag: el?.tagName ?? '', name: el?.getAttribute('aria-label') ?? el?.className ?? '', pill: Boolean(el?.matches('.new-thread-model .model-pill')), text: Boolean(el?.matches('textarea, input')) }
})

// A finger from the page (pointer, then touch), as sheet-film's: it runs in WebKit as in Chromium.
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

test.skipIf(!behaviour)('an iPhone, as the app, typing: a sheet from the box gives the focus back to the control that opened it, never to the box or to nothing', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await overlayOn(p)
    const box = p.locator('.composer textarea').first()
    await box.waitFor()
    await p.evaluate(() => {
      const field = (el: Element | null) => Boolean(el?.matches('textarea, input'))
      // An iPhone's button takes no focus: the box keeps it until the page lets go.
      addEventListener('mousedown', (e) => { if ((e.target as Element).closest('button')) e.preventDefault() }, true)
      // Its keyboard goes down a few frames after the last field lets go, and the app says so then.
      addEventListener('focusout', () => setTimeout(() => {
        const r = document.documentElement
        if (field(document.activeElement) || r.dataset['kb'] !== 'open') return
        r.dataset['kbAt'] = String(Date.now())
        r.style.setProperty('--kb-duration', '250ms')
        r.style.setProperty('--kb-height', '0px')
        r.style.setProperty('--kb-cover', '0px')
        r.dataset['kb'] = 'closed'
        window.dispatchEvent(new Event('vocorum:viewport'))
      }, 50), true)
    })
    const pill = p.locator('.new-thread-model button.model-pill')
    await pill.waitFor()
    const closes: Array<[string, () => Promise<unknown>]> = [
      ['a tap beside it', () => p.touchscreen.tap(195, 120)],
      ['Escape', () => p.keyboard.press('Escape')],
      ['Back', () => p.evaluate(() => history.back())],
    ]
    for (const [way, close] of closes) {
      await box.tap()
      await appKeyboard(p, KEYBOARD)
      await expect.poll(() => p.locator('.chat-foot').first().evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))).toBeGreaterThan(KEYBOARD - 40)
      await box.fill('A draft, half typed')
      await pill.tap()
      await p.locator('.sheet-layer.phone .sheet').waitFor()
      await expect.poll(() => p.evaluate(() => document.documentElement.dataset['kb']), { message: `${way}: the keyboard went as the sheet opened` }).toBe('closed')
      await p.waitForTimeout(350)
      await close()
      await p.locator('.sheet-layer.phone').waitFor({ state: 'detached' })
      const at = await focusNow(p)
      expect.soft(at.pill, `${way}: the focus is on the model pill (on ${at.tag} ${at.name})`).toBe(true)
      expect.soft(at.text, `${way}: no text field took the focus`).toBe(false)
      // The keyboard stays down, and the draft is kept.
      await p.waitForTimeout(200)
      expect.soft(await p.evaluate(() => document.documentElement.dataset['kb']), `${way}: the keyboard`).toBe('closed')
      expect(await box.inputValue()).toBe('A draft, half typed')
    }
  } finally { await p.context().close() }
}, 90_000)

// A hardware keyboard: the box has the focus with no on-screen keyboard up. A hold on Send (a touch,
// which moves no focus) opens its sheet, and Escape closes it: the focus is back in the box.
test.skipIf(!behaviour)('an iPad, as the app, with a hardware keyboard: a sheet from the box gives the focus back to the box', async () => {
  const p = await f.page({ width: 1024, height: 1366 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.waitFor()
    await box.focus()
    await p.keyboard.type('Draft from a keyboard')
    const send = p.locator('.composer [aria-label="Send"]').filter({ visible: true }).first()
    const r = (await send.boundingBox())!
    await send.dispatchEvent('contextmenu', { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 })
    await p.locator('.sheet-layer .sheet').first().waitFor()
    await p.waitForTimeout(350)
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    const at = await focusNow(p)
    expect(at.text && at.tag === 'TEXTAREA', `the focus is in the box (on ${at.tag} ${at.name})`).toBe(true)
    // And the typing goes on where it was.
    await p.keyboard.type(', and more')
    expect(await box.inputValue()).toBe('Draft from a keyboard, and more')
  } finally { await p.context().close() }
}, 60_000)

for (const [mode, app] of MODES) {
  test.skipIf(!behaviour)(`a phone, ${mode}: the chat's error is drawn over a sheet open over the app, and its Dismiss is reached`, async () => {
    const channel = f.demo.thread.id
    const p = await f.page('phone', { theme: 'dark' }, { ...app, touch: true })
    try {
      // The hub cannot be reached for a delete: the chat says so in its snackbar.
      await p.route(`**/client/channels/${channel}/messages/*`, (r) => (r.request().method() === 'DELETE' ? r.abort('connectionreset') : r.fallback()))
      await f.go(p, `#/c/${channel}`)
      if (app.ios) await overlayOn(p)
      const message = p.locator('.message', { hasText: 'A message to hold, and to fail to delete' }).last()
      await message.waitFor()
      const hold = async (at: { x: number; y: number }) => {
        await finger(p, true, at.x + 60, at.y + 12)
        await p.locator('.sheet-layer.phone .sheet').waitFor()
        await finger(p, false)
        await p.waitForTimeout(450)
      }
      await hold((await message.boundingBox())!)
      await p.locator('.sheet-item', { hasText: 'Delete Message' }).tap()
      await p.locator('.sheet-answer', { hasText: /^Delete$/ }).tap()
      const bar = p.locator('.snackbar[role=alert]')
      await bar.waitFor()
      await p.locator('.sheet-layer.phone').waitFor({ state: 'detached' })
      // With nothing open over the app it stands over the chat's foot, as ever.
      expect(await bar.evaluate((el) => Boolean(el.closest('.chat-foot')))).toBe(true)
      // A sheet opens over the app (a hold on a message the snackbar does not lie over): the error is
      // over it, whole, and under a finger.
      const clear = await p.evaluate(() => {
        const bar = document.querySelector('.snackbar')!.getBoundingClientRect().top
        return [...document.querySelectorAll('.app .chat .message')].map((m) => m.getBoundingClientRect()).filter((b) => b.top > 80 && b.top + 30 < bar).map((b) => ({ x: b.x, y: b.y })).at(-1)
      })
      expect(clear, 'a message in view above the snackbar').toBeTruthy()
      await hold(clear!)
      const seen = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        const dismiss = el.querySelector('button')!.getBoundingClientRect()
        return { inFoot: Boolean(el.closest('.chat-foot')), onTop: Boolean(top && el.contains(top)), dismissOnTop: el.contains(document.elementFromPoint(dismiss.left + dismiss.width / 2, dismiss.top + dismiss.height / 2)), overSheet: r.bottom > document.querySelector('.sheet-layer.phone .sheet')!.getBoundingClientRect().top }
      })
      expect.soft(seen.onTop, 'the error is the topmost thing where it is drawn').toBe(true)
      expect.soft(seen.dismissOnTop, 'its Dismiss is under a finger').toBe(true)
      expect.soft(seen.overSheet, 'it lies over the sheet\'s own rows').toBe(false)
      // Dismissed there, the sheet stays open.
      await bar.getByRole('button', { name: 'Dismiss' }).tap()
      await bar.waitFor({ state: 'detached' })
      expect(await p.locator('.sheet-layer.phone .sheet').count()).toBe(1)
      await p.touchscreen.tap(195, 120)
      await p.locator('.sheet-layer.phone').waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 60_000)
}
