// Sheets and drawers inside the iPhone and iPad app. There the keyboard lies over the page
// (html[data-kb-overlay]) and the chat's foot (the message box, and the jump button over it) is moved
// by a transform even at rest, which a plain browser window never does: what is fixed inside the foot
// is then placed against it, not the screen, the foot is a layer of its own in what is painted over
// what, and the rule that lifts a sheet over the keyboard meets every sheet. Each case here is one
// that the browser tests of the same surface pass and his devices did not.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, IOS_APP_FEATURES, ready, safeArea, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const app = async (size: 'phone' | { width: number; height: number } = 'phone') => {
  const p = await f.page(size, {}, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  return p
}
// What the app says before a keyboard move: its height on the screen (0: down).
const say = (p: Page, keyboard: number) => p.evaluate((k) => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', `${k}px`); r.style.setProperty('--kb-cover', `${k}px`); r.dataset['kb'] = k ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) }, keyboard)
const hold = async (p: Page, x: number, y: number) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await p.waitForTimeout(700)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test.skipIf(!behaviour)('in the app, the message sheet opens at its half height, as it does in a browser', async () => {
  const p = await app()
  try {
    const r = (await p.locator('.message').last().boundingBox())!
    await hold(p, r.x + 60, r.y + 12)
    const sheet = p.locator('.sheet-layer.phone .sheet')
    await sheet.waitFor()
    await p.waitForTimeout(500)
    const at = await sheet.evaluate((el) => ({ top: el.getBoundingClientRect().top, view: innerHeight, half: el.classList.contains('half') }))
    expect(at.half).toBe(true)
    expect(Math.abs(at.top - at.view * 0.4)).toBeLessThanOrEqual(1)
    // A keyboard coming up under it lifts it by the keyboard's height, still at its half height; and it comes back down.
    await say(p, 300)
    await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(Math.round(at.view * 0.4) - 300)
    expect(await sheet.evaluate((el) => el.classList.contains('half'))).toBe(true)
    await say(p, 0)
    await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(Math.round(at.view * 0.4))
  } finally { await p.context().close() }
}, 60_000)

// A chat with no message box ends in a bar of its own (one he cannot write in, here). With a keyboard
// up for a field elsewhere, that bar is the chat's foot as the box is: it stands above the keyboard,
// and the list ends at it. (Only the box was lifted: the list, which gives up the keyboard's room
// in every chat, then ended in mid-air above a bar left under the keyboard.)
test.skipIf(!behaviour)('in the app, a chat that ends in a bar and not a box keeps that bar above the keyboard, the list ending at it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Closed work' })
  for (let i = 0; i < 30; i++) await thread.send(`Line ${i} of a thread he can only read.`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await rewriteState(p, state => ({ ...state, threads: state.threads.map(c => c.id === thread.id ? { ...c, permissions: String(1024n | 65536n) } : c) }))
    await p.reload()
    await f.go(p, `#/c/${thread.id}`)
    await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await p.locator('.chat > .chat-foot > .archived-bar').waitFor()
    await say(p, 300)
    const at = () => p.evaluate(() => {
      const bar = document.querySelector('.app .chat > .chat-foot > .archived-bar')!.getBoundingClientRect()
      const list = document.querySelector('.app .chat > .chat-history')!.getBoundingClientRect()
      return { above: bar.bottom <= innerHeight - 300, gap: Math.round(bar.top - list.bottom) }
    })
    await expect.poll(at).toEqual({ above: true, gap: 0 })
    await say(p, 0)
    await expect.poll(async () => (await at()).gap).toBe(0)
    expect(await p.evaluate(() => Math.round(document.querySelector('.app .chat > .chat-foot > .archived-bar')!.getBoundingClientRect().bottom))).toBe(await p.evaluate(() => innerHeight))
  } finally { await p.context().close() }
}, 90_000)

// The app's photo library, standing in (the + drawer has its photo grid only with one): access
// granted and forty pictures, whichever of this and the kit's own stand-in for the app is run first.
const PHOTOS = `(() => {
  const wrap = (app) => {
    const invoke = app.invoke
    app.invoke = async (cmd, args) => {
      if (cmd === 'photos_status') return 'granted'
      if (cmd === 'photos_recent') return args.before === undefined ? Array.from({ length: 40 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1700000000000 - i * 600000, name: 'IMG_' + i + '.jpg' })) : []
      return invoke(cmd, args)
    }
    return app
  }
  let app = window.__TAURI_INTERNALS__ && wrap(window.__TAURI_INTERNALS__)
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, get: () => app, set: (next) => { app = wrap(next) } })
})()`
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

// The chat's foot is lifted by a transform in the app, even at rest, so it is a layer of its own
// there: what opens from the box is painted with the foot, however high it is numbered. In a
// browser the + drawer (30) lies over an iPad's channel list (6); in the app the list cut it off.
// Discord's runs across the whole window there, over the servers and the channel list, with eight photos to a row; the
// message box stands 10 over it and over the keyboard alike (ours stood 20 over both), its bar 24 over the foot.
test.skipIf(!behaviour)('in the iPad app, the + drawer lies across the window, over the channel list, eight photos to a row', async () => {
  const size = { width: 1376, height: 1032 }
  const p = await f.page(size, {}, { touch: true, ios: [...IOS_APP_FEATURES, 'photos', 'photos-pick'] })
  await p.addInitScript(PHOTOS)
  await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  try {
    await safeArea(p, { top: 24, bottom: 20 })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    const boxFoot = () => p.evaluate(() => Math.round(document.querySelector('.app .chat > .chat-foot > .footer')!.getBoundingClientRect().bottom))
    expect(await boxFoot()).toBe(size.height - 20)
    await say(p, 498)
    await expect.poll(boxFoot).toBe(size.height - 498 - 10)
    await say(p, 0)
    await expect.poll(boxFoot).toBe(size.height - 20)
    await p.getByRole('button', { name: 'Add to message' }).tap()
    await p.locator('.attach-sheet.grid .attach-grid li').first().waitFor()
    const at = () => p.evaluate(() => {
      const drawer = document.querySelector('.attach-sheet')!.getBoundingClientRect(), y = Math.round(drawer.top) + 60
      return {
        across: [Math.round(drawer.left), Math.round(drawer.right) - window.innerWidth],
        on: [20, 200, drawer.width / 2, drawer.right - 20].map((x) => Boolean(document.elementFromPoint(x, y)?.closest('.attach-sheet'))),
        columns: getComputedStyle(document.querySelector('.attach-grid')!).gridTemplateColumns.split(' ').length,
        box: Math.round(drawer.top - document.querySelector('.app .chat > .chat-foot > .footer')!.getBoundingClientRect().bottom),
        bar: Math.round(window.innerHeight - document.querySelector('.attach-bar')!.getBoundingClientRect().bottom),
      }
    })
    await expect.poll(at).toEqual({ across: [0, 0], on: [true, true, true, true], columns: 8, box: 10, bar: 24 })
  } finally { await p.context().close() }
}, 60_000)

// And the jump button (4) lay over the commands (20) that open above the box, where the two meet
// on a phone: its dock was lifted beside the box, a layer above the box's.
test.skipIf(!behaviour)('in the app, the commands that open above the box lie over the jump button', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Long talk' })
  for (let i = 0; i < 40; i++) await thread.send(`Line ${i} of a long talk.\nsecond\nthird\nfourth\nfifth\nsixth`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await p.locator('.chat-history .message').first().waitFor()
    await p.locator('.chat-history').evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    const jump = p.locator('.app .chat .jump-dock.bottom .present-button')
    await jump.waitFor()
    // No line above the box (nobody typing or working), so the button stands just over the box.
    expect(await p.locator('.footer > .status-line').evaluate((el) => el.getBoundingClientRect().height)).toBe(0)
    await p.locator('.composer textarea').tap()
    await say(p, 300)
    await p.keyboard.type('/')
    await p.locator('.palette.commands').waitFor()
    const over = () => p.evaluate(() => {
      const button = document.querySelector('.app .chat .jump-dock.bottom .present-button')?.getBoundingClientRect(), list = document.querySelector('.palette.commands')?.getBoundingClientRect()
      if (!button || !list) return null
      const x = Math.round(button.left + button.width / 2), y = Math.round(button.top + button.height / 2)
      const top = document.elementFromPoint(x, y)
      return { meet: x > list.left && x < list.right && y > list.top && y < list.bottom, aboveKeyboard: button.bottom <= innerHeight - 300, top: top?.closest('.palette') ? 'commands' : top?.closest('.present-button') ? 'jump button' : (top?.className ?? null) }
    })
    await expect.poll(over).toEqual({ meet: true, aboveKeyboard: true, top: 'commands' })
    // The foot's own layer is the one named for it, over the chat's header and under a phone's list,
    // and the jump button's dock is inside it with the box: one order for both.
    expect(await p.evaluate(() => {
      const foot = document.querySelector('.app .chat > .chat-foot')!
      return [getComputedStyle(foot).zIndex, getComputedStyle(document.documentElement).getPropertyValue('--z-chat-foot').trim(), Boolean(foot.querySelector(':scope > .jump-dock.bottom')), Boolean(foot.querySelector(':scope > .footer'))]
    })).toEqual(['7', '7', true, true])
  } finally { await p.context().close() }
}, 90_000)

// In a browser nothing lifts the foot: it is no layer of its own, and what is in it is ordered
// with the rest of the page, as before there was a foot around the dock and the box.
for (const size of ['phone', { width: 1376, height: 1032 }] as const) {
  test.skipIf(!behaviour)(`in a browser (${size === 'phone' ? 'a phone' : 'an iPad'}), the chat's foot holds the jump button's dock and the box and is not a layer of its own`, async () => {
    const p = await f.page(size, {}, { touch: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.app .chat .footer').waitFor()
      expect(await p.evaluate(() => {
        const foot = document.querySelector('.app .chat > .chat-foot')!, s = getComputedStyle(foot)
        return { overlay: 'kbOverlay' in document.documentElement.dataset, holds: [...foot.children].map((el) => el.className), zIndex: s.zIndex, translate: s.translate, position: s.position }
      })).toEqual({ overlay: false, holds: ['jump-dock bottom', 'footer'], zIndex: 'auto', translate: 'none', position: 'static' })
    } finally { await p.context().close() }
  }, 60_000)
}
