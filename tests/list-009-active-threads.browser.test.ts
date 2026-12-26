// LIST-009: under a channel the list shows only the threads that are active (the agent works or
// waits for him) or unread, and the open one, as Discord does; the rest are counted in "N older".
// A thread going idle and read leaves (while the pointer rests on the list it stays until the
// pointer leaves); one becoming unread joins. Their messages are from a day and more ago, past the
// day a thread stays listed after its last message (recent-threads.browser.test.ts proves that one).
// On a computer and on a phone as the app.
// FOLD_SHOTS takes the stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { ownClock } from './clock-kit.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
const t: Record<string, ThreadChannel> = {}
// Each mode has its own thread that joins when a message makes it unread: read since, that message
// keeps it listed for a day.
const JOINS = { desktop: 'Joins when unread', phone: 'Joins on the phone' } as const
const NAMES = ['Open one', 'Read idle A', 'Read idle B', JOINS.desktop, JOINS.phone, 'Going quiet', 'Unread one', 'Waiting one', 'Busy one'] as const
let epoch = ''
let seq = 0
const report = (running: string[], waiting: string[] = []) =>
  f.hub.sessions.activity.report('workstation', { epoch, seq: ++seq, threads: [...running.map((n) => ({ id: t[n]!.id, running: true, workers: false, waiting: false })), ...waiting.map((n) => ({ id: t[n]!.id, running: false, workers: false, waiting: true }))] })

async function readAll() {
  const read = await f.hub.twin.prisma.channel.findMany({ select: { id: true, lastMessageId: true } })
  await f.hub.store.markRead(f.owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
}

// The starting point of each mode: three active (two working, one waiting), one unread, three read
// and idle, and the open one (read and idle).
async function reset() {
  await readAll()
  await t['Unread one']!.send('One more finding.')
  report(['Busy one', 'Going quiet'], ['Waiting one'])
}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  ownClock()
  vi.setSystemTime(Date.now() - 30 * 3_600_000)
  for (const name of NAMES) {
    t[name] = await f.demo.website.threads.create({ name })
    await t[name]!.send('Ready')
  }
  vi.useRealTimers()
  await waitFor(() => NAMES.every((n) => f.hub.sessions.summaryOf(t[n]!.id)))
  epoch = f.hub.sessions.activity.hello('workstation')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// The website threads listed under the channel, by name, and its "N older" row.
const listed = (p: Page) => p.evaluate((names: string[]) => [...document.querySelectorAll('.sidebar .channel-list .channel[data-thread-row][data-nav] .channel-name')].map((el) => el.textContent ?? '').filter((n) => names.includes(n)).sort(), [...NAMES])
const older = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.sidebar .channel-list .channel.older .channel-name')].map((el) => el.closest('.channel')!.getAttribute('aria-label') ?? '').find((l) => l.includes('#website'))?.split(' threads')[0] ?? null)
const sorted = (...names: string[]) => [...names].sort()

async function open(size: 'desktop' | 'phone') {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
  await f.go(p, `#/c/${t['Open one']!.id}`)
  if (size === 'phone') {
    await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
    await p.locator('.sidebar.open').waitFor()
  }
  return p
}

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: only active, unread, recent and open threads are listed; the rest are "N older"`, async () => {
    await reset()
    const p = await open(size)
    // The phone's turn comes after the computer's thread joined: read now, but its message is recent.
    const recent = size === 'phone' ? [JOINS.desktop] : []
    await expect.poll(() => listed(p)).toEqual(sorted('Busy one', 'Waiting one', 'Unread one', 'Going quiet', 'Open one', ...recent))
    expect(await older(p)).toBe(`${4 - recent.length} older`)
    // Idle and read: it leaves, and "N older" counts it.
    report(['Busy one'], ['Waiting one'])
    await expect.poll(() => listed(p)).toEqual(sorted('Busy one', 'Waiting one', 'Unread one', 'Open one', ...recent))
    expect(await older(p)).toBe(`${5 - recent.length} older`)
    // A new message: unread, it joins.
    await t[JOINS[size]]!.send('Something new.')
    await expect.poll(() => listed(p)).toEqual(sorted('Busy one', 'Waiting one', 'Unread one', JOINS[size], 'Open one', ...recent))
    expect(await older(p)).toBe(`${4 - recent.length} older`)
    await p.context().close()
  }, 90_000)
}

test.skipIf(!behaviour)('desktop: a thread going quiet under the pointer stays until the pointer leaves the list', async () => {
  await reset()
  const p = await open('desktop')
  await expect.poll(() => listed(p)).toContain('Going quiet')
  const box = (await p.locator('.sidebar .channel-list').boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  report(['Busy one'], ['Waiting one'])
  await p.waitForTimeout(1500)
  expect(await listed(p)).toContain('Going quiet')
  await p.mouse.move(box.x + box.width + 300, box.y + box.height / 2)
  await expect.poll(() => listed(p)).not.toContain('Going quiet')
  expect(await older(p)).toBe('3 older')
  await p.context().close()
}, 90_000)

// The list is drawn before the hub's sessions are read; a pointer already resting on it then must
// not keep the active threads out (the hold keeps only a list drawn with the sessions' states).
test.skipIf(!behaviour)('desktop: with the pointer resting on the list before the sessions arrive, the active threads are listed when they do', async () => {
  await reset()
  const p = await f.page('desktop')
  let release = () => {}
  const arrived = new Promise<void>((resolve) => (release = resolve))
  await p.route('**/client/overview', async (route) => {
    await arrived
    await route.continue()
  })
  await f.go(p, `#/c/${t['Open one']!.id}`)
  // Both modes' joining threads had a message within the day: listed with or without the sessions.
  await expect.poll(() => listed(p)).toEqual(sorted('Unread one', 'Open one', JOINS.desktop, JOINS.phone))
  const box = (await p.locator('.sidebar .channel-list').boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.waitForTimeout(300)
  release()
  await expect.poll(() => listed(p)).toEqual(sorted('Busy one', 'Waiting one', 'Unread one', 'Going quiet', 'Open one', JOINS.desktop, JOINS.phone))
  expect(await older(p)).toBe('2 older')
  await p.context().close()
}, 90_000)

test.skipIf(!stills)('stills: the channel list with threads in every state', async () => {
  await reset()
  for (const [size, theme] of [['desktop', 'vocorum'], ['desktop', 'dark'], ['phone', 'vocorum'], ['phone', 'dark']] as const) {
    const p = size === 'desktop' ? await f.page({ width: 1600, height: 1000 }, { theme }) : await f.page('phone', { theme }, { touch: true, ios: true })
    await f.go(p, `#/c/${t['Open one']!.id}`)
    if (size === 'phone') {
      await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
      await p.locator('.sidebar.open').waitFor()
    }
    await expect.poll(() => listed(p)).toContain('Busy one')
    await p.waitForTimeout(600)
    await still(p, `13-list-009-${size}-${theme}`, p.locator('.sidebar .channel.older').last())
    await p.context().close()
  }
}, 120_000)
