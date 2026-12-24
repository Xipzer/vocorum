// Surfaces outside the chat under the iPhone and iPad app's keyboard. There the keyboard lies over the page
// (html[data-kb-overlay]) and the window keeps the whole screen: a page, a dialog or a sheet that holds the
// focused field ends at the keyboard's top, as it does in a browser whose window the keyboard makes shorter,
// and the field stands above the keyboard. The chat, which lifts its own foot over the keyboard, is not
// lifted twice. Each case runs as the app (fold-kit's `ios`), on a phone and an iPad.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { searchServer } from './whole-server-search.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const IPAD = { width: 1376, height: 1032 }
const SIZES = [['a phone', 'phone', 336], ['an iPad', IPAD, 420]] as const
type Size = (typeof SIZES)[number][1]

// What the app says before a keyboard move: its height on the screen (0: down).
const say = (p: Page, keyboard: number) => p.evaluate((k) => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', `${k}px`); r.style.setProperty('--kb-cover', `${k}px`); r.dataset['kb'] = k ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) }, keyboard)
// Stills, when asked for (KB_ROOM_STILLS=<folder>), named by surface and theme.
const shots = process.env['KB_ROOM_STILLS']
// The keyboard is drawn in, as a grey block where it lies (a test window has none).
const still = async (p: Page, name: string, keyboard: number) => {
  if (!shots) return
  await p.waitForTimeout(300)
  await p.evaluate((k) => document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;left:0;right:0;bottom:0;height:${k}px;background:#8e8e93;opacity:.92;z-index:99999;display:grid;place-items:center;font:600 15px system-ui;color:#fff">keyboard</div>`), keyboard)
  await p.screenshot({ path: path.join(shots, `${name}.png`) })
}

const app = async (size: Size, theme = '') => {
  const p = await f.page(size, theme ? { theme } : {}, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await p.locator('.chat-header .chat-title').waitFor()
  return p
}
const channels = async (p: Page, size: Size) => {
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel-me').locator('visible=true').first().waitFor()
  await p.waitForTimeout(400)
}

const settingsField = async (p: Page, size: Size) => {
  await channels(p, size)
  await p.locator('.user-panel-me').locator('visible=true').first().tap()
  await p.locator('.profile-dock button').or(p.getByText('User Settings', { exact: true })).first().tap()
  await p.locator('.settings-layer').waitFor()
  const row = p.locator('.settings-phone-row', { hasText: /^My Account$/ })
  if (await row.count()) await row.tap()
  const field = p.locator('.settings-layer').getByRole('textbox', { name: 'Device name' })
  await field.waitFor()
  await field.focus()
  return field
}
for (const [name, size, keyboard] of SIZES)
  test.skipIf(!behaviour)(`as the app on ${name}: a low field in Settings (My Account's Device name) stands above the keyboard, and the page scrolls to its end above it`, async () => {
    const p = await app(size)
    try {
      const field = await settingsField(p, size)
      await say(p, keyboard)
      const top = await p.evaluate((k) => innerHeight - k, keyboard)
      await expect.poll(() => field.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)), { message: 'the field above the keyboard' }).toBeLessThanOrEqual(top)
      expect(await field.evaluate((el) => el.getBoundingClientRect().top), 'the field still in view').toBeGreaterThanOrEqual(0)
      // The page's scroller (Settings' column on a phone, its card's body on an iPad), scrolled to its end.
      const scroller = () => field.evaluate((el) => {
        let s = el.parentElement!
        while (!/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement!
        s.scrollTop = s.scrollHeight
        return Math.round(s.getBoundingClientRect().bottom)
      })
      expect(await scroller(), "the page's end above the keyboard").toBeLessThanOrEqual(top)
      // The keyboard gone, the page has its whole height again.
      await say(p, 0)
      await expect.poll(scroller).toBeGreaterThan(top + keyboard / 2)
    } finally { await p.context().close() }
  }, 90_000)

const customStatus = async (p: Page, size: Size) => {
  await channels(p, size)
  await p.locator('.user-panel-me').locator('visible=true').first().tap()
  // A phone's and an iPad's own profile (the iPad's in a form card) has the custom status at once.
  await p.getByText(/Set Custom Status|Add Status|custom status/i).locator('visible=true').first().tap()
  const dialog = p.getByRole('dialog', { name: 'Set a custom status' })
  await dialog.locator('input').first().waitFor()
  await dialog.locator('input').first().focus()
  return dialog
}
test.skipIf(!behaviour)('short landscape: the focused dialog field and both actions stay reachable above the keyboard', async () => {
  const p = await app('phone')
  try {
    await p.setViewportSize({ width: 667, height: 320 })
    const dialog = await customStatus(p, 'phone')
    const field = dialog.locator('input').first()
    await field.fill('Keep this status draft')
    await say(p, 162)
    await expect.poll(() => dialog.evaluate(el => {
      const card = el.getBoundingClientRect()
      return card.top >= 0 && card.bottom <= 158 && [...el.querySelectorAll('input, .modal-footer button')].every(control => {
        const r = control.getBoundingClientRect()
        return control.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
    })).toBe(true)
    await say(p, 0)
    await expect.poll(() => dialog.evaluate(el => el.getBoundingClientRect().bottom)).toBeGreaterThan(158)
    expect(await field.inputValue()).toBe('Keep this status draft')
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size, keyboard] of SIZES)
  test.skipIf(!behaviour)(`as the app on ${name}: the custom status dialog's Save stands above the keyboard, the dialog centred in the room above it`, async () => {
    const p = await app(size)
    try {
      const dialog = await customStatus(p, size)
      await say(p, keyboard)
      const top = await p.evaluate((k) => innerHeight - k, keyboard)
      const save = dialog.getByRole('button', { name: 'Save' })
      await expect.poll(() => save.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)), { message: 'Save above the keyboard' }).toBeLessThanOrEqual(top)
      const at = await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } })
      // A phone's dialog is a sheet on the keyboard; an iPad's is centred in what the keyboard leaves.
      if (size === 'phone') expect(Math.round(at.bottom)).toBe(top)
      else expect(Math.abs((at.top + at.bottom) / 2 - top / 2)).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 90_000)

for (const [name, size] of SIZES)
  test.skipIf(!behaviour)(`as the app on ${name}: the custom status comes up over his card, which stays, and Cancel leads back to it`, async () => {
    const p = await app(size)
    try {
      const dialog = await customStatus(p, size), card = p.locator('.sheet-layer').filter({ has: p.locator('.profile-bubble') })
      expect(await card.count()).toBe(1)
      expect(await card.getAttribute('data-leaving')).toBe(null)
      const cancel = dialog.getByRole('button', { name: 'Cancel' })
      const seen = () => cancel.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })
      await expect.poll(seen, { message: 'over the card' }).toBe(true)
      if (shots) { await p.waitForTimeout(500); await p.screenshot({ path: path.join(shots, `status-over-${size === 'phone' ? 'phone' : 'ipad'}.png`) }) }
      await cancel.tap()
      await dialog.waitFor({ state: 'detached' })
      await p.waitForTimeout(400)
      expect(await card.count()).toBe(1)
      // What he saves stands on the card at once.
      await card.locator('.profile-bubble').tap()
      await dialog.locator('input').first().fill('Support has arrived')
      await dialog.getByRole('button', { name: 'Save' }).tap()
      await dialog.waitFor({ state: 'detached' })
      await expect.poll(() => card.locator('.profile-bubble').innerText()).toBe('Support has arrived')
    } finally { await p.evaluate(() => fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ custom_status: null }) })).catch(() => {}); await p.context().close() }
  }, 90_000)

// The chat lifts its own foot over the keyboard (keyboard.ts): with a field focused beside it (the channel
// list's search on an iPad) the foot stands where it does for the chat's own box, and the chat keeps the
// whole screen. Room given to the chat's surface as well would lift it twice.
test.skipIf(!behaviour)("as the app on an iPad: a field beside the chat leaves the chat's lift as it is (no double lift)", async () => {
  const p = await app(IPAD)
  try {
    const at = () => p.evaluate(() => {
      const chat = document.querySelector('.app > .chat')!.getBoundingClientRect()
      const foot = document.querySelector('.app > .chat > .chat-foot')!.getBoundingClientRect()
      return { chat: Math.round(chat.bottom), foot: Math.round(foot.bottom) }
    })
    await p.locator('.app > .chat .composer textarea').focus()
    await say(p, 420)
    await p.waitForTimeout(400)
    const own = await at()
    expect(own.chat).toBe(1032)
    expect(own.foot).toBeLessThanOrEqual(1032 - 420)
    await say(p, 0)
    await p.waitForTimeout(400)
    await p.locator('.sidebar input').locator('visible=true').first().focus()
    expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.sidebar')))).toBe(true)
    await say(p, 420)
    await p.waitForTimeout(400)
    expect(await at()).toEqual(own)
  } finally { await p.context().close() }
}, 90_000)

// Before and after stills (KB_ROOM_STILLS): a phone as the app, in Vocorum and Dark, the keyboard up.
test.skipIf(!behaviour || !shots)('stills: the three surfaces with the keyboard up, as the app on a phone', async () => {
  const tag = process.env['KB_ROOM_TAG'] ?? 'after'
  for (let i = 1; i <= 12; i++) await f.demo.website.send(`Osprey count ${i}: two birds over the estuary at first light.`)
  await f.hub.search.flush()
  for (const theme of ['', 'dark']) {
    const look = theme || 'vocorum'
    let p = await app('phone', theme)
    await settingsField(p, 'phone')
    await say(p, 336)
    await still(p, `12-kb-room-${tag}-settings-${look}`, 336)
    await p.context().close()
    p = await app('phone', theme)
    await customStatus(p, 'phone')
    await say(p, 336)
    await still(p, `12-kb-room-${tag}-custom-status-${look}`, 336)
    await p.context().close()
    p = await f.page('phone', theme ? { theme } : {}, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await searchServer(p)
    const field = p.getByRole('textbox', { name: 'Search messages' })
    await field.fill('osprey')
    await p.waitForTimeout(800)
    await say(p, 336)
    await p.waitForTimeout(300)
    await p.locator('.search-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await still(p, `12-kb-room-${tag}-search-${look}`, 336)
    await p.context().close()
  }
}, 180_000)

test.skipIf(!behaviour)('opening the server menu from search does not rise past its resting place while the keys close', async () => {
  const p = await app('phone')
  try {
    const draft = p.locator('.composer textarea')
    await draft.fill('Keep the draft')
    await channels(p, 'phone')
    const search = p.locator('.sidebar.open .thread-search-tools input')
    await search.fill('work')
    const dock = p.locator('.sidebar.open > .user-panel')
    const bottom = () => dock.evaluate((el) => el.getBoundingClientRect().bottom)
    const rest = await bottom()
    await say(p, 336)
    await expect.poll(bottom).toBeCloseTo(rest - 336, 0)
    // Native keyboard dismissal is asynchronous. The menu is already opening when
    // the shell finally reports zero height. Neither event should re-anchor it.
    await p.locator('.side-title').tap()
    const menu = p.locator('.sheet-layer.phone > .sheet')
    const edge = () => menu.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom)
    expect(await edge()).toBeCloseTo(0, 0)
    await say(p, 0)
    await expect.poll(bottom).toBeCloseTo(rest, 0)
    expect(await edge()).toBeCloseTo(0, 0)
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    expect(await search.inputValue()).toBe('work')
    expect(await draft.inputValue()).toBe('Keep the draft')
  } finally { await p.context().close() }
}, 30_000)
