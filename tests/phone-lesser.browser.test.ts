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
  .filter((el) => el.getClientRects().length && !el.closest('[inert]'))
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

test.skipIf(!ready)('phone: the channel page tabs, the Inbox tabs and the + of Direct messages answer 44pt', async () => {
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
    const inbox = p.getByRole('tablist', { name: 'Inbox' })
    await inbox.waitFor()
    await p.waitForTimeout(400)
    every44(await reach(p, '.inbox-panel [role=tablist][aria-label=Inbox] .tab'))
    await p.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })

    await p.getByRole('button', { name: 'Direct messages' }).first().tap()
    await p.locator('.dm-new').waitFor()
    every44(await reach(p, '.dm-new'))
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

// Lesser point 4: the Inbox's head changed shape per tab on a phone (Mark all read and More on For
// you, nothing on Unreads, a filled square on Mentions). Every tab now ends in the same More, and
// Mentions' grouping is a mark like it.
test.skipIf(!ready)('phone: the Inbox head ends in the same More on every tab', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.inbox-button').first().tap()
    const panel = p.locator('.inbox-panel')
    const ends: unknown[] = []
    for (const tab of ['For you', 'Unreads', 'Mentions']) {
      await panel.getByRole('tab', { name: tab }).tap()
      await p.waitForTimeout(300)
      ends.push(await panel.locator('.panel-head').evaluate((head) => {
        const shown = [...head.querySelectorAll<HTMLElement>('button')].filter((b) => b.getClientRects().length)
        const last = shown.at(-1)!
        const r = last.getBoundingClientRect()
        return { last: last.getAttribute('aria-label'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }
      }))
      if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-inbox-${tab.replace(' ', '-').toLowerCase()}.png`, clip: { x: 0, y: 0, width: 390, height: 140 } })
    }
    expect(ends[1]).toEqual(ends[0])
    expect(ends[2]).toEqual(ends[0])
    expect((ends[0] as { last: string }).last).toBe('More')
    const group = panel.getByRole('button', { name: /^(Group mentions|Show mention cards)$/ })
    expect(await group.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  } finally { await p.context().close() }
}, 40_000)
