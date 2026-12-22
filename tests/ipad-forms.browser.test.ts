// An iPad presents every panel by one rule (Panels.tsx panelForm), as Discord's iPad app does there: a
// panel that is a whole page on it (the channel and thread page from the header's name, Search, Notifications:
// his report, 20 Dec, and Discord's iPad stills of 12 Dec) fills the window with its Back at the start of
// its head; else a popover hung from the button that opened it while that button is on the screen, else
// a form sheet, a card in the middle of the dimmed app. Neither draws an X on a touch screen (Xipz, 18 Dec):
// a tap outside, on the dim for a form sheet, puts it away and gives focus back to what opened it.
// Settings is the whole page with its ringed close and no "Esc" (a touch screen has no Esc key), the
// user's as a server's or channel's, as Discord's iPad app (Xipz, 19 Dec). Synthetic channels on a test
// hub; the iPad opened as the app on its side and upright, Discord Dark, both engines.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const shots = process.env['FORM_SHOTS']
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
const rowMenu = async (p: Page, name: string, item: string) => {
  const row = p.locator('.sidebar .channel', { hasText: name }).filter({ visible: true }).first()
  const at = (await row.boundingBox())!
  await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
  const pick = p.getByRole('menuitem', { name: item, exact: true }).filter({ visible: true }).first()
  // The sheet opens part way, as Discord's: what lies under the foot is drawn up first.
  await p.waitForTimeout(400)
  await pick.focus()
  await p.waitForTimeout(500)
  await pick.tap()
}
type Surface = { name: string; form: 'popover' | 'form' | 'page' | 'whole'; host: string; open: (p: Page) => Promise<void>; from?: string; at?: () => string }
const SURFACES: Surface[] = [
  { name: "a channel's page", form: 'whole', host: '.side-panel.channel-panel', from: '.chat-header .chat-title', open: p => tap(p, '.chat-header .chat-title') },
  { name: "a thread's page", form: 'whole', host: '.side-panel.channel-panel', from: '.chat-header .chat-title', at: () => f.demo.thread.id, open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Search', form: 'whole', host: '.side-panel.search-panel', from: '.chat-header [aria-label="Search messages"]', open: p => p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap() },
  { name: "Threads from a channel's menu", form: 'form', host: '.side-panel.threads-panel', open: p => rowMenu(p, 'kimaki', 'Threads') },
  { name: 'Notifications (the Inbox)', form: 'whole', host: '.side-panel.inbox-panel', from: '.user-panel > .inbox-button', open: p => tap(p, '.user-panel > .inbox-button') },
  { name: 'Agents', form: 'popover', host: '.side-panel.agents-panel', from: '.user-panel > .agents-button', open: p => tap(p, '.user-panel > .agents-button') },
  { name: 'Machines', form: 'popover', host: '.side-panel.machines-panel', from: '.user-panel > .machines-button', open: p => tap(p, '.user-panel > .machines-button') },
  { name: 'User Settings', form: 'page', host: '.settings-layer', open: async p => { await tap(p, '.user-panel-me'); await tap(p, '.self-sheet .profile-dock button') } },
  { name: 'Server Settings', form: 'page', host: '.settings-layer', open: async p => { await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap() } },
  { name: "a channel's settings", form: 'page', host: '.settings-layer', open: p => rowMenu(p, 'website', 'Edit Channel') },
]

// Where the panel is and what is around it.
const shape = (p: Page, host: string, from?: string) => p.evaluate(([host, from]) => {
  const el = [...document.querySelectorAll<HTMLElement>(host!)].find(e => e.getBoundingClientRect().width > 0)!
  const r = el.getBoundingClientRect()
  const button = from ? document.querySelector(from)!.getBoundingClientRect() : null
  // Dimmed: what lies at a corner of the window, outside the panel, is a shade.
  const corner = document.elementFromPoint(innerWidth - 4, innerHeight - 4)!
  const shade = corner.closest('.panel-shield, .settings-scrim')
  const dim = shade ? getComputedStyle(shade).backgroundColor : ''
  const x = [...el.querySelectorAll<HTMLElement>('.sheet-dismiss[data-mode=modal]')].filter(b => b.getBoundingClientRect().width > 0)
  return {
    centred: Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1 && Math.abs(r.top + r.height / 2 - innerHeight / 2) <= 1,
    whole: Math.round(r.width) >= innerWidth - 1 && Math.round(r.height) >= innerHeight - 1,
    dimmed: Boolean(dim) && dim !== 'rgba(0, 0, 0, 0)' && dim !== 'transparent',
    hung: button ? r.bottom <= button.top + 1 && r.left <= button.left && r.right >= button.right : null,
    x: x.length,
    ring: [...el.querySelectorAll<HTMLElement>('.settings-close')].filter(b => b.getBoundingClientRect().width > 0).length,
    back: [...el.querySelectorAll<HTMLElement>(':scope > .panel-head > .panel-back')].filter(b => b.getBoundingClientRect().width > 0).length,
    esc: /\bEsc\b/.test(el.innerText),
    // The chat behind a form sheet keeps the window's width: nothing beside it squeezes it.
    chat: Math.round([...document.querySelectorAll<HTMLElement>('.chat')].find(c => c.getBoundingClientRect().width > 0)?.getBoundingClientRect().width ?? 0),
  }
}, [host, from] as const)

const TITLES = { form: 'a form sheet in the middle of the dimmed app, with no X', popover: 'a popover hung from its button, with no X', page: 'the whole page, with the ringed close and no Esc', whole: 'the whole window, with its Back and no X' }
const IPADS = [{ side: 'on its side', width: 1376, height: 1032 }, { side: 'upright', width: 1032, height: 1376 }, { side: 'on its side, 11 inch', width: 1194, height: 834 }, { side: 'upright, 11 inch', width: 834, height: 1194 }]
for (const ipad of IPADS) for (const s of SURFACES) test.skipIf(!ready)(`an iPad ${ipad.side}: ${s.name} is ${TITLES[s.form]}`, async () => {
  const p = await f.page({ width: ipad.width, height: ipad.height }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${s.at?.() ?? f.demo.website.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    await s.open(p)
    await p.locator(s.host).filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(700)
    if (shots) {
      fs.mkdirSync(shots, { recursive: true })
      await p.screenshot({ path: `${shots}/${engine}-${ipad.width}-${s.name.replace(/\W+/g, '-').toLowerCase()}.png` })
    }
    const got = await shape(p, s.host, s.from)
    console.log('measure', engine, s.name, JSON.stringify(got))
    if (s.form === 'form') {
      expect(got).toMatchObject({ centred: true, whole: false, dimmed: true, x: 0 })
      // Over the chat, not beside it: the chat keeps its room (upright, Search left it 60px).
      expect(got.chat).toBeGreaterThan(ipad.width / 2)
    }
    // A popover: on its button, nothing dimmed.
    else if (s.form === 'popover') expect(got).toMatchObject({ centred: false, whole: false, dimmed: false, hung: true, x: 0 })
    else if (s.form === 'whole') {
      expect(got).toMatchObject({ whole: true, dimmed: false, x: 0, back: 1 })
      // Its Back puts it away and gives focus back to what opened it.
      await p.locator(s.host).filter({ visible: true }).first().locator(':scope > .panel-head > .panel-back').tap()
      await expect.poll(() => p.locator(s.host).filter({ visible: true }).count()).toBe(0)
      expect(await p.evaluate((from) => document.activeElement === [...document.querySelectorAll(from)].find(e => e.getBoundingClientRect().width > 0), s.from!)).toBe(true)
    }
    else expect(got).toMatchObject({ whole: true, ring: 1, esc: false })
    if (s.form === 'form' || s.form === 'popover') {
      // A tap outside it, at the window's corner, puts it away.
      await p.touchscreen.tap(ipad.width - 8, 120)
      await p.locator(s.host).filter({ visible: true }).first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      await expect.poll(() => p.locator(s.host).filter({ visible: true }).count()).toBe(0)
      // Focus goes back to the button that opened it.
      if (s.from) expect(await p.evaluate((from) => document.activeElement === document.querySelector(from), s.from)).toBe(true)
    }
  } finally { await p.context().close() }
}, 60_000)

// What the whole page opens is a whole page too (Xipz, 20 Dec: "the menus inside there, for example,
// settings etc. These are all full screen views"): its Search, its bell's Notification Settings and its
// More. Each goes back to the page by its Back, and Back (the browser's, a swipe) closes the innermost first, then
// the page (layers.ts). A jump to a message from the page's Search closes both, so the message shows.
const inner = (p: Page, name: string) => p.locator('.channel-panel').filter({ visible: true }).first().getByRole('button', { name, exact: true }).filter({ visible: true }).first().tap()
const visible = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).count()
const box = (p: Page, sel: string) => p.evaluate((sel) => {
  const el = [...document.querySelectorAll<HTMLElement>(sel)].find(e => e.getBoundingClientRect().width > 0)
  const r = el?.getBoundingClientRect()
  return r ? { whole: Math.round(r.width) >= innerWidth - 1 && Math.round(r.height) >= innerHeight - 1 - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--window-top')) || 0) } : null
}, sel)
for (const ipad of [IPADS[1]!, IPADS[2]!]) {
  const open = async (chat = f.demo.website.id) => {
    const p = await f.page({ width: ipad.width, height: ipad.height }, { theme: 'dark' }, { touch: true, ios: true })
    await f.go(p, `#/c/${chat}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    await tap(p, '.chat-header .chat-title')
    await p.locator('.channel-panel.whole-page').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(500)
    return p
  }
  test.skipIf(!ready)(`an iPad ${ipad.side}: the page's Search is a whole page, and its Back is to the page`, async () => {
    const p = await open()
    try {
      await inner(p, 'Search')
      await p.locator('.search-panel.whole-page').filter({ visible: true }).first().waitFor()
      expect(await box(p, '.search-panel')).toEqual({ whole: true })
      await p.locator('.search-panel').filter({ visible: true }).first().locator(':scope > .panel-head > .panel-back').tap()
      await expect.poll(() => visible(p, '.search-panel')).toBe(0)
      expect(await visible(p, '.channel-panel.whole-page')).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
  test.skipIf(!ready)(`an iPad ${ipad.side}: Back closes the page's Search, then the page`, async () => {
    const p = await open()
    try {
      await inner(p, 'Search')
      // Pressed while Search is still opening: its entry waits, and Back still takes Search alone.
      await p.goBack()
      await expect.poll(() => visible(p, '.search-panel')).toBe(0)
      expect(await visible(p, '.channel-panel.whole-page')).toBe(1)
      await p.goBack()
      await expect.poll(() => visible(p, '.channel-panel')).toBe(0)
      await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.website.id}`)
    } finally { await p.context().close() }
  }, 60_000)
  test.skipIf(!ready)(`an iPad ${ipad.side}: the page's bell opens Notification Settings as a whole page with its Back`, async () => {
    const p = await open()
    try {
      await inner(p, 'Notifications')
      const sheet = p.locator('.sheet-layer.whole-page .sheet').filter({ visible: true }).first()
      await sheet.waitFor()
      expect(await box(p, '.sheet-layer.whole-page .sheet')).toEqual({ whole: true })
      await sheet.locator('.sheet-head > .panel-back').tap()
      await expect.poll(() => visible(p, '.sheet-layer')).toBe(0)
      expect(await visible(p, '.channel-panel.whole-page')).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
  // More closed the page and dropped a narrow menu under the chat's title, far from the button pressed.
  test.skipIf(!ready)(`an iPad ${ipad.side}: the page's More is a whole page, without what the page shows, and so is a menu it opens`, async () => {
    for (const [chat, threads] of [[f.demo.website.id, 0], [f.demo.thread.id, 1]] as const) {
      const p = await open(chat)
      try {
        const sheet = p.locator('.sheet-layer.whole-page .sheet').filter({ visible: true }).first()
        const row = (name: string) => sheet.getByRole('menuitem', { name })
        await inner(p, 'More options')
        await sheet.waitFor()
        expect(await box(p, '.sheet-layer.whole-page .sheet')).toEqual({ whole: true })
        // The page's own tabs and buttons are not said again. A thread's page has no Threads, so there it is a row.
        expect(await row('Copy Link').count()).toBe(1)
        for (const name of ['Notifications', 'Pinned messages', 'Members', 'Search']) expect(await sheet.getByRole('menuitem', { name, exact: true }).count(), name).toBe(0)
        expect(await sheet.getByRole('menuitem', { name: 'Threads', exact: true }).count()).toBe(threads)
        if (threads) {
          await row('Mute Thread').tap()
          await row('For 15 minutes').waitFor()
          expect(await box(p, '.sheet-layer.whole-page .sheet')).toEqual({ whole: true })
        }
        await sheet.locator('.sheet-head > .panel-back').tap()
        await expect.poll(() => visible(p, '.sheet-layer')).toBe(0)
        expect(await visible(p, '.channel-panel.whole-page')).toBe(1)
        // A row about the chat itself leaves the page, so what it does is seen.
        await inner(p, 'More options')
        await row('Select messages').tap()
        await p.locator('.selection-dock').filter({ visible: true }).first().waitFor()
        await expect.poll(() => visible(p, '.channel-panel')).toBe(0)
      } finally { await p.context().close() }
    }
  }, 90_000)
  test.skipIf(!ready)(`an iPad ${ipad.side}: a jump to a message from the page's Search closes Search and the page`, async () => {
    const p = await open()
    try {
      await inner(p, 'Search')
      const field = p.locator('.search-panel input').filter({ visible: true }).first()
      await field.fill('deploy')
      await field.press('Enter')
      await p.locator('.search-panel button.result').filter({ visible: true }).first().tap()
      await expect.poll(() => visible(p, '.side-panel')).toBe(0)
      await expect.poll(() => visible(p, '.app > .chat .message.highlight')).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
}

// His own profile, from the user bar: Discord's iPad app shows it as a form card (its stills of 12 Dec):
// 936pt wide in the middle (48pt either side where that is narrower), 32pt from the top and the foot,
// over the dimmed app; it holds the phone's own profile, Settings at its foot. A tap outside puts it away.
for (const ipad of IPADS) test.skipIf(!ready)(`an iPad ${ipad.side}: his own profile is Discord's form card`, async () => {
  const p = await f.page({ width: ipad.width, height: ipad.height }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await tap(p, '.user-panel-me')
    const card = p.locator('.sheet-layer.form-card .sheet.self-sheet')
    await card.waitFor()
    await p.waitForTimeout(500)
    const got = await card.evaluate((el) => {
      const r = el.getBoundingClientRect(), layer = el.closest('.sheet-layer')!
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), bottom: Math.round(innerHeight - r.bottom), dim: getComputedStyle(layer, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)', grab: el.querySelectorAll('.grab').length }
    })
    const width = Math.min(936, ipad.width - 96)
    expect(got).toEqual({ left: (ipad.width - width) / 2, top: 32, width, bottom: 32, dim: true, grab: 0 })
    expect(await card.locator('.profile-dock button').filter({ visible: true }).count()).toBe(1)
    await p.touchscreen.tap(8, ipad.height / 2)
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
