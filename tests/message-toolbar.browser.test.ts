// A message's hover toolbar on a computer, as Discord's: its quick reactions are the emoji he used
// last, made up from the usual three when there are fewer. (They were always 👍 ✅ 👀.) And in Dark,
// Discord's own theme, a message jumped to is tinted as Discord tints it: 16% of the accent (was 29%).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const quick = async (storage: Record<string, string>) => {
  const p = await f.page('desktop', storage)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator('.message:not(.system)').last()
    await row.hover()
    await row.locator('.message-actions .quick').first().waitFor()
    return { labels: await row.locator('.message-actions .quick').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), tint: await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--highlight-bg').replace(/\s+/g, ' ').trim()) }
  } finally { await p.context().close() }
}

test.skipIf(!behaviour)('the hover toolbar offers the three emoji used last, the usual three making up the number', async () => {
  expect((await quick({})).labels).toEqual(['React 👍', 'React ✅', 'React 👀'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👍'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥', '👀', '😀']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👀'])
}, 90_000)

test.skipIf(!behaviour)('Dark tints a jumped-to message at 16% of the accent, as Discord', async () => {
  // As computed: the accent's own numbers stand in it, and the alpha may come without its leading zero.
  expect((await quick({ theme: 'dark' })).tint).toMatch(/^rgb\(88 101 242 \/ 0?\.161\)$/)
}, 60_000)

// Discord's bar (f-10, classic desktop at 100%): 211 x 34 outside; every button, quick reaction or
// action, on a 28 px pitch; the rule between them 1 x 24 with 4 px each side; 25 px above the row,
// 14 px in from its right edge. In both themes.
for (const theme of ['dark', 'vocorum'] as const) {
  test.skipIf(!behaviour)(`the hover toolbar has Discord's size and pitch (${theme})`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const row = p.locator('.message:not(.system)').last()
      await row.hover()
      const bar = row.locator('.message-actions')
      await bar.waitFor()
      const m = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const host = el.parentElement!.getBoundingClientRect()
        const centres = [...el.querySelectorAll(':scope > button')].map((b) => { const x = b.getBoundingClientRect(); return x.left + x.width / 2 - r.left })
        const rule = el.querySelector('.actions-rule')!.getBoundingClientRect()
        return { w: r.width, h: r.height, above: host.top - r.top, inset: host.right - r.right, centres, rule: [rule.width, rule.height] }
      })
      expect([m.w, m.h, m.above, m.inset]).toEqual([211, 34, 25, 14])
      expect(m.rule).toEqual([1, 24])
      // Quick reactions, then the actions after the rule: each 28 from the last.
      const steps = m.centres.slice(1).map((c, i) => c - m.centres[i]!)
      expect(steps).toEqual([28, 28, 37, 28, 28, 28])
    } finally { await p.context().close() }
  }, 60_000)
}

// Shift held over a message, as Discord's (MES0093, Devices' capture of 21 Dec: walk/MSG-011/
// before-discord-win-classic-dark-hover-other-shift.png): the quick reactions and More give way to
// Copy Message ID (Developer Mode), Copy Message Link, Mark Unread, Bookmark, Pin, then Add Reaction,
// Reply, Forward and a red Delete, nine on a 28px pitch with no rule. Let go of Shift, the usual bar.
// Its Delete asks nothing, as Discord's shift-click, but ours keeps the rule that nothing is lost without
// an Undo: the row says it is deleted, with Undo for 5 s, and the hub hears of it only after that.
test.skipIf(!behaviour)('Shift held over a message: Discord\'s bar of nine; its Delete offers Undo for 5 s, then deletes', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Shift bar' })
  await th.send('Above.')
  const target = await th.send('A message to act on.')
  const p = await f.page('desktop', { 'developer-mode': '1', theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    const row = p.locator(`#m-${target.id}`)
    await row.hover()
    const bar = row.locator('.message-actions')
    await bar.locator('.quick').first().waitFor()
    const labels = () => bar.locator('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))
    await p.keyboard.down('Shift')
    await expect.poll(labels).toEqual(['Copy Message ID', 'Copy Message Link', 'Mark Unread', 'Bookmark Message', 'Pin Message', 'Add reaction', 'Reply', 'Forward', 'Delete Message'])
    const m = await bar.evaluate((el) => ({
      rule: el.querySelectorAll('.actions-rule').length,
      steps: [...el.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return r.left + r.width / 2 }).map((c, i, all) => (i ? c - all[i - 1]! : 0)).slice(1),
      red: getComputedStyle(el.querySelector('[aria-label="Delete Message"]')!).color,
    }))
    expect(m.rule).toBe(0)
    expect(m.steps).toEqual([28, 28, 28, 28, 28, 28, 28, 28])
    expect(m.red).toBe('rgb(248, 126, 122)')
    await p.keyboard.up('Shift')
    await expect.poll(labels).toEqual(['React 👍', 'React ✅', 'React 👀', 'Add reaction', 'Reply', 'Forward', 'More'])
    const shiftDelete = async () => {
      await row.hover()
      await p.keyboard.down('Shift')
      await row.locator('.message-actions.shift').getByRole('button', { name: 'Delete Message' }).click()
      await p.keyboard.up('Shift')
    }
    await shiftDelete()
    expect(await p.getByText('Delete message?').count()).toBe(0)
    const undo = row.getByRole('button', { name: 'Undo' })
    await undo.waitFor()
    expect(await row.getByText('A message to act on.').count()).toBe(0)
    await undo.click()
    await row.getByText('A message to act on.').waitFor()
    // Past the 5 s, nothing was sent: after a reload the message is still there.
    await p.waitForTimeout(6000)
    await p.reload()
    await row.getByText('A message to act on.').waitFor()
    await shiftDelete()
    await row.getByRole('button', { name: 'Undo' }).waitFor()
    await expect.poll(() => row.count(), { timeout: 10_000 }).toBe(0)
    await p.reload()
    await p.locator(`#m-${th.id}, .message`).first().waitFor()
    await p.waitForTimeout(500)
    expect(await row.count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

// Copy Message ID and Mark Unread wear Discord's glyphs (the ID badge, the bubble with its dot), solid
// as Discord's, from the shared icon set: the Shift bar and the message's menu draw the same ones.
test.skipIf(!behaviour)('Copy Message ID and Mark Unread: Discord\'s ID badge and unread bubble, the same in the bar and the menu', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Glyphs' })
  const target = await th.send('Glyph target.')
  const p = await f.page('desktop', { 'developer-mode': '1', theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    const row = p.locator(`#m-${target.id}`)
    await row.hover()
    await p.keyboard.down('Shift')
    const bar = row.locator('.message-actions.shift')
    await bar.waitFor()
    const glyph = (el: Element) => { const svg = el.querySelector('svg')!; const path = svg.querySelector('path')!; return { d: path.getAttribute('d'), fill: svg.getAttribute('fill'), rule: path.getAttribute('fill-rule') } }
    const inBar = { id: await bar.getByRole('button', { name: 'Copy Message ID' }).evaluate(glyph), unread: await bar.getByRole('button', { name: 'Mark Unread' }).evaluate(glyph) }
    await p.keyboard.up('Shift')
    await row.locator('.markdown').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply' }).waitFor()
    const inMenu = { id: await p.getByRole('menuitem', { name: 'Copy Message ID' }).evaluate(glyph), unread: await p.getByRole('menuitem', { name: 'Mark Unread' }).evaluate(glyph) }
    expect(inBar).toEqual(inMenu)
    for (const g of [inBar.id, inBar.unread]) expect([g.fill, g.rule]).toEqual(['currentColor', 'evenodd'])
    expect(inBar.id.d).not.toBe(inBar.unread.d)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('while he edits a message its toolbar is away: it would lie on the box', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('Low tide at nine')
    await box.press('Enter')
    const row = p.locator('.message.you', { hasText: 'Low tide at nine' }).last()
    await expect.poll(async () => (await f.demo.kimaki.messages.fetch({ limit: 5 })).some((m) => m.content === 'Low tide at nine')).toBe(true)
    await row.hover()
    await row.locator('.message-actions').getByRole('button', { name: 'Edit', exact: true }).click()
    const edit = row.locator('textarea')
    await edit.waitFor()
    await edit.hover()
    await p.waitForTimeout(300)
    expect(await row.locator('.message-actions').count()).toBe(0)
    await edit.press('Escape')
    await row.hover()
    await row.locator('.message-actions').waitFor()
  } finally { await p.context().close() }
}, 60_000)
