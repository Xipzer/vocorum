// Whoever has read a chat to its last message and leaves it less than a screen above its end has caught up: next time
// it opens as one left at the very end does, at what is new, or at the newest where all of that fits. A place further
// up is kept, and Back to a chat in which nothing came shows it as he left it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { listedThread } from './helpers.ts'

let f: Fold
let n = 0
let elsewhere: ThreadChannel
let away = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  away = (await elsewhere.send('Elsewhere.')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = {
  phone: () => f.page('phone', {}, { touch: true, ios: true }),
  tablet: () => f.page({ width: 1024, height: 768 }, {}, { touch: true, ios: true }),
  desktop: () => f.page('desktop'),
}
type Size = keyof typeof SIZES
const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const post = async (th: ThreadChannel, label: string, count: number) => {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push((await th.send(`${label} ${i}\nThe second line of ${label} ${i}.`)).id)
  return ids
}
const read = async (id: string) => (await f.hub.store.readState(f.owner))[id]
const go = (p: Page, id: string) => p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
const fromEnd = (p: Page) => pane(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
const up = async (p: Page, px: number) => {
  await pane(p).evaluate((el, px) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -px, bubbles: true })); el.scrollTop -= px }, px)
  await p.waitForTimeout(400)
  expect(Math.abs(await fromEnd(p) - px)).toBeLessThanOrEqual(3)
}
// How far a message's top stands under the bar's room at the list's top, and the New messages line's end from the top.
const off = (p: Page, id: string) => pane(p).evaluate((el, id) => {
  const top = el.getBoundingClientRect().top, row = el.querySelector(`#m-${id}`), line = el.querySelector('.new-divider')
  const room = parseFloat(getComputedStyle(el.parentElement!.querySelector<HTMLElement>(':scope > .jump-dock.top')!).getPropertyValue('--new-bar-height'))
  return { row: row ? Math.round(row.getBoundingClientRect().top - top - room) : null, line: line ? Math.round(line.getBoundingClientRect().bottom - top) : null }
}, id)

// A thread read to its end in this window.
async function opened(p: Page, last?: string, count = 30) {
  const th = await f.demo.kimaki.threads.create({ name: `Caught up ${++n}` })
  const before = await post(th, 'Before', count)
  if (last) before.push((await th.send(last)).id)
  await go(p, th.id)
  await pane(p).locator(`#m-${before.at(-1)}`).waitFor()
  await expect.poll(() => read(th.id), { timeout: 15_000 }).toBe(before.at(-1))
  await p.waitForTimeout(300)
  return { th, before, last: before.at(-1)! }
}
const leave = async (p: Page) => { await go(p, elsewhere.id); await pane(p).locator(`#m-${away}`).waitFor() }
const start = async (size: Size) => {
  const p = await SIZES[size]()
  await f.go(p, `#/c/${elsewhere.id}`)
  await pane(p).locator(`#m-${away}`).waitFor()
  return p
}
const atRead = async (p: Page, last: string) => {
  await expect.poll(async () => (await off(p, last)).row).toBe(0)
  await p.waitForTimeout(800)
  const at = await off(p, last)
  expect(at.row).toBe(0)
  expect(at.line).toBeGreaterThan(0)
}

for (const size of Object.keys(SIZES) as Size[]) {
  test.skipIf(!behaviour)(`${size}: left a little short of the end, he goes on from what he read last`, async () => {
    const p = await start(size)
    try {
      const { th, last } = await opened(p)
      await up(p, 250)
      await leave(p)
      await post(th, 'Away', 30)
      await go(p, th.id)
      await atRead(p, last)
      expect(await read(th.id)).toBe(last)
      // What is new and fits, and nothing new at all: the newest.
      for (const count of [2, 0]) {
        const { th, last } = await opened(p)
        await up(p, 250)
        await leave(p)
        const newest = (await post(th, 'Away', count)).at(-1) ?? last
        await go(p, th.id)
        await pane(p).locator(`#m-${newest}`).waitFor()
        await expect.poll(() => fromEnd(p), { message: `${count} new` }).toBeLessThanOrEqual(3)
      }
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${size}: one that came under his view as he left is new to him; a place further up is his`, async () => {
    const p = await start(size)
    try {
      const { th, last } = await opened(p)
      await up(p, 250)
      const came = (await post(th, 'Under his view', 1))[0]!
      await pane(p).locator(`#m-${came}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(300)
      expect(await read(th.id)).toBe(last)
      await leave(p)
      await post(th, 'Away', 30)
      await go(p, th.id)
      await atRead(p, last)

      const far = await opened(p, undefined, 60)
      await up(p, 1200)
      const at = far.before.at(-25)!, was = (await off(p, at)).row
      await leave(p)
      await post(far.th, 'Away', 5)
      await go(p, far.th.id)
      await pane(p).locator(`#m-${at}`).waitFor()
      await p.waitForTimeout(600)
      expect(Math.abs((await off(p, at)).row! - was!)).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 120_000)
}

test.skipIf(!behaviour)('phone: to the list a little short of the end and in again: from what he read last, or at the newest', async () => {
  const p = await start('phone')
  const toList = async () => {
    await p.locator('.chat-header .menu').tap()
    await expect.poll(() => p.locator('.app > .chat[data-covered]').count()).toBe(1)
  }
  try {
    for (const count of [30, 0]) {
      await toList()
      const { th, last } = await opened(p)
      const name = `Caught up ${n}`
      await up(p, 250)
      await toList()
      const newest = (await post(th, 'Away', count)).at(-1) ?? last
      await pane(p).locator(`#m-${newest}`).waitFor({ state: 'attached' })
      await (await listedThread(p, name)).tap()
      if (count) await atRead(p, last)
      else await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
    }
  } finally { await p.context().close() }
}, 120_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: Back to a chat in which nothing came shows it as he left it, and at what is new where something did`, async () => {
  const p = await start(size)
  try {
    const other = await f.demo.kimaki.threads.create({ name: 'Opened from there' }), here = (await other.send('Here.')).id
    for (const count of [0, 30]) {
      const { th, before, last } = await opened(p)
      await up(p, 250)
      const at = before.at(-4)!, was = (await off(p, at)).row
      await go(p, other.id)
      await pane(p).locator(`#m-${here}`).waitFor()
      await post(th, 'Away', count)
      if (size === 'phone') await p.locator('.chat-header .menu').tap()
      else await p.goBack()
      await pane(p).locator(`#m-${last}`).waitFor()
      if (count) await atRead(p, last)
      else {
        await p.waitForTimeout(800)
        expect((await off(p, at)).row).toBe(was)
      }
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: a last message longer than the screen: what is new begins in the upper half', async () => {
  const p = await start('phone')
  try {
    const { th, last } = await opened(p, Array.from({ length: 60 }, (_, i) => `Line ${i} of a long answer`).join('\n'))
    await leave(p)
    await post(th, 'Away', 30)
    await go(p, th.id)
    await expect.poll(async () => (await off(p, last)).line ?? 1e6).toBeLessThanOrEqual(Math.ceil(await pane(p).evaluate((el) => el.clientHeight / 2)) + 1)
    expect((await off(p, last)).line).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)
