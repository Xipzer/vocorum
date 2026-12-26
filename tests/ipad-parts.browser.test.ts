// What an iPad shares with Discord's iPad app, and had from the
// computer: the part was asked for by the window's width where the question is whether a finger holds it.
// Numbers are Discord's captures (1376 x 1032, the bar 32). Synthetic data, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ChannelType } from 'discord.js'
import { ready, screenBars, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold, lounge: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  lounge = (await f.demo.website.guild.channels.create({ name: 'lounge', type: ChannelType.GuildVoice, parent: f.demo.website.parentId })).id
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (at: string) => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  await screenBars(p, { top: 32, bottom: 20 })
  await f.go(p, `#/c/${at}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
  return p
}
const box = (at: Locator) => at.first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), x: Math.round(r.left + r.width / 2) } })
const sheet = (p: Page) => p.locator('.sheet-layer.phone .sheet')

test.skipIf(!ready)(`an iPad: a channel's sheet stands with its top 40% down the glass, and is drawn up for the rest`, async () => {
  const p = await open(f.demo.website.id)
  try {
    await holdRow(p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`))
    await sheet(p).waitFor()
    await p.waitForTimeout(500)
    expect((await box(sheet(p))).top, 'Discord: 413 of 1032').toBe(413)
    const last = p.locator('.sheet-item').last()
    expect((await box(last)).top, 'the rest is under the foot').toBeGreaterThan(1032 - 20)
    // A key's focus on a row down there draws it up.
    await last.focus()
    await p.waitForTimeout(500)
    expect((await box(last)).bottom).toBeLessThanOrEqual(1032)
    expect((await box(sheet(p))).top).toBeLessThan(413)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("an iPad: a thread's short sheet is as high as its rows, all of them in sight", async () => {
  const p = await open(f.demo.website.id)
  try {
    await holdRow(p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`))
    await sheet(p).waitFor()
    await p.waitForTimeout(500)
    expect((await box(sheet(p))).top, 'no higher than any other').toBeGreaterThanOrEqual(413)
    expect((await box(p.locator('.sheet-item').last())).bottom).toBeLessThanOrEqual(1032)
  } finally { await p.context().close() }
}, 60_000)

// The same on an iPhone: Discord's stands at 382 of 956 there (read from a film).
test.skipIf(!ready)(`an iPhone: a channel's sheet stands with its top 40% down the glass, and is drawn up for the rest`, async () => {
  const p = await f.page({ width: 440, height: 956 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await screenBars(p, { top: 62, bottom: 34 })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .menu').first().tap()
    await p.waitForTimeout(500)
    const row = p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`)
    await row.scrollIntoViewIfNeeded()
    await p.waitForTimeout(400)
    await holdRow(row)
    await sheet(p).waitFor()
    await p.waitForTimeout(500)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/channel-${process.env['ENGINE'] ?? ''}.png` })
    expect((await box(sheet(p))).top, 'Discord: 382 of 956').toBe(382)
    const last = p.locator('.sheet-item').last()
    await last.focus()
    await p.waitForTimeout(500)
    expect((await box(last)).bottom, 'a key\'s focus on the last row draws it up').toBeLessThanOrEqual(956)
    expect((await box(sheet(p))).top).toBeLessThan(382)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("an iPad: a question's words stand in the middle of its sheet", async () => {
  const p = await open(f.demo.website.id)
  try {
    await holdRow(p.locator('.app > .chat .message').last())
    await sheet(p).waitFor()
    await p.locator('.sheet-item', { hasText: /^Pin Message$/ }).first().evaluate((el) => (el as HTMLElement).click())
    const title = p.locator('.sheet.confirm .sheet-title')
    await title.waitFor()
    await p.waitForTimeout(500)
    expect((await box(title)).x).toBe((await box(p.locator('.sheet.confirm'))).x)
    expect(await p.locator('.sheet.confirm').evaluate((el) => getComputedStyle(el).animationName), 'it slides, as a sheet').not.toBe('card-in')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("an iPad: a voice channel's name is in its header once, on one line", async () => {
  const p = await open(lounge)
  try {
    const head = p.locator('.voice-view > .chat-header')
    expect(await head.getByText('lounge', { exact: true }).filter({ visible: true }).count()).toBe(1)
    const invite = head.getByRole('button', { name: 'Invite people' })
    expect(await invite.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height, parseFloat(getComputedStyle(el, '::before').height)] })).toEqual([32, 32, 44])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an iPad: the Threads tab is one column of cards from the tabs\' edge, 16 in', async () => {
  const p = await open(f.demo.kimaki.id)
  try {
    await p.locator('.chat-header .chat-title').filter({ visible: true }).first().tap()
    const page = p.locator('.app > .channel-panel.whole-page')
    await page.waitFor()
    await page.getByRole('tab', { name: /^Threads/ }).tap()
    await page.locator('.thread-group').first().waitFor()
    await p.waitForTimeout(400)
    for (const part of ['.create-thread', '.panel-search', '.thread-group']) {
      const at = await page.locator(part).first().evaluate((el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return [Math.round(r.left + parseFloat(s.paddingLeft) * (el.matches('.panel-search') ? 1 : 0)), Math.round(r.right - parseFloat(s.paddingRight) * (el.matches('.panel-search') ? 1 : 0))] })
      expect(at, part).toEqual([16, 1360])
    }
    expect(await page.locator('.panel-section').first().evaluate((el) => Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)))).toBe(16)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an iPad: the + is an X while its drawer is open', async () => {
  const p = await open(f.demo.website.id)
  try {
    const plus = p.locator('.composer .attach').filter({ visible: true }).first()
    await plus.tap()
    await p.locator('.attach-sheet').waitFor()
    await p.waitForTimeout(500)
    const turned = () => plus.locator('svg').first().evaluate((el) => { const m = new DOMMatrix(getComputedStyle(el).transform); return Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI) })
    expect(await turned()).toBe(45)
    await plus.tap()
    await expect.poll(turned).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
