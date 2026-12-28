// A touch iPad keeps the wide layout's small controls (32px, as Discord's iPad app draws its own), and
// each answers a finger over 44pt: a press 20px above or below its middle still lands on it (20, not
// 22: a tab's reach is centred on its word, 1px above the middle of the tab with its 2px underline).
// One rule for buttons (04-chat-header.css) and the tabs' own `.reach`, not one per surface.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The control at its middle, 20px above and 20px below: is each point its own?
const reach = (control: Locator) => control.evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  return [-20, 0, 20].map((dy) => el.contains(document.elementFromPoint(x, y + dy)))
})
const all = async (p: Page, what: Locator) => {
  await what.first().waitFor()
  const out: Array<[string, boolean[]]> = []
  for (const control of await what.all()) if (await control.isVisible()) out.push([(await control.getAttribute('aria-label')) ?? (await control.innerText()).trim(), await reach(control)])
  return out
}
const reached = (list: Array<[string, boolean[]]>) => list.map(([name]) => [name, [true, true, true]])

for (const [name, size] of [['portrait', { width: 820, height: 1180 }], ['landscape', { width: 1180, height: 820 }]] as const)
  test.skipIf(!behaviour)(`an iPad, ${name}: the message box's buttons, search tabs and small text buttons have a 44pt reach`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const box = await all(p, p.locator('.app > .chat .composer .icon-button'))
      expect(box.length).toBeGreaterThanOrEqual(3)
      expect(box).toEqual(reached(box))
      // A reach stops at another control (52-accessibility.css): the field between the buttons is its own to its
      // edges, every px across its middle, with the Add to message and Emoji reaches beside it.
      const field = p.locator('.app > .chat .composer textarea')
      const lost = await field.evaluate((el) => {
        const r = el.getBoundingClientRect(), y = r.y + r.height / 2, out: number[] = []
        for (let x = Math.ceil(r.left); x < r.right; x++) if (!el.contains(document.elementFromPoint(x, y))) out.push(Math.round(x - r.left))
        return out
      })
      expect(['message field, its own px', lost]).toEqual(['message field, its own px', []])
      // The reach is the button's own: a tap near its upper edge opens what it opens.
      const emoji = p.locator('.app > .chat .composer').getByRole('button', { name: 'Emoji' })
      const at = (await emoji.boundingBox())!
      await p.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2 - 19)
      await p.locator('.emoji-picker, .emoji-panel, [aria-label="Emoji picker"]').first().waitFor()
      await p.keyboard.press('Escape')

      await p.locator('.chat-header .chat-title').first().tap()
      const page = p.locator('.channel-panel')
      await page.locator('.member').first().waitFor()
      await page.getByRole('tab', { name: 'Threads' }).tap()
      const threads = await all(p, page.locator('.create-thread, .thread-search-tools .icon-button'))
      expect(threads.length).toBeGreaterThanOrEqual(2)
      expect(threads).toEqual(reached(threads))
    } finally { await p.context().close() }
    // Search's tabs, in a window of its own.
    const q = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(q, `#/c/${f.demo.kimaki.id}`)
      await q.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
      const tabs = await all(q, q.locator('.search-tab'))
      expect(tabs.length).toBeGreaterThanOrEqual(5)
      expect(tabs).toEqual(reached(tabs))
    } finally { await q.context().close() }
  }, 90_000)

// Small controls in a row or a column: from the first one's edge to the last one's, every px is one of them, and
// each keeps the whole of what is drawn of it.
const dead = (what: Locator, along: 'x' | 'y') => what.evaluateAll((els, along) => {
  const rects = els.map((el) => el.getBoundingClientRect()), out: string[] = []
  const hit = (x: number, y: number) => els.findIndex((el) => el.contains(document.elementFromPoint(x, y)))
  rects.forEach((r, i) => {
    const x = r.x + r.width / 2, y = r.y + r.height / 2, next = rects[i + 1]
    const from = along === 'x' ? r.left : r.top, own = along === 'x' ? r.right : r.bottom
    // A row wraps: its last one has no neighbour there.
    const to = next && (along === 'x' ? Math.abs(next.y - r.y) < 2 && next.left - r.right < 20 : next.top - r.bottom < 20) ? (along === 'x' ? next.left : next.top) : own
    for (let at = Math.ceil(from) + 1; at < to; at++) {
      const got = along === 'x' ? hit(at, y) : hit(x, at)
      if (at < own - 1 ? got !== i : got < 0) out.push(`${i}: ${Math.round(at - from)}`)
    }
  })
  return { some: els.length > 1, out }
}, along)

test.skipIf(!behaviour)('an iPad: no gap between small controls in a row or a column is dead to a finger', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.app > .chat .composer textarea')
    await box.fill('/')
    await p.locator('.commands-tab').first().waitFor()
    expect(await dead(p.locator('.commands-tab'), 'y'), 'the apps beside the commands').toEqual({ some: true, out: [] })
    await box.fill('')
    await p.locator('.app > .chat .composer').getByRole('button', { name: 'Emoji' }).tap()
    await p.locator('.emoji-rail-item').first().waitFor()
    await p.waitForTimeout(400)
    expect(await dead(p.locator('.emoji-rail-item'), 'y'), 'the emoji groups').toEqual({ some: true, out: [] })
    await p.keyboard.press('Escape')
    await p.locator('.user-panel .avatar').first().tap()
    await p.locator('.profile-dock button').first().tap()
    await p.locator('.settings-nav-item', { hasText: 'Appearance' }).tap()
    await p.locator('.settings-subnav-item').nth(2).waitFor()
    await p.waitForTimeout(400)
    expect(await dead(p.locator('.settings-subnav-item'), 'y'), 'the parts of a page of Settings').toEqual({ some: true, out: [] })
    await p.locator('.accent-swatch').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(await dead(p.locator('.accent-swatch'), 'x'), 'the accent colours').toEqual({ some: true, out: [] })
    for (const row of ['.accent-swatch', '.one-row .settings-theme']) expect(await reach(p.locator(row).first()), row).toEqual([true, true, true])
  } finally { await p.context().close() }
}, 90_000)
