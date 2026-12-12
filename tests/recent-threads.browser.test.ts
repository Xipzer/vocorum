// A thread stays listed under its channel while it is recent, as Discord keeps a thread in its list
// until it archives: the last message within its auto-archive window (a day by default). Reading it
// changes nothing. Only the threads gone quiet for longer, and neither active nor unread, are in
// "N older". On a computer (1600x1000) and on a phone as the app. FOLD_SHOTS takes the stills
// (fold-kit.ts).

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
const HOUR = 3_600_000
const SIZES = ['desktop', 'phone'] as const
const t: Record<string, ThreadChannel> = {}
// Each mode reads its own threads: two finished two hours ago and one an hour ago, unread until he
// opens them. One more finished thirty hours ago and was read long since.
const NAMES = SIZES.flatMap((s) => [`Finished at noon (${s})`, `Answered the docs (${s})`])
const OLD = 'Finished yesterday'
const STILL = 'Shipped the preview'

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now - 30 * HOUR)
  t[OLD] = await f.demo.website.threads.create({ name: OLD })
  await t[OLD]!.send('Done: the release notes are up.')
  vi.setSystemTime(now - 2 * HOUR)
  for (const name of [...NAMES.filter((n) => n.startsWith('Finished')), STILL]) {
    t[name] = await f.demo.website.threads.create({ name })
    await t[name]!.send('Done.')
  }
  vi.setSystemTime(now - HOUR)
  for (const name of NAMES.filter((n) => n.startsWith('Answered'))) {
    t[name] = await f.demo.website.threads.create({ name })
    await t[name]!.send('Answered.')
  }
  vi.useRealTimers()
  await waitFor(() => Object.values(t).every((thread) => f.hub.sessions.summaryOf(thread.id)))
  // Everything is read but the threads each mode opens (an owner who has read nothing starts with nothing unread).
  const unread = NAMES.map((n) => t[n]!.id)
  const read = await f.hub.twin.prisma.channel.findMany({ where: { id: { notIn: unread } }, select: { id: true, lastMessageId: true } })
  await f.hub.store.markRead(f.owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const row = (p: Page, name: string) => p.locator(`.sidebar .channel[data-thread-row][data-nav="${t[name]!.id}"]`)
const listed = (p: Page) => p.evaluate((ids: string[]) => [...document.querySelectorAll('.sidebar .channel-list .channel[data-thread-row][data-nav]')].map((el) => el.getAttribute('data-nav') ?? '').filter((id) => ids.includes(id)), Object.values(t).map((thread) => thread.id))
const older = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.sidebar .channel-list .channel.older')].map((el) => el.getAttribute('aria-label') ?? '').find((l) => l.includes('#website'))?.split(' thread')[0] ?? null)
// Every row of the channel list, by what it opens, and where it is drawn.
const rows = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.sidebar .channel-list .channel')].map((el) => `${el.getAttribute('data-nav') ?? el.textContent} @ ${Math.round(el.getBoundingClientRect().top)}`))

async function open(size: (typeof SIZES)[number]) {
  const p = size === 'desktop' ? await f.page({ width: 1600, height: 1000 }) : await f.page('phone', {}, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await sidebar(p, size)
  return p
}
// The phone's channel list, brought up again from the chat as he does.
async function sidebar(p: Page, size: (typeof SIZES)[number]) {
  if (size !== 'phone') return p.mouse.move(1200, 500)
  await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
  await p.locator('.sidebar.open').waitFor()
}
async function press(p: Page, size: (typeof SIZES)[number], selector: string) {
  const target = p.locator(selector).first()
  if (size === 'phone') await target.tap()
  else await target.click()
}
// He opens a thread, reads it, and goes back to #kimaki.
async function readAndLeave(p: Page, size: (typeof SIZES)[number], name: string) {
  await press(p, size, `.sidebar .channel[data-thread-row][data-nav="${t[name]!.id}"]`)
  await p.waitForFunction((id) => location.hash.includes(id), t[name]!.id)
  await sidebar(p, size)
  await expect.poll(() => row(p, name).getAttribute('class')).not.toContain('unread')
  await press(p, size, `.sidebar .channel[data-nav="${f.demo.kimaki.id}"]`)
  await p.waitForFunction((id) => location.hash.includes(id), f.demo.kimaki.id)
  await sidebar(p, size)
  await p.waitForTimeout(800)
}

for (const size of SIZES) {
  test.skipIf(!behaviour)(`${size}: a thread finished two hours ago stays listed after he reads it and leaves; one from yesterday is "N older"`, async () => {
    const p = await open(size)
    const name = `Finished at noon (${size})`
    await row(p, name).waitFor()
    await row(p, STILL).waitFor()
    expect(await row(p, OLD).count()).toBe(0)
    expect(await older(p)).toBe('1 older')
    await readAndLeave(p, size, name)
    expect(await row(p, name).count()).toBe(1)
    expect(await row(p, STILL).count()).toBe(1)
    expect(await row(p, OLD).count()).toBe(0)
    expect(await older(p)).toBe('1 older')
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${size}: reading a listed recent thread moves and removes no row`, async () => {
    const p = await open(size)
    const name = `Answered the docs (${size})`
    await row(p, name).waitFor()
    await p.waitForTimeout(600)
    const before = await rows(p)
    const ids = await listed(p)
    await readAndLeave(p, size, name)
    expect(await listed(p)).toEqual(ids)
    expect(await rows(p)).toEqual(before)
    await p.context().close()
  }, 90_000)
}

// Its window passing is a change like any other: under a resting pointer the list holds still, and
// the thread leaves when the pointer does.
test.skipIf(!behaviour)('desktop: a thread whose window passes under the resting pointer leaves only when the pointer leaves', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() - HOUR + 8_000)
  const name = 'Quiet within the hour'
  t[name] = await f.demo.website.threads.create({ name, autoArchiveDuration: 60 })
  await t[name]!.send('Done.')
  vi.useRealTimers()
  const until = Date.now() + 8_000
  await waitFor(() => f.hub.sessions.summaryOf(t[name]!.id))
  const last = await f.hub.twin.prisma.channel.findUnique({ where: { id: t[name]!.id }, select: { lastMessageId: true } })
  await f.hub.store.markRead(f.owner, [[t[name]!.id, last!.lastMessageId!]])
  const p = await open('desktop')
  await row(p, name).waitFor()
  const box = (await p.locator('.sidebar .channel-list').boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.waitForTimeout(300)
  const before = await rows(p)
  await p.waitForTimeout(Math.max(0, until - Date.now()) + 1500)
  expect(await rows(p)).toEqual(before)
  await p.mouse.move(1200, 500)
  await expect.poll(() => row(p, name).count()).toBe(0)
  expect(await older(p)).toBe('2 older')
  await p.context().close()
}, 90_000)

test.skipIf(!stills)('stills: a channel with a thread read two hours ago', async () => {
  for (const size of SIZES) for (const theme of ['vocorum', 'dark']) {
    const p = size === 'desktop' ? await f.page({ width: 1600, height: 1000 }, { theme }) : await f.page('phone', { theme }, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await sidebar(p, size)
    await p.locator('.sidebar .channel.older').last().waitFor()
    await p.waitForTimeout(600)
    await still(p, `18-recent-threads-${size}-${theme}`, p.locator('.sidebar .channel.older').last())
    await p.context().close()
  }
}, 120_000)
