// Surfaces outside the chat under the iPhone and iPad app's keyboard. There the keyboard lies over the page
// (html[data-kb-overlay]) and the window keeps the whole screen: a page, a dialog or a sheet that holds the
// focused field ends at the keyboard's top, as it does in a browser whose window the keyboard makes shorter,
// and the field stands above the keyboard. The chat, which lifts its own foot over the keyboard, is not
// lifted twice. Each case runs as the app (fold-kit's `ios`), on a phone and an iPad.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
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
  const dialog = p.getByRole('dialog', { name: 'Set Custom Status' })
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

// The keyboard's move, slowed down and held on its way.
const slow = (p: Page, keyboard: number) => p.evaluate((k) => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '20000ms'); r.style.setProperty('--kb-height', `${k}px`); r.style.setProperty('--kb-cover', `${k}px`); r.dataset['kb'] = k ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) }, keyboard)
const cardAt = (p: Page, share: number) => p.evaluate((share) => {
  const card = document.querySelector<HTMLElement>('.overlay > .modal')!, run = card.getAnimations().find((a) => a.id === 'kb-move')
  if (!run) return null
  run.pause()
  run.currentTime = 20_000 * share
  return { way: run.effect!.getComputedTiming().progress!, bottom: card.getBoundingClientRect().bottom }
}, share)
for (const [name, size, keyboard] of SIZES)
  test.skipIf(!behaviour)(`as the app on ${name}: a dialog rides up and down with the keyboard, and a sheet behind it stays`, async () => {
    const p = await app(size)
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      const dialog = await customStatus(p, size)
      await p.waitForTimeout(700)
      const bottom = () => dialog.evaluate((el) => el.getBoundingClientRect().bottom)
      const behind = () => p.evaluate(() => [...document.querySelectorAll('.sheet-layer.phone')].map((el) => Math.round(el.getBoundingClientRect().bottom)))
      const low = await bottom(), under = await behind()
      const high = size === 'phone' ? low - keyboard : low - keyboard / 2
      for (const [to, from, end] of [[keyboard, low, high], [0, high, low]] as const) {
        await slow(p, to)
        await expect.poll(() => cardAt(p, 0.02)).not.toBe(null)
        for (const share of [0.05, 0.2, 0.5]) {
          const at = (await cardAt(p, share))!
          expect(Math.abs(at.bottom - (from + (end - from) * at.way)), `to ${to}, at ${share}`).toBeLessThanOrEqual(1.5)
          expect(await behind(), 'the sheet behind it').toEqual(under)
          expect(await p.evaluate(() => document.querySelector('.overlay:has(> .modal)')!.getBoundingClientRect().bottom - innerHeight), 'the dimming, whole').toBe(0)
        }
        await p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
        await expect.poll(async () => Math.abs(await bottom() - end)).toBeLessThanOrEqual(1.5)
      }
    } finally { await p.context().close() }
  }, 90_000)

// The app takes the home bar's room away as it announces the keyboard, and the keyboard moves a moment later.
test.skipIf(!behaviour || engine !== 'chromium')('as the app on a phone: a dialog never drops before it rises, also one still coming in', async () => {
  for (const opening of [false, true]) {
    const p = await app('phone')
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      const cdp = await p.context().newCDPSession(p)
      const home = (px: number) => cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { bottom: px, bottomMax: 34 } } as never)
      await home(34)
      const dialog = await customStatus(p, 'phone')
      if (!opening) await p.waitForTimeout(700)
      else await dialog.evaluate((el) => { const a = el.getAnimations().find((a) => a instanceof CSSAnimation); a?.cancel(); el.style.animationDuration = '4s'; el.style.animationName = 'none'; void el.getBoundingClientRect(); el.style.animationName = '' })
      await dialog.locator('input').first().focus()
      const top = () => dialog.evaluate((el) => el.getBoundingClientRect().top)
      const was = await top()
      await p.evaluate(() => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '400ms'); r.style.setProperty('--kb-height', '336px'); r.style.setProperty('--kb-cover', '336px'); r.dataset['kb'] = 'open' })
      await home(0)
      expect(await top()).toBeLessThanOrEqual(was + 0.5)
      const tops = await dialog.evaluate(async (el) => {
        const tops: number[] = []
        document.documentElement.dataset['kbMoving'] = String(Date.now())
        const until = performance.now() + 900
        while (performance.now() < until) { await new Promise((ok) => requestAnimationFrame(ok)); tops.push(el.getBoundingClientRect().top) }
        return tops
      })
      for (let i = 1; i < tops.length; i++) expect(tops[i]!, `${opening ? 'opening' : 'standing'}, frame ${i}`).toBeLessThanOrEqual(tops[i - 1]! + 0.5)
      expect(Math.max(...tops.slice(1).map((t, i) => tops[i]! - t)), 'no leap').toBeLessThan(200)
      expect(await dialog.evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))).toBe(336)
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!behaviour)('as the app on a phone: a page over the chat has its whole height as the keyboard leaves, and nothing of the chat shows under it', async () => {
  const p = await app('phone')
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await searchServer(p)
    await p.getByRole('textbox', { name: 'Search messages' }).focus()
    await say(p, 336)
    const foot = () => p.evaluate(() => Math.round(document.querySelector('[data-kb-room], .search-page')!.getBoundingClientRect().bottom))
    const height = await p.evaluate(() => innerHeight)
    await expect.poll(foot).toBe(height - 336)
    await slow(p, 0)
    await p.waitForTimeout(100)
    expect(await p.evaluate(() => document.querySelectorAll('[data-kb-room]').length)).toBe(0)
    expect(await p.evaluate((h) => Boolean(document.elementFromPoint(150, h - 100)?.closest('.chat')), height)).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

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

test.skipIf(!behaviour)('as the app on a phone: the Workspace ends at the keyboard and its head stays in view, at each height, and so does the field he types in', async () => {
  const work = await f.demo.kimaki.threads.create({ name: 'A form to fill in' }), field = '<input style="display:block;height:40px;margin:16px">'
  const put = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/form`, {
    method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Form' },
    body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/kit/v3/kit.css"><script type="module" src="/kit/v3/kit.js"></script><body style="margin:0">${field.repeat(30)}`,
  })
  expect(put.status).toBe(200)
  const p = await app('phone')
  try {
    await f.go(p, `#/c/${work.id}?w=form`)
    const sheet = p.locator('.workspace-pop'), page = p.frameLocator('.wsp-frame'), high = await p.evaluate(() => innerHeight)
    const at = () => sheet.evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)] })
    await page.locator('input').first().waitFor()
    for (const size of ['peek', 'full']) {
      if (size === 'full') await sheet.getByRole('button', { name: 'Full screen' }).tap()
      await p.waitForTimeout(500)
      const rest = await at()
      // The last field that is wholly in view: the keyboard would lie over it.
      const frame = await p.locator('.wsp-frame').evaluate((el) => el.clientHeight), low = page.locator('input').nth(Math.floor((frame - 56) / 56))
      await low.tap(); await say(p, 336); await p.waitForTimeout(400)
      if (size === 'full') await still(p, 'workspace-full', 336)
      const [top, bottom] = await at() as [number, number]
      expect([size, bottom]).toEqual([size, high - 336])
      expect(top).toBeGreaterThanOrEqual(0)
      if (size === 'full') expect(top).toBe(rest[0])
      const seen = await low.boundingBox()
      expect(seen!.y).toBeGreaterThan(top + 40)
      expect(seen!.y + seen!.height).toBeLessThanOrEqual(high - 336 + 1)
      await low.evaluate((el: HTMLElement) => el.blur()); await say(p, 0)
      await expect.poll(at).toEqual(rest)
    }
    // He scrolls away from the field to read: no other size of the page takes him back to it, wider or shorter.
    await page.locator('input').first().focus()
    await p.waitForTimeout(300)
    await page.locator('body').evaluate(() => scrollTo(0, 700))
    await p.waitForTimeout(300)
    for (const size of [{ width: 430, height: 844 }, { width: 430, height: 780 }]) { await p.setViewportSize(size); await p.waitForTimeout(300); expect([size, await page.locator('body').evaluate(() => scrollY)]).toEqual([size, 700]) }
  } finally { await p.context().close() }
}, 60_000)

// Every sheet over the chat: a tall one went up by the whole keyboard, its head and the field he types in off the screen.
for (const [name, size, keyboard] of SIZES.slice(0, 1))
  test.skipIf(!behaviour)(`as the app on ${name}: a tall sheet keeps its head and its field in view over the keyboard, and has its height back after`, async () => {
    const work = await f.demo.kimaki.threads.create({ name: `Many files on ${name}` })
    for (let i = 0; i < 16; i++) await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/d${i}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': `Harbour file ${i}.md` }, body: `# File ${i}` })
    const p = await app(size)
    try {
      await f.go(p, `#/c/${work.id}?w=d1`)
      await p.locator('.wsp-title').tap()
      const sheet = p.locator('.sheet-layer.phone > .sheet', { has: p.locator('.search input') }), field = sheet.locator('.search input')
      await field.waitFor()
      await p.waitForTimeout(600)
      const at = async () => { const [s, q] = [(await sheet.boundingBox())!, (await field.boundingBox())!]; return { top: Math.round(s.y), foot: Math.round(s.y + s.height), field: Math.round(q.y) } }
      const rest = await at(), high = await p.evaluate(() => innerHeight)
      expect(rest.foot - rest.top, 'taller than the room over the keyboard').toBeGreaterThan(high - keyboard)
      await field.tap()
      // Where its head is in each frame: it goes one way, and never by more than the keyboard's own move does.
      const way = p.evaluate(() => new Promise<number[]>((done) => { const el = document.querySelector('.sheet-layer.phone > .sheet:has(.search input)')!, y: number[] = [], t0 = performance.now(); const look = () => { y.push(Math.round(el.getBoundingClientRect().top)); if (performance.now() - t0 < 700) requestAnimationFrame(look); else done(y) }; look() }))
      await say(p, keyboard)
      const tops = await way, up = await at()
      expect(up.top, 'its head in view').toBeGreaterThanOrEqual(0)
      expect(up.field, 'the field in view').toBeGreaterThan(up.top)
      expect(up.foot, 'its foot at the keyboard').toBe(high - keyboard)
      expect(Math.min(...tops), `its head on the way: ${tops.join(' ')}`).toBeGreaterThanOrEqual(up.top - 1)
      // Fewer rows: it is lower, and still ends at the keyboard.
      await field.fill('Harbour file 1.')
      await expect.poll(async () => (await at()).foot).toBe(high - keyboard)
      await field.fill('')
      await expect.poll(async () => (await at()).top).toBe(up.top)
      await say(p, 0)
      await expect.poll(at).toEqual(rest)
    } finally { await p.context().close() }
  }, 90_000)
