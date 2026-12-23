// A sheet opened while the keyboard goes down, in the iPhone app (his iPhone, 19 Dec 12:24: typing,
// then the new thread's model pill: the picker showed high, sank with the box and came up again).
// There the keyboard lies over the page (html[data-kb-overlay]): the chat's foot is a moved box, and
// a phone's sheet layer rises with the keyboard. Two things were wrong, each for every sheet of its kind:
//  - a sheet opened from the foot (the box's menus, the model picker, a schedule) was drawn inside the
//    foot. A moved box holds fixed layers to itself: the sheet had no dim, a tap beside it reached the
//    chat, and it rode the box down with the keyboard;
//  - any sheet opened as the page sends the keyboard down (the message sheet too) was drawn lifted
//    over the leaving keyboard, and slid down with it while it rose.
// Now a sheet from the foot is a sheet of the screen (Sheet.tsx HoldsLayers), and a sheet that opens
// as the keyboard goes opens from the screen's edge at once (keyboard.ts sheetOpens). Each drawn frame
// is read here: the layer covers the screen and is never lifted, and the sheet only rises to its place.
// The keyboard is the app's, standing in: it goes a few frames after the field lets go, on its own
// clock, as his does. Both ways a tap can leave the focus: with the box until the page lets go (an
// iPhone's buttons take no focus), and gone already when the sheet opens.
// And what says the keyboard stayed after a field let go of it: a field taking the focus again, never
// time. The app's word that it went can come late (a busy bridge): put back over the keyboard after
// 600 ms of silence, the sheet (and the box) rose 336 px and fell again when the word came.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, overlayOn, startFold, type Fold } from './fold-kit.ts'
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
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const KEYBOARD = 336
// `place`: where the sheet stands once it has risen, at the height it has in that frame.
type Frame = { at: number; top: number; place: number; lift: number; layer: [number, number]; inFoot: boolean }
type Focus = 'kept' | 'gone'
// What the page keeps for this file, read through a cast of its own: no name is added to every test's Window.
type Going = { sheetFilm: Frame[]; keyboardSaid: number }

// The chat as the app shows it with the keyboard up over a draft, and what stands in for the phone:
// where a tap leaves the focus, and the keyboard going down once no field has it.
// `says`: how long after the last field lets go the app says the keyboard went (null: it never does).
async function typing(channel: string, focus: Focus, says: number | null = focus === 'kept' ? 50 : 120) {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${channel}`)
  await overlayOn(p)
  const box = p.locator('.composer textarea').first()
  await box.waitFor()
  await box.focus()
  await appKeyboard(p, KEYBOARD)
  await expect.poll(() => p.locator('.chat-foot').first().evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))).toBeGreaterThan(KEYBOARD - 40)
  await box.fill('A draft, half typed')
  await p.evaluate(({ focus, says }) => {
    const field = (el: Element | null) => Boolean(el?.matches('textarea, input'))
    // An iPhone's button takes no focus: the box keeps it until the page lets go. Or the focus has
    // left the box by the time anything opens (a control that takes it).
    if (focus === 'kept') addEventListener('mousedown', (e) => { if ((e.target as Element).closest('button')) e.preventDefault() }, true)
    else addEventListener('pointerdown', (e) => { if ((e.target as Element).closest('button') && field(document.activeElement)) (document.activeElement as HTMLElement).blur() }, true)
    // The keyboard goes down some frames after the last field lets go, and the app says so then.
    const page = window as unknown as Going
    page.keyboardSaid = 0
    if (says !== null) addEventListener('focusout', () => setTimeout(() => {
      if (field(document.activeElement) || page.keyboardSaid) return
      const r = document.documentElement
      r.dataset['kbAt'] = String(Date.now())
      r.style.setProperty('--kb-duration', '250ms')
      r.style.setProperty('--kb-height', '0px')
      r.style.setProperty('--kb-cover', '0px')
      r.dataset['kb'] = 'closed'
      window.dispatchEvent(new Event('vocorum:viewport'))
      page.keyboardSaid = performance.now()
    }, says), true)
    // Every frame the newest sheet is drawn in.
    page.sheetFilm = []
    const frame = () => {
      const layer = [...document.querySelectorAll<HTMLElement>('.sheet-layer.phone')].at(-1)
      const sheet = layer?.querySelector('.sheet')
      if (layer && sheet) {
        const l = layer.getBoundingClientRect()
        const lifted = getComputedStyle(layer).translate
        page.sheetFilm.push({ at: performance.now(), top: sheet.getBoundingClientRect().top, place: innerHeight - (sheet as HTMLElement).offsetHeight, lift: lifted === 'none' ? 0 : -(parseFloat(lifted.split(' ')[1] ?? '0') || 0), layer: [Math.round(l.top), Math.round(l.height)], inFoot: Boolean(layer.closest('.chat-foot')) })
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, { focus, says })
  return p
}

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

// The film of a sheet's opening, judged: on the screen's own layer with its dim, never lifted over the
// keyboard that is going, and only ever rising to where it rests (its own spring passes it by a few points).
async function judged(p: Page, what: string, { half = false } = {}) {
  const sheet = p.locator('.sheet-layer.phone .sheet').last()
  await sheet.waitFor()
  // The keyboard has gone, and everything has come to rest.
  await expect.poll(() => p.evaluate(() => (window as unknown as Going).keyboardSaid > 0), { message: `${what}: the keyboard went down` }).toBe(true)
  await p.waitForTimeout(900)
  const view = p.viewportSize()!.height
  const film = await p.evaluate(() => (window as unknown as Going).sheetFilm)
  const rest = film.at(-1)!
  expect(film.length, `${what}: frames`).toBeGreaterThan(5)
  expect.soft(film.filter((x) => x.inFoot).length, `${what}: frames drawn inside the chat's foot`).toBe(0)
  expect.soft(film.filter((x) => x.layer[0] !== 0 || x.layer[1] !== view).length, `${what}: frames whose layer is not the screen (first ${JSON.stringify(film[0]!.layer)})`).toBe(0)
  expect.soft(Math.max(...film.map((x) => x.lift)), `${what}: most the layer stood lifted over the keyboard`).toBeLessThan(1)
  // Rising only: no frame lower than the one before it, until it has reached its place. (A list that comes while
  // the sheet is open makes it taller, and gives it a new place.)
  const placeOf = (x: Frame) => (half ? rest.top : x.place)
  const reached = film.findIndex((x) => x.top <= placeOf(x) + 1)
  const sank = film.slice(1, reached + 1).map((x, i) => x.top - film[i]!.top).filter((d) => d > 2)
  expect.soft(sank, `${what}: frames where the rising sheet went down (tops ${film.slice(0, 8).map((x) => Math.round(x.top)).join(', ')})`).toEqual([])
  expect.soft(Math.round(film[0]!.top), `${what}: first drawn at the screen's foot or lower than its place, not over it`).toBeGreaterThan(Math.round(rest.top) + 100)
  expect.soft(Math.round(Math.max(...film.map((x) => placeOf(x) - x.top))), `${what}: how far it passed its place`).toBeLessThan(24)
  // At rest on the screen's foot, the box back down, and a tap beside the sheet is the sheet's (it closes).
  // (A sheet at its half height rests lower by its own measure.)
  if (!half) expect.soft(Math.round(view - (await sheet.evaluate((el) => el.getBoundingClientRect().bottom))), `${what}: at the screen's foot`).toBe(0)
  expect.soft(await p.evaluate(() => Boolean(document.elementFromPoint(195, 120)?.closest('.sheet-layer'))), `${what}: the dim covers the chat`).toBe(true)
  await p.evaluate(() => { (window as unknown as Going).sheetFilm = [] })
}

for (const focus of ['kept', 'gone'] as const) {
  test.skipIf(!behaviour)(`as the app, typing: the new thread's model picker opens from the screen's foot as the keyboard goes (focus ${focus})`, async () => {
    const p = await typing(f.demo.kimaki.id, focus)
    try {
      await p.locator('.new-thread-model button.model-pill').tap()
      await judged(p, 'model picker')
      // The draft is kept, and the picker closes on a tap beside it.
      await p.touchscreen.tap(195, 120)
      await p.locator('.sheet-layer.phone').waitFor({ state: 'detached' })
      expect(await p.locator('.composer textarea').first().inputValue()).toBe('A draft, half typed')
    } finally { await p.context().close() }
  }, 60_000)
}

// Not from the foot: the message sheet, a hold on a message while he types. The box keeps the focus
// (a hold on words takes none), and the page sends the keyboard down as the sheet opens.
test.skipIf(!behaviour)('as the app, typing: a held message\'s sheet opens from the screen\'s foot as the keyboard goes', async () => {
  const p = await typing(f.demo.thread.id, 'kept')
  try {
    const r = (await p.locator('.message').last().boundingBox())!
    await finger(p, true, r.x + 60, r.y + 12)
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await finger(p, false)
    await judged(p, 'message sheet', { half: true })
  } finally { await p.context().close() }
}, 60_000)

// A sheet that keeps the keyboard is still over it: a field that keeps the focus keeps its keyboard
// (an edit in the chat's list is not the box, and the page does not let go of it for a sheet).
test.skipIf(!behaviour)('as the app: a sheet opened while a field keeps the keyboard stands over it', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await overlayOn(p)
    await p.locator('.message').last().waitFor()
    // A field in the chat that is not the box, focused, with the keyboard up for it.
    await p.evaluate(() => {
      const field = Object.assign(document.createElement('input'), { className: 'probe-field' })
      field.style.cssText = 'position: absolute; top: 0; left: 0; width: 40px; height: 20px; opacity: 0.01'
      document.querySelector('.chat-history')!.prepend(field)
      field.focus({ preventScroll: true })
    })
    await appKeyboard(p, KEYBOARD)
    await p.waitForTimeout(400)
    // A message in view above the keyboard.
    await p.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight })
    const r = await p.evaluate((kb) => [...document.querySelectorAll('.message')].map((m) => m.getBoundingClientRect()).filter((b) => b.top > 70 && b.top + 24 < innerHeight - kb - 80).map((b) => ({ x: b.x, y: b.y })).at(-1), KEYBOARD)
    expect(r, 'a message in view').toBeTruthy()
    await finger(p, true, r!.x + 60, r!.y + 12)
    const layer = p.locator('.sheet-layer.phone').last()
    await layer.locator('.sheet').waitFor()
    await finger(p, false)
    await p.waitForTimeout(600)
    expect(await p.evaluate(() => document.activeElement?.className)).toBe('probe-field')
    const lifted = () => layer.evaluate((el) => { const t = getComputedStyle(el).translate; return t === 'none' ? 0 : Math.abs(parseFloat(t.split(' ')[1] ?? '0') || 0) })
    expect(await lifted()).toBe(KEYBOARD)
    // And it comes down with the keyboard when that goes.
    await appKeyboard(p, 0)
    await expect.poll(lifted).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// The app's word comes late: 900 ms after the box let go. Until then nothing says the keyboard stayed,
// and the sheet keeps the place it opened in.
for (const focus of ['kept', 'gone'] as const) {
  test.skipIf(!behaviour)(`as the app, typing: a sheet opened as the keyboard goes is not put back over it while the app's word is late (focus ${focus})`, async () => {
    const p = await typing(f.demo.kimaki.id, focus, 900)
    try {
      await p.locator('.new-thread-model button.model-pill').tap()
      await p.locator('.sheet-layer.phone .sheet').last().waitFor()
      await expect.poll(() => p.evaluate(() => (window as unknown as Going).keyboardSaid > 0), { message: 'the app said the keyboard went', timeout: 5000 }).toBe(true)
      await p.waitForTimeout(500)
      const film = await p.evaluate(() => (window as unknown as Going).sheetFilm)
      expect(film.length).toBeGreaterThan(5)
      expect.soft(Math.max(...film.map((x) => x.lift)), 'most the sheet stood lifted over the keyboard that was going').toBeLessThan(1)
      // The box behind it did not come back up either.
      expect.soft(Math.round(p.viewportSize()!.height - (await p.locator('.composer-box').first().evaluate((el) => el.getBoundingClientRect().bottom))), 'the box at rest at the screen\'s foot').toBeLessThan(60)
      expect(Math.round(p.viewportSize()!.height - (await p.locator('.sheet-layer.phone .sheet').last().evaluate((el) => el.getBoundingClientRect().bottom)))).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

  // The keyboard stays after all: a field takes the focus (one in the sheet, under the finger) before
  // the app has said anything, and it never does, as nothing moved. The sheet goes over the keyboard at
  // once. (After the box had let go by itself it stayed under the keyboard for good; led by the page,
  // it came up only once 600 ms had passed.)
  test.skipIf(!behaviour)(`as the app, typing: a field that takes the focus again keeps the keyboard, and the open sheet goes over it at once (focus ${focus})`, async () => {
    const p = await typing(f.demo.kimaki.id, focus, null)
    try {
      await p.locator('.new-thread-model button.model-pill').tap()
      const sheet = p.locator('.sheet-layer.phone .sheet').last()
      await sheet.waitFor()
      const focused = await sheet.evaluate((el) => {
        const field = Object.assign(document.createElement('input'), { className: 'probe-field' })
        field.style.cssText = 'position: absolute; top: 0; left: 0; width: 40px; height: 20px; opacity: 0.01'
        el.prepend(field)
        field.focus({ preventScroll: true })
        return performance.now()
      })
      await p.waitForTimeout(900)
      const film = await p.evaluate(() => (window as unknown as Going).sheetFilm)
      const over = film.find((x) => x.at >= focused && Math.round(x.lift) === 336)
      expect(over, `the sheet over the keyboard (lift at the end ${Math.round(film.at(-1)!.lift)})`).toBeTruthy()
      expect.soft(Math.round(over!.at - focused), 'how long after the field took the focus').toBeLessThan(350)
      expect(Math.round(film.at(-1)!.lift)).toBe(KEYBOARD)
      expect(await p.evaluate(() => document.activeElement?.className)).toBe('probe-field')
    } finally { await p.context().close() }
  }, 60_000)
}
