// Notifications on a phone and an iPad comes in with a screen of its rows and the rest is drawn once it is in
// (useFirstRows in web/src/late-rows.ts): a hundred of them kept the page before its slide could set off.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const COUNT = 60
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 0; i < COUNT; i++) await f.demo.website.send(`<@${f.owner}> note ${i}${i % 3 ? '' : '\nand its second line'}`)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { await f?.stop() })

type Frame = { rows: number; full: boolean; moving: boolean; top: number }
// From the press on, each frame as it is painted.
const film = (p: Page) => p.evaluate(async () => {
  const out: Frame[] = []
  document.querySelector<HTMLElement>('.user-panel .inbox-button')!.click()
  for (let i = 0; i < 75; i++) {
    await new Promise((r) => requestAnimationFrame(r))
    const body = document.querySelector<HTMLElement>('.inbox-panel .panel-body')
    if (!body) continue
    const rows = body.querySelectorAll('.notif'), last = rows[rows.length - 1]
    out.push({ rows: rows.length, full: !!last && last.getBoundingClientRect().bottom >= body.getBoundingClientRect().bottom, moving: 'stack' in document.documentElement.dataset || document.getAnimations().some((a) => a.playState === 'running' && (a.effect as KeyframeEffect).target?.closest('.inbox-panel') && (a.effect as KeyframeEffect).target?.contains(document.querySelector('.inbox-panel .panel-body'))), top: Math.round(body.scrollTop) })
  }
  return out
})
const opened = async (kind: 'phone' | 'tablet') => {
  const p = await f.page(kind === 'phone' ? 'phone' : { width: 1032, height: 1376 }, {}, { touch: true, ios: true, motion: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (kind === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.waitForTimeout(700)
  // The first opening reads the list; what is measured has it.
  await p.locator('.user-panel .inbox-button').tap()
  await p.waitForFunction((n) => document.querySelectorAll('.inbox-panel .notif').length >= n, COUNT)
  return p
}
const close = async (p: Page) => { await p.keyboard.press('Escape'); await p.locator('.inbox-panel').waitFor({ state: 'detached' }); await p.waitForTimeout(500) }

for (const kind of ['phone', 'tablet'] as const) test.skipIf(!behaviour)(`${kind}: a screen of rows comes in, the rest when it is in`, async () => {
  const p = await opened(kind)
  try {
    await close(p)
    const seen = await film(p)
    expect(seen[0]!.rows).toBeLessThan(COUNT / 2)
    expect(seen.filter((s) => !s.full)).toEqual([])
    if (kind === 'phone') expect(new Set(seen.filter((s) => s.moving).map((s) => s.rows)).size).toBe(1)
    expect(seen.at(-1)!.rows).toBeGreaterThanOrEqual(COUNT)
    expect(seen.filter((s) => s.top !== 0)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// Each few rows that went in drew all those above them again, their words read as Markdown each time.
test.skipIf(!behaviour)('phone: a row that is there is not drawn again as others go in, nor as the list is read again', async () => {
  const p = await opened('phone')
  const drawn = () => p.evaluate(() => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws['notification'] ?? 0)
  try {
    await close(p)
    const before = await drawn()
    const read = p.waitForResponse((r) => r.url().includes('/client/inbox'))
    await film(p)
    await read
    await p.waitForTimeout(500)
    expect(await p.locator('.inbox-panel .notif').count()).toBeGreaterThanOrEqual(COUNT)
    const each = ((await drawn()) - before) / COUNT
    expect(each).toBeGreaterThanOrEqual(1)
    expect(each).toBeLessThan(3)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: back from a message far down, its row stands where it was', async () => {
  const p = await opened('phone')
  try {
    const row = p.locator('.inbox-panel .notif').nth(45)
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(300)
    const id = await row.getAttribute('data-mention')
    const at = () => p.evaluate((id) => Math.round(document.querySelector(`.inbox-panel [data-mention="${id}"]`)!.getBoundingClientRect().top), id)
    const y = await at()
    await row.locator('.notif-open').tap()
    await p.locator('.inbox-panel').waitFor({ state: 'detached' })
    await p.waitForTimeout(800)
    await p.goBack()
    await p.waitForFunction((n) => document.querySelectorAll('.inbox-panel .notif').length >= n, COUNT)
    expect(Math.abs((await at()) - y)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the first cards of For you, Unreads and Mentions come in, the rest after them; back from a card far down, it stands where it was', async () => {
  const CHATS = 14
  for (let i = 0; i < CHATS; i++) await (await f.demo.website.threads.create({ name: `Bench ${i}` })).send(`<@${f.owner}> plank ${i}`)
  await f.hub.events.flush()
  const p = await f.page('desktop', { inboxTab: 'mentions' }, { motion: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const cards = p.locator('.inbox-panel .unread-chat'), panel = p.locator('.inbox-panel'), bell = p.locator('.inbox-button').first()
    await bell.click()
    // Each tab: as it is pressed, and once it is in.
    for (const name of [/^Unreads/, /^Mentions/, /^For you/]) {
      await panel.getByRole('tab', { name }).click()
      await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(CHATS)
    }
    for (const name of [/^Unreads/, /^Mentions/]) {
      const first = await panel.getByRole('tab', { name }).evaluate(async (tab: HTMLElement) => { tab.click(); await new Promise((r) => requestAnimationFrame(r)); return document.querySelectorAll('.inbox-panel .unread-chat').length })
      expect(first).toBeGreaterThan(2)
      expect(first).toBeLessThan(CHATS)
      await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(CHATS)
    }
    const cards12 = p.locator('.inbox-panel .unread-chat', { hasText: 'plank 1' }).last(), row = cards12.locator('[data-mention]').first()
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(300)
    const id = await row.getAttribute('data-mention'), at = () => p.evaluate((id) => Math.round(document.querySelector(`.inbox-panel [data-mention="${id}"]`)!.getBoundingClientRect().top), id)
    const y = await at()
    await row.locator('.cm-jump').click()
    await panel.waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    await bell.click()
    await p.locator(`.inbox-panel [data-mention="${id}"]`).waitFor()
    expect(Math.abs((await at()) - y)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)
