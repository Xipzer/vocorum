// The channel list on a phone, against Discord's iPhone app (item 65; captured on a
// 440pt phone, sizes in the parity ledger's size-phone-discord.md):
// - the You bar has Discord's form: a card tucked inside the screen (24pt each side, 56pt tall,
//   16pt corners), his 60pt picture on its left end standing 2pt over it, his name with a chevron
//   and a line under it. The bar carries Agents, Machines, Inbox, Scheduled and Services;
// - the head of the list is the server's name in 20pt semibold with a chevron that leads on, and one
//   row under it from 16pt in to 16pt in: Search, then two 32pt squares 12pt apart (Invite, as
//   Discord's, and our thread filter);
// - a category has no "+" and no picture before its name on a phone and an iPad; Create Channel
//   is in its own menu. A computer keeps the "+";
// - the NEW pill is a small pill inside the list, clear of the You bar, floating over the rows with
//   nothing behind it (items 104 and 106).
// FOLD_SHOTS takes the list in both themes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
// The hub machine's services, stood in for: four healthy and one failed.
const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), UnitFileState: 'enabled', ...extra })
beforeAll(async () => {
  if (!ready) return
  const state = path.join(fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? os.tmpdir(), 'phone-list-')), 'systemctl.json')
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(state, JSON.stringify({ units: [unit('web-api.service'), unit('price-feed.service'), unit('indexer.service'), unit('notifier.service'), unit('backfill.service', { ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', MainPID: 0 })] }))
  f = await startFold()
  // The hub reads its services on its own clock: read them now, so the first window opened finds them.
  await f.hub.sessions.services.poll()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const PHONE = { width: 440, height: 956 }
const box = (p: Page, selector: string) => p.locator(selector).locator('visible=true').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) } })
const style = (p: Page, selector: string, ...props: string[]) => p.locator(selector).locator('visible=true').first().evaluate((el, names) => names.map((n) => getComputedStyle(el).getPropertyValue(n)), props)

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }
// A touch hold is a CDP touch, which only Chromium has: a WebKit run reports these as skipped.
const heldInBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour || engine !== 'chromium')(`${title} (as ${mode})`, () => body(app, mode), timeout) }
const hold = async (p: Page, x: number, y: number) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await p.waitForTimeout(700)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function list(app: AppMode = {}, theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(PHONE, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ...app })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar.open .user-panel').waitFor()
  // Service health is ready once Machines has its label: every measure of the bar waits for it.
  await p.locator('.user-panel > .machines-button[aria-label*=failed]').waitFor()
  await p.waitForTimeout(500)
  return p
}

const barButtons = ['agents', 'machines', 'inbox']
const marksOf = (p: Page) => p.locator('.user-panel > .icon-button:visible').evaluateAll((all, kinds) => all.map(b => {
  const r = b.getBoundingClientRect(), g = b.querySelector('svg')!.getBoundingClientRect(), past = -parseFloat(getComputedStyle(b, '::before').top)
  return { kind: kinds.find(kind => b.classList.contains(`${kind}-button`)), says: b.getAttribute('aria-label'), w: Math.round(r.width + 2 * past), h: Math.round(r.height + 2 * past), glyph: Math.round(g.width), right: Math.round(r.right + past), top: Math.round(r.top - past), bottom: Math.round(r.bottom + past) }
}), barButtons)

inBoth('the You bar: a card tucked inside the screen, his picture on its end, his name and this device, three global controls', async (app) => {
  const p = await list(app)
  const bar = await box(p, '.user-panel')
  expect([bar.left, PHONE.width - bar.right, bar.height]).toEqual([24, 24, 56])
  expect(await style(p, '.user-panel', 'border-top-right-radius', 'border-bottom-right-radius')).toEqual(['16px', '16px'])
  // His picture: 60pt, its left edge the card's, 2pt over the card above and below.
  const face = await box(p, '.user-panel .avatar')
  expect([face.width, face.height, face.left - bar.left, bar.top - face.top, face.bottom - bar.bottom]).toEqual([60, 60, 0, 2, 2])
  // His status dot: 14pt in a 3pt ring, its centre on the picture's edge at the lower right.
  const dot = await box(p, '.user-panel .system-light > i')
  expect([dot.width, dot.height]).toEqual([14, 14])
  const from = Math.hypot(dot.left + 7 - (face.left + 30), dot.top + 7 - (face.top + 30))
  expect(Math.abs(from - 30)).toBeLessThanOrEqual(1.5)
  // His name 12pt after the picture, in 16pt semibold, with a chevron; under it this device's name, in 12pt.
  const name = await box(p, '.user-panel-line')
  expect(name.left - face.right).toBe(12)
  expect(await style(p, '.user-panel-name', 'font-size', 'font-weight')).toEqual(['16px', '600'])
  expect(await p.locator('.user-panel-line svg').count()).toBe(1)
  expect(await p.locator('.user-panel-name small').innerText()).toBe('desktop')
  expect(await style(p, '.user-panel-name small', 'font-size')).toEqual(['12px'])
  // Each has a 44pt touch around a solid 18pt mark, inside the card.
  const marks = await marksOf(p)
  expect(marks.map(m => m.kind)).toEqual(barButtons)
  for (const m of marks) expect([m.w, m.h, m.glyph]).toEqual([44, 44, 18])
  expect(marks.every((m) => m.right <= bar.right && m.top >= bar.top && m.bottom <= bar.bottom)).toBe(true)
  expect(await p.locator('.machines-button .count-badge').innerText()).toBe('1')
  // What a count counts is said with its unit (a hold says it: the case below).
  expect(marks.find(m => m.kind === 'machines')?.says).toBe('Machines: 1 failed, 4 healthy')
  // The name is never pushed out by them.
  expect(name.right).toBeLessThanOrEqual(marks[0]!.right - 44)
  // The bar is still his: a tap opens his profile.
  await p.locator('.user-panel-me').tap()
  await p.locator('.self-sheet').waitFor()
  await p.context().close()
}, 90_000)

heldInBoth('the You bar: a hold on a count says it, as a hover does on a computer, and opens no drawer', async (app) => {
  const p = await list(app)
  const mark = (await p.locator('.user-panel > .machines-button').boundingBox())!
  await hold(p, mark.x + mark.width / 2, mark.y + mark.height / 2)
  expect(await p.locator('.tip').innerText()).toBe('Machines: 1 failed, 4 healthy')
  await p.waitForTimeout(300)
  expect(await p.locator('.side-panel').count()).toBe(0)
  await p.context().close()
}, 90_000)

inBoth("the list's panel is one card beside the rail: one edge, a 24pt corner under the status bar, no rule on the rail", async (app) => {
  const p = await list(app)
  // The rail has no rule of its own; the panel's hairline at its top and left is the one edge between them (item 70).
  expect(await style(p, '.sidebar .rail', 'border-right-width', 'border-left-width')).toEqual(['0px', '0px'])
  expect(await style(p, '.sidebar .side-main', 'border-left-width', 'border-top-width', 'border-right-width', 'border-top-left-radius')).toEqual(['1px', '1px', '0px', '24px'])
  const rail = await box(p, '.sidebar .rail'), main = await box(p, '.side-main')
  // The card starts where the rail ends, with no gap, and runs to the screen's right edge with no edge there.
  expect([rail.left, rail.width, main.left, PHONE.width - main.right]).toEqual([0, 72, 72, 0])
  await p.context().close()
}, 90_000)

inBoth("the list's head: the name with a chevron that leads on; Search, Invite and the filter in one row", async (app) => {
  const p = await list(app)
  const main = await box(p, '.side-main')
  expect(await style(p, '.side-title', 'font-size', 'font-weight')).toEqual(['20px', '600'])
  const title = await box(p, '.side-title-pill > span')
  expect(title.left - main.left).toBe(17)
  // The chevron points on (a right chevron's path), not down.
  expect(await p.locator('.side-title-pill > svg path').getAttribute('d')).toBe('m9 6 6 6-6 6')
  // One row: the field, then two 32pt squares 12pt apart, ending 16pt from the screen's edge.
  const field = await box(p, '.thread-search-tools > .search')
  const tools = await p.locator('.thread-search-tools .side-tool').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(), s = getComputedStyle(b); return { title: (b.matches('button') ? b : b.querySelector('button'))!.getAttribute('title'), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), radius: s.borderTopLeftRadius, fill: s.backgroundColor, rule: s.borderTopColor } }))
  expect(tools.map((t) => t.title)).toEqual(['Invite people', 'Filter threads by status'])
  expect(tools.map((t) => [t.width, t.height, t.radius])).toEqual([[32, 32, '8px'], [32, 32, '8px']])
  // They are drawn as the field is: its fill and its rule.
  const drawn = await style(p, '.thread-search-tools > .search', 'background-color', 'border-top-color')
  expect(tools.map((t) => [t.fill, t.rule])).toEqual([drawn, drawn])
  expect([field.height, field.left - main.left, tools[0]!.left - field.right, tools[1]!.left - tools[0]!.right, PHONE.width - tools[1]!.right]).toEqual([32, 17, 12, 12, 16])
  expect(tools.every((t) => t.top === field.top)).toBe(true)
  // The filter opens from its square, and Invite opens the form that invites, over the server's members.
  await p.getByRole('button', { name: 'Filter threads by status' }).tap()
  await p.getByRole('menu').waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: 'Invite people' }).tap()
  const form = p.getByRole('form', { name: 'Invite a person' })
  await form.waitFor()
  // The keyboard waits for his tap, and Back takes the form away before the page.
  expect(await p.evaluate(() => document.activeElement?.matches('input'))).toBe(false)
  await p.goBack()
  await form.waitFor({ state: 'detached' })
  await p.locator('.settings-member').first().waitFor()
  await p.context().close()
}, 90_000)

const categories = async (size: { width: number; height: number }, app: AppMode) => {
  const p = await f.page(size, {}, { touch: true, ...app })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === PHONE) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.channel-list .category-head .category-name').first().waitFor()
  await p.waitForTimeout(400)
  return p
}
for (const [name, size] of [['a phone', PHONE], ['an iPad', { width: 1376, height: 1032 }]] as const) {
  inBoth(`${name}: the server head, search tools and category controls`, async (app) => {
    const p = await categories(size, app)
    expect(await p.locator('.category-add').count()).toBe(0)
    expect(await p.locator('.category-icon').count()).toBe(0)
    expect(await p.locator('.side-title-pill > svg path').getAttribute('d')).toBe('m9 6 6 6-6 6')
    const head = await box(p, '.side-head')
    const field = await box(p, '.thread-search-tools > .search')
    const filter = await box(p, '.thread-search-tools .side-filter')
    expect([field.left - head.left, field.top - head.top, head.right - filter.right]).toEqual([16, 49, 16])
    expect(await style(p, '.side-title', 'font-size', 'line-height', 'border-bottom-width')).toEqual(['20px', '24px', '0px'])
    await p.context().close()
  }, 90_000)
  heldInBoth(`${name}: Create Channel is in a category's own menu, which a hold opens`, async (app) => {
    const p = await categories(size, app)
    const head = (await p.locator('.channel-list .category-head .category-name').first().boundingBox())!
    await hold(p, head.x + 40, head.y + head.height / 2)
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    await sheet.getByRole('menuitem', { name: 'Create Channel' }).tap()
    await p.getByRole('dialog', { name: /Create/ }).waitFor()
    await p.context().close()
  }, 90_000)
}

test.skipIf(!behaviour)('Dark keeps the phone list and its tools when the chat fits beside it on iPad', async () => {
  const palette = async (size: { width: number; height: number }) => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === PHONE) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const list = await style(p, '.side-main', 'background-color')
      const tools = () => p.locator('.side-head .search, .side-head .field-box').evaluateAll(els => els.map(el => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.borderTopColor]
      }))
      const server = await tools()
      await p.getByRole('button', { name: 'Direct messages', exact: true }).first().tap()
      await p.getByRole('button', { name: 'Add Friends' }).waitFor()
      const messages = await tools()
      await p.getByRole('button', { name: 'Find a conversation' }).tap()
      const search = await style(p, '.dm-search-row .search', 'background-color')
      return { list, server, messages, search }
    } finally { await p.context().close() }
  }
  const phone = await palette(PHONE)
  expect(phone.server).toHaveLength(3)
  expect(phone.messages).toHaveLength(2)
  expect(await palette({ width: 1032, height: 1376 })).toEqual(phone)
})

test.skipIf(!behaviour)('at the minimum iPad column width Search and Add Friends still fit', async () => {
  const p = await f.page({ width: 1032, height: 1376 }, { 'column:side': JSON.stringify({ width: 200, collapsed: false }) }, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const field = p.getByRole('textbox', { name: 'Search sessions' })
    await field.waitFor()
    await p.evaluate(() => document.fonts.ready)
    expect.soft(await field.evaluate(el => {
      const ctx = document.createElement('canvas').getContext('2d')!
      const s = getComputedStyle(el)
      ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      return ctx.measureText((el as HTMLInputElement).placeholder).width <= el.clientWidth + 1
    })).toBe(true)
    await p.getByRole('button', { name: 'Direct messages', exact: true }).first().tap()
    const add = p.getByRole('button', { name: 'Add Friends' })
    await add.waitFor()
    expect(await add.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el.lastChild!)
      const label = range.getBoundingClientRect(), box = el.getBoundingClientRect()
      return label.height <= box.height && label.left >= box.left && label.right <= box.right
    })).toBe(true)
  } finally { await p.context().close() }
})

// Enough channels that the last ones lie below the fold (made once). Each mode has one of its own: the pill is for a row
// that turns unread, not for one he has been told of.
const below: string[] = []
inBoth('the NEW pill: a small pill in the middle of the list, clear of the You bar, floating over the rows', async (app) => {
  // Something unread in the last channel.
  const guildId = f.hub.options.config.guildId
  if (!below.length) for (let i = 0; i < 30; i++) below.push((await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `room-${String(i).padStart(2, '0')}` })).id)
  const p = await list(app)
  await p.locator('.channel-list .channel', { hasText: 'room-00' }).waitFor()
  await p.locator('.channel-list').evaluate((el) => { el.scrollTop = 0 })
  await f.hub.twin.simulateUserMessage({ channelId: below.pop()!, userId: f.hub.options.config.botUserId, content: 'a note below the fold' })
  await p.locator('.list-pill').waitFor()
  await p.waitForTimeout(400)
  const pill = await box(p, '.list-pill'), bar = await box(p, '.user-panel'), main = await box(p, '.side-main'), face = await box(p, '.user-panel .avatar')
  const short = p.locator('.list-pill .pill-short')
  expect(await short.innerText()).toBe('NEW')
  expect(await short.evaluate(el => {
    const word = document.createRange()
    word.selectNodeContents(el.lastChild!)
    return el.querySelector('svg')!.getBoundingClientRect().right < word.getBoundingClientRect().left
  })).toBe(true)
  // Clear of the bar by the gap between two controls, and of his picture, which stands over the bar.
  expect(bar.top - pill.bottom).toBe(12)
  expect(pill.bottom).toBeLessThan(face.top)
  // It floats over the rows with nothing behind it (items 104 and 106): no backdrop on its dock, and
  // the rows under it are drawn there, across the list.
  const back = await p.locator('.list-pill-dock.bottom').evaluate((dock) => [getComputedStyle(dock, '::before').content, getComputedStyle(dock, '::after').content, getComputedStyle(dock).backgroundColor])
  expect(back).toEqual(['none', 'none', 'rgba(0, 0, 0, 0)'])
  // The row can be read up to the card, but never through the NEW button.
  const edge = await box(p, '.channel-list')
  expect(edge.bottom).toBe(bar.top)
  expect((await style(p, '.list-pill', 'background-color'))[0]).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
  const under = await p.locator('.channel-list .channel').evaluateAll((rows, at) => rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top < at.bottom && b.bottom > at.top }).length, pill)
  expect(under).toBeGreaterThan(0)
  // Inside the list's panel.
  expect(pill.left).toBeGreaterThanOrEqual(main.left)
  expect(pill.right).toBeLessThanOrEqual(main.right)
  expect(pill.bottom).toBeLessThanOrEqual(bar.top)
  // Small, and in the middle of the list, well inside it.
  expect(pill.width).toBeLessThan(120)
  expect(Math.abs(pill.left + pill.width / 2 - (main.left + main.width / 2))).toBeLessThanOrEqual(1)
  expect(pill.left - main.left).toBeGreaterThanOrEqual(16)
  await p.context().close()
}, 90_000)

inBoth('tapping outside Machines or Agents dismisses only the drawer, even above a live control', async (app) => {
  for (const tablet of [false, true]) {
    const p = tablet ? await f.page({ width: 1376, height: 1032 }, {}, { touch: true, ...app }) : await list(app)
    try {
      if (tablet) await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const hash = new URL(p.url()).hash
      const target = await box(p, '.sidebar .side-title-pill')
      const taps = () => p.evaluate(() => document.querySelector('.sidebar')?.getAttribute('data-hit'))
      await p.locator('.sidebar').first().evaluate(el => {
        for (const type of ['pointerdown', 'touchstart', 'click']) el.addEventListener(type, () => el.setAttribute('data-hit', type), true)
      })
      for (const kind of ['machines', 'agents']) {
        await p.locator(`.user-panel > .${kind}-button`).tap()
        const panel = p.locator(`.${kind}-panel`)
        await panel.locator('.panel-title').tap()
        await p.locator('.sidebar').first().evaluate(el => el.removeAttribute('data-hit'))
        const x = target.left + target.width / 2, y = target.top + target.height / 2
        const rect = await box(p, `.${kind}-panel`)
        expect(x < rect.left || y < rect.top).toBe(true)
        await p.touchscreen.tap(x, y)
        expect(await taps()).toBeNull()
        await panel.waitFor({ state: 'detached', timeout: 2000 })
        expect(await taps()).toBeNull()
        expect(new URL(p.url()).hash).toBe(hash)
        expect(await p.locator('.sheet-layer').count()).toBe(0)
        if (!tablet) expect(await p.locator('.sidebar.open').count()).toBe(1)
      }
    } finally { await p.context().close() }
  }
})

inBoth('an iPad opens Agents and Machines from the bottom bar as popovers hung from their buttons', async (app) => {
  const size = { width: 1376, height: 1032 }
  const p = await f.page(size, {}, { touch: true, ...app })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel > .machines-button[aria-label*=failed]').waitFor()
    expect((await marksOf(p)).map(m => m.kind)).toEqual(barButtons)
    for (const kind of ['agents', 'machines']) {
      await p.locator(`.user-panel > .${kind}-button`).tap()
      // A popover (Panels.tsx panelForm): over its button, which it does not cover.
      const sheet = await box(p, `.${kind}-panel`)
      const button = await box(p, `.user-panel > .${kind}-button`)
      expect(sheet.bottom).toBeLessThanOrEqual(button.top)
      expect(sheet.left).toBeLessThanOrEqual(button.left)
      // No X on a touch screen: a tap outside it puts it away.
      await p.touchscreen.tap(size.width - 8, 120)
      await p.locator(`.${kind}-panel`).waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a desktop browser keeps the "+" on a category and a menu under the name; the user panel holds the global buttons without a title bar', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.user-panel').waitFor()
  await p.locator('.user-panel > .machines-button[aria-label*=failed]').waitFor()
  expect((await marksOf(p)).map(m => m.kind)).toEqual(barButtons)
  expect(await p.locator('.user-panel-line').evaluate(el => el.clientWidth)).toBeGreaterThan(40)
  // A hover says what the counts count, with their units.
  await p.locator('.user-panel > .machines-button').hover()
  await expect.poll(() => p.locator('.tip').innerText()).toBe('Machines: 1 failed, 4 healthy')
  expect(await p.locator('.side-tool').count()).toBe(0)
  expect(await p.locator('.category-add').count()).toBeGreaterThan(0)
  expect(await p.locator('.side-title-pill > svg path').getAttribute('d')).toBe('m6 9 6 6 6-6')
  expect(await p.locator('.user-panel-line svg').count()).toBe(0)
  expect(await p.locator('.user-panel-name small').innerText()).toBe('desktop')
  // Where the panel stands is as it was: 8 from the sides and the foot, 8pt corners.
  const bar = await box(p, '.user-panel'), side = await box(p, '.sidebar')
  expect([bar.left - side.left, side.right - bar.right, side.bottom - bar.bottom, bar.height]).toEqual([8, 8, 8, 58])
  expect(await style(p, '.user-panel', 'border-top-left-radius')).toEqual(['8px'])
  // While the page records how he uses the app (its root says so), a dot by his name says so; not otherwise.
  // Recording is on by default for him (src/telemetry.ts), so the dot is there; his switch turned off, it goes.
  await expect.poll(() => p.locator('.recording-mark').isVisible()).toBe(true)
  await f.hub.telemetry.set(false)
  await expect.poll(() => p.locator('.recording-mark').isVisible()).toBe(false)
  await p.evaluate(() => { document.documentElement.dataset['recording'] = 'on' })
  expect(await p.locator('.recording-mark').isVisible()).toBe(true)
  expect(await p.getByRole('img', { name: 'Recording how you use the app' }).count()).toBe(1)
  // Quiet, and not a status: a small hollow ring in the muted text colour, never the danger red, and
  // unlike the status dot (filled) on his picture.
  const look = await p.locator('.recording-mark').evaluate((el) => {
    const c = getComputedStyle(el), probe = document.createElement('i')
    probe.style.color = 'var(--text-muted)'; document.body.append(probe)
    const muted = getComputedStyle(probe).color; probe.remove()
    const r = el.getBoundingClientRect()
    return { size: [r.width, r.height], ring: c.borderTopColor === muted, hollow: c.backgroundColor === 'rgba(0, 0, 0, 0)' }
  })
  expect(look).toEqual({ size: [6, 6], ring: true, hollow: true })
  // Red only when recording has failed.
  await p.evaluate(() => { document.documentElement.dataset['recording'] = 'failed' })
  expect(await p.locator('.recording-mark').evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')).toBe(true)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the channel list on a phone, ${theme} theme`, async () => {
    const p = await list({}, theme)
    await still(p, `phone-list-${theme}`)
    await p.context().close()
  }, 90_000)
