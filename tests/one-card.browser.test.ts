// Lists that used to draw a box round each row, or none at all, are the card of Agents and Services: one card, its rows on it from
// edge to edge, 52 high with two lines, hairlines between them. On a computer and a phone.
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, SURFACES, walkSurfaces, type Filled } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  s = await fillSurfaces(f)
  await f.demo.website.send('The tide tables: https://example.com/tides and https://example.org/ferry')
  for (const name of ['tides.pdf', 'ferry.zip']) await f.demo.website.send({ content: 'Here it is', files: [new AttachmentBuilder(Buffer.from('notes'), { name })] })
}, 180_000)
afterAll(() => f?.stop())

/** Each row of a kind: how high, whether it fills its card, whether it has a ring or corners of its own, and how many cards there are. */
const read = (p: Page, rows: string) => p.locator(rows).evaluateAll((all) => {
  const cards = new Set(all.map((row) => row.closest('.db-card')))
  return {
    cards: cards.has(null) ? 'a row on none' : cards.size,
    heights: [...new Set(all.map((row) => Math.round(row.getBoundingClientRect().height)))],
    whole: all.every((row) => { const card = row.closest('.db-card')?.getBoundingClientRect(), r = row.getBoundingClientRect(); return !!card && Math.abs(r.left - card.left - 1) < 1 && Math.abs(card.right - r.right - 1) < 1 }),
    corners: [...new Set(all.map((row) => getComputedStyle(row).borderRadius))],
  }
})
const good = (cards = 1) => ({ cards, heights: [52], whole: true, corners: ['0px'] })

for (const screen of ['computer', 'phone'] as const) test.skipIf(!behaviour)(`${screen}: what is in a chat, what somebody reads, links and files are rows of one card`, async () => {
  const saw: Record<string, unknown> = {}
  const missed = await walkSurfaces(f, s, screen, async (p, where) => {
    if (where === 'Dialog, what is in it') saw['in it'] = await read(p, '.share-with:has(.primary) .share-row:visible')
    if (where === 'Dialog, what is shared with Sam') saw['shared'] = await read(p, '.person-row:visible')
  }, null, undefined, SURFACES.filter((one) => one.name === 'share' || one.name === 'a reader'))
  expect(missed).toEqual([])
  const phone = screen === 'phone', p = await f.page(phone ? 'phone' : 'desktop', undefined, (phone ? { touch: true } : {}) as never)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (phone) await p.locator('.chat-header .chat-title').tap()
    else await p.keyboard.press('Control+f')
    for (const tab of ['Links', 'Files']) {
      await p.getByRole('tab', { name: tab })[phone ? 'tap' : 'click']()
      await p.locator('.find-row:not(.outlines *)').first().waitFor()
      saw[tab] = await read(p, '.find-row:visible:not(.outlines *)')
    }
  } finally { await p.context().close() }
  // What is new and what is shared are two lists.
  expect(saw).toEqual({ 'in it': good(), shared: good(2), Links: good(), Files: good() })
}, 180_000)

for (const screen of ['computer', 'phone'] as const) test.skipIf(!behaviour)(`${screen}: a chat with no link and no file shows the empty sign alone, not the edges of a card`, async () => {
  const phone = screen === 'phone', p = await f.page(phone ? 'phone' : 'desktop', undefined, (phone ? { touch: true } : {}) as never)
  try {
    await f.go(p, `#/c/${s.quiet.id}`)
    if (phone) await p.locator('.chat-header .chat-title').tap()
    else await p.keyboard.press('Control+f')
    for (const [tab, says] of [['Links', 'No links'], ['Files', 'No files']] as const) {
      await p.getByRole('tab', { name: tab })[phone ? 'tap' : 'click']()
      await p.locator('.empty', { hasText: says }).waitFor()
      expect(await p.locator('.find-rows').evaluateAll((all) => all.filter((e) => e.checkVisibility()).length), tab).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)
