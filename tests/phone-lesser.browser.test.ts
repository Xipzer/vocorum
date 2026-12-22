// Astra's phone audit (18 Dec), its lesser points. 1, a finger's 44pt: a channel page tab
// drawn round a short word (Pins, 26 wide), the Inbox tabs (30 tall) and the + of Direct messages
// (24) answered only where they were drawn. Each now answers 44 each way round its middle.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// How far a tap still lands on each control, across and down through its middle, counted to 22
// each way from its middle.
const reach = (p: Page, sel: string) => p.evaluate((sel) => [...document.querySelectorAll<HTMLElement>(sel)]
  .filter((el) => el.getClientRects().length && !el.closest('[inert], [aria-hidden="true"]'))
  .map((el) => {
    const r = el.getBoundingClientRect()
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2
    const hit = (x: number, y: number) => { const t = document.elementFromPoint(x, y); return !!t && el.contains(t) }
    // Where another surface lies over the reach (the list's sticky head), the reach is that far.
    const out = (dx: number, dy: number) => {
      let d = 0
      while (d < 30 && hit(cx + dx * (d + 1), cy + dy * (d + 1))) d++
      const over = document.elementFromPoint(cx + dx * (d + 1), cy + dy * (d + 1))
      return over && !over.contains(el) && d < 22 ? 22 : d
    }
    const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()
    return { name, across: out(-1, 0) + out(1, 0) + 1, down: out(0, -1) + out(0, 1) + 1 }
  }), sel)

const every44 = (all: { name: string; across: number; down: number }[]) => {
  expect(all.length).toBeGreaterThan(0)
  for (const c of all) expect({ ...c, across: Math.min(c.across, 44), down: Math.min(c.down, 44) }, c.name).toEqual({ name: c.name, across: 44, down: 44 })
}

// A phone's Inbox has no tabs now (Discord Notifications, 19 Dec): its head's buttons are what a finger meets there.
test.skipIf(!ready)('phone: the channel page tabs, the Inbox head and the + of Direct messages answer 44pt', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.sheet-layer.phone .sheet.panel-sheet')
    await page.getByRole('tab', { name: 'Pins' }).waitFor()
    await page.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)))
    every44(await reach(p, '.channel-page-tabs .tab'))
    await p.keyboard.press('Escape')
    await page.waitFor({ state: 'detached' })

    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.inbox-button').first().tap()
    const inbox = p.locator('.inbox-panel')
    await inbox.locator('.panel-head').getByRole('button', { name: 'More' }).waitFor()
    await p.waitForTimeout(400)
    every44(await reach(p, '.inbox-panel .panel-head button'))
    await p.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })

    await p.getByRole('button', { name: 'Direct messages' }).first().tap()
    // New message is now in Discord's Messages head, beside Search and Add Friends (dm-list-rows): all three answer 44pt.
    await p.locator('.dm-actions .dm-start').waitFor()
    every44(await reach(p, '.dm-actions button'))
  } finally { await p.context().close() }
}, 60_000)

// Lesser point 3: on a phone the Workspace's dot sat after the title with nothing to say what it was;
// the title opens the channel's page, where nothing carried it on. Now the title says it, and the page's
// More carries the dot on to the options, where the Workspace is listed as needing him.
test.skipIf(!ready)('phone: the Workspace dot after the title leads through the page\'s More to the Workspace', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    // The demo's session thread has a choice open, waiting on him.
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const title = p.locator('.chat-header .chat-title.folded-dot')
    await title.waitFor()
    expect(await title.getAttribute('aria-description')).toBe('Workspace needs you')
    await title.tap()
    const more = p.locator('.sheet-layer.phone .channel-page-acts').getByRole('button', { name: 'More options' })
    await more.waitFor()
    expect(await more.getAttribute('aria-description')).toBe('Workspace needs you')
    expect(await more.evaluate((el) => getComputedStyle(el, '::after').backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(el, '::after').content !== 'none')).toBe(true)
    await more.tap()
    await p.getByRole('menuitem', { name: /^Workspace · needs you/ }).or(p.getByRole('button', { name: /^Workspace · needs you/ })).first().waitFor({ timeout: 5000 })
  } finally { await p.context().close() }
}, 60_000)

// Lesser point 5: a long thread name in the message box was cut by the field's edge mid-letter, its
// ellipsis past the edge. The placeholder now ends inside the field, at a word, in an ellipsis.
for (const width of [390, 320]) {
  test.skipIf(!ready)(`phone ${width}: a long thread name in the message box ends in an ellipsis inside the field`, async () => {
    const p = await f.page({ width, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await p.evaluate(() => document.fonts.ready)
      await expect.poll(() => box.evaluate((el: HTMLTextAreaElement) => {
        const s = getComputedStyle(el)
        const g = document.createElement('canvas').getContext('2d')!
        g.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
        const room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
        return { fits: g.measureText(el.placeholder).width <= room, ends: el.placeholder.endsWith('…'), word: /^Message "(Fix|Fix footer|Fix footer on|Fix footer on short)…$/.test(el.placeholder) }
      })).toEqual({ fits: true, ends: true, word: true })
      expect(await box.getAttribute('aria-label')).toMatch(/^Message "Fix footer on short t/)
    } finally { await p.context().close() }
  }, 40_000)
}

// Lesser point 4 (the Inbox's head changing shape per tab on a phone) is retired: no touch surface
// has Inbox tabs now (Discord Notifications, 19 Dec; an iPad's in the bell's popover, Navigation's iPad
// policy), and its one head (Bookmarks, Reminders, More) is phone-notifications.browser.test.ts's.

// Chat Touch's button audit (19 Dec): a machine's Log and Terminal (.db-machine-acts) were 36 tall on a phone's
// Overview and 32 in the Machines panel, and answered only there. Each now answers 44 round its middle and
// looks the same.
test.skipIf(!ready)('phone: a machine\'s Log and Terminal answer 44pt on the Overview and in the Machines panel', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  try {
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 1, waiting: 0, failed: 0 }], sessions: [] } }))
    await f.go(p, '#/overview')
    const acts = p.locator('.db-machine-acts button')
    await acts.first().waitFor()
    expect(await acts.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Log of Studio', 'Terminal on Studio'])
    const drawn = await acts.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))
    every44(await reach(p, '.db-machine-acts button'))
    expect(await acts.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))).toEqual(drawn)

  } finally { await p.context().close() }
  const q = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  try {
    const p = q
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 1, waiting: 0, failed: 0 }], sessions: [] } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.user-panel > .machines-button').tap()
    const panel = p.locator('.machines-panel')
    await panel.locator('.db-machine-acts button').first().waitFor()
    await panel.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0)).map((a) => a.finished)))
    every44(await reach(p, '.machines-panel .db-machine-acts button'))
  } finally { await q.context().close() }
}, 60_000)
