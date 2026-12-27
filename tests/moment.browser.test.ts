// The name of the other thread, on what an agent of it wrote here, opens that thread where it stood as this was written: at the
// message nearest to that time, lit as any jump lights its own, or at the newest where that is it. Back brings him to the
// line he came from, folded or open as he left it, at its height. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { isMoment, momentAt, momentOf, nearestTo } from '../web/src/moment.ts'

const MIN = 60_000, start = Date.now() - 5 * 60 * MIN
const idAt = (ms: number, n = 7) => String((BigInt(Math.round(ms) - 1420070400000) << 22n) + BigInt(n))
const SIZES = ['phone', 'desktop'] as const
type Size = (typeof SIZES)[number]
let f: Fold, garden = ''
const beds: string[] = []
// Each has a shop of its own: what comes in the one is not new in the other.
const shops: Record<Size, string> = { phone: '', desktop: '' }, told: Record<Size, Record<string, string>> = { phone: {}, desktop: {} }
const check = test.skipIf(!behaviour), timeout = 15_000

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  garden = (await f.demo.website.threads.create({ name: 'Garden pages' })).id
  const authorId = f.hub.options.config.botUserId
  const row = (channelId: string, n: number, minute: number, content: string, more: object = {}) => {
    const ms = start + minute * MIN
    return { id: idAt(ms, n), channelId, authorId, timestamp: new Date(ms), content, ...more }
  }
  const fill = async (id: string, list: Array<ReturnType<typeof row>>) => {
    await f.hub.twin.prisma.message.createMany({ data: list })
    await f.hub.twin.prisma.channel.update({ where: { id }, data: { lastMessageId: list.map((m) => m.id).sort().at(-1)! } })
  }
  const from = {
    embeds: JSON.stringify([{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options: { sourceThreadId: garden } })}` } }]),
    extra: JSON.stringify({ writer: { machine: 'studio', thread: garden } }),
  }
  // A message a minute there, five of them steps; here an order every five minutes, and what the garden's agent wrote between them.
  const there = Array.from({ length: 240 }, (_, i) => row(garden, 7, i, i >= 80 && i < 85 ? `-# ┣ bash _water bed ${i}_` : `Bed ${i} is dug.`))
  beds.push(...there.map((m) => m.id))
  await fill(garden, there)
  for (const [n, size] of SIZES.entries()) {
    const id = shops[size] = (await f.demo.website.threads.create({ name: `Checkout page ${n + 1}` })).id
    const here = Array.from({ length: 58 }, (_, i) => row(id, n, i * 5 + 0.5, `Order ${i} is packed.`))
    for (const [name, minute, words] of [
      ['before', 60.3, 'Which of the plants sell best in winter?\n\nI need the name and the price of each.'],
      ['step', 82.1, 'The beds get their water now.'],
      ['after', 100.8, 'The ferns are potted.\n\nAll twelve of them.'],
      ['whole', 150.2, `<@${f.owner}> which of the two pictures is it?`],
      ['newest', 236.1, 'The ivy is up.\n\nIt climbs well.'],
      ['last', 262, 'Nothing more grows today.\n\nI go on tomorrow.'],
    ] as const) {
      const m = row(id, n, minute, words, from)
      told[size][name] = m.id
      here.push(m)
    }
    // Several taken together, written long before: each says when, and from where.
    const said = (minute: number, words: string, more = '') => `-# **CLI** ${new Date(start + minute * MIN).toISOString().slice(11, 16)}: ${words}\n-# from studio · thread ${garden} · session ses_example${more}`
    const several = row(id, n, 200.6, ['-# » Merged 2 queued messages', said(120, 'The roses are cut.', ' (with rose.png)'), said(170, 'The lawn is mown.'), '-# Merged into one queued message'].join('\n'))
    told[size]['several'] = several.id
    here.push(several)
    await fill(id, here)
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const row = (p: Page, id: string) => pane(p).locator(`#m-${id}`)
const line = (p: Page, id: string) => row(p, id).locator('.message-body > .steps')
const arrow = (p: Page, id: string) => line(p, id).locator('svg').first()
const folded = (p: Page, id: string) => line(p, id).locator('.what').count()
const link = (p: Page, id: string) => row(p, id).locator('.writer-thread').first()
const still = (p: Page) => atRest(p, '.chat-history, .chat-history .message')
const fromEnd = (p: Page) => pane(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
const height = (p: Page, id: string) => link(p, id).evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)).catch(() => null)
const lit = (p: Page) => pane(p).evaluate((el) => {
  const view = el.getBoundingClientRect()
  return [...el.querySelectorAll('.highlight')].map((n) => { const b = n.getBoundingClientRect(); return `${n.id.slice(2)}${b.top >= view.top && b.bottom <= view.bottom ? '' : ' out of view'}` })
})
const wheel = (p: Page, px: number) => pane(p).evaluate((el, px) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true })); el.scrollTop += px }, px)

const open = async (size: Size) => {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true, motion: true } : { motion: true })
  await f.go(p, `#/c/${shops[size]}`)
  await row(p, told[size]['last']!).waitFor()
  await still(p)
  return p
}
/** He scrolls to what was written, and opens its line. */
const reads = async (p: Page, id: string, opens = true) => {
  await expect.poll(async () => {
    const by = await pane(p).evaluate((el, id) => {
      const top = (el.querySelector(`#m-${id}`)?.getBoundingClientRect().top ?? -Infinity) - el.getBoundingClientRect().top
      return top < 120 ? -200 : top > el.clientHeight / 2 && el.scrollHeight - el.clientHeight - el.scrollTop > 3 ? 200 : 0
    }, id)
    if (by) await wheel(p, by)
    return by
  }, { interval: 120, timeout }).toBe(0)
  await link(p, id).waitFor()
  if (opens && await line(p, id).count()) {
    await arrow(p, id).click({ force: true })
    await expect.poll(() => folded(p, id)).toBe(0)
  }
  await still(p)
}
/** He goes there from where he stands. How far down the link stood. */
const follow = async (p: Page, id: string, by = link(p, id)) => {
  const at = (await height(p, id))!
  expect(at).toBeGreaterThan(0)
  expect(at).toBeLessThan(await pane(p).evaluate((el) => el.clientHeight - 30))
  await by.click()
  return at
}
const back = (p: Page, size: Size) => size === 'phone' ? p.locator('.chat-header .menu').tap() : p.goBack()

test('a moment is no message\'s id, and the nearest to it is the earlier of two as near', () => {
  const at = (minute: number) => ({ id: idAt(start + minute * MIN) })
  const list = [at(1), at(3), at(9)], near = (minute: number) => list.indexOf(nearestTo(momentOf(at(minute).id), list)!)
  expect([0, 1, 1.9, 2, 2.1, 5, 7, 20].map(near)).toEqual([0, 0, 0, 0, 1, 1, 2, 2])
  expect(nearestTo(momentOf(at(1).id), [])).toBeUndefined()
  expect(list.some((m) => isMoment(m.id))).toBe(false)
  expect(isMoment(momentOf(at(1).id))).toBe(true)
})

test('one of several was written when the clock last stood at the minute it names', () => {
  const id = (iso: string) => idAt(Date.parse(iso)), near = (clock: string, iso: string) => new Date(Number(BigInt(momentAt(clock, id(iso))) >> 22n) + 1420070400000).toISOString()
  expect(near('14:47', '2026-03-04T14:52:10.000Z')).toBe('2026-03-04T14:47:30.000Z')
  // In that very minute: no later than the message. The day before, over midnight.
  expect(near('14:52', '2026-03-04T14:52:10.000Z')).toBe('2026-03-04T14:52:10.000Z')
  expect(near('23:58', '2026-03-04T00:03:00.000Z')).toBe('2026-03-03T23:58:30.000Z')
  // The clock of another computer goes a little before this one's.
  expect(near('14:53', '2026-03-04T14:52:58.000Z')).toBe('2026-03-04T14:52:58.000Z')
  expect(near('00:00', '2026-03-03T23:59:59.000Z')).toBe('2026-03-03T23:59:59.000Z')
  expect(isMoment(momentAt('14:47', id('2026-03-04T14:52:10.000Z')))).toBe(true)
})

for (const size of SIZES) check(`${size}: the thread opens at the moment the message was written, and Back brings him to the line he came from`, async () => {
  const p = await open(size)
  try {
    // The nearest is the one before, the one after, or a step among others that stand folded. From a folded line or an open one.
    for (const [name, nearest, opens] of [['after', 101, true], ['step', 82, true], ['before', 60, true], ['before', 60, false]] as const) {
      const id = told[size][name]!
      if (!opens) {
        await arrow(p, id).click({ force: true })
        await expect.poll(() => folded(p, id)).toBe(1)
      }
      await reads(p, id, opens)
      expect(await link(p, id).getAttribute('title')).toBe('From Garden pages, at that time')
      const was = await follow(p, id)
      await expect.poll(() => lit(p), { message: name, timeout }).toEqual([beds[nearest]])
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${garden}`)
      await row(p, beds[nearest + 3]!).waitFor()
      expect(await p.getByText('That message is no longer here').count()).toBe(0)
      await still(p)
      await back(p, size)
      await expect.poll(() => height(p, id), { message: `${name}, back`, timeout }).toBe(was)
      await still(p)
      expect(await height(p, id)).toBe(was)
      expect(await folded(p, id)).toBe(opens ? 0 : 1)
    }
  } finally { await p.context().close() }
}, 120_000)

for (const size of SIZES) check(`${size}: of several taken together each opens the thread at its own time, and their line at the last one's`, async () => {
  const p = await open(size), id = told[size]['several']!
  try {
    await reads(p, id, false)
    expect((await line(p, id).innerText()).replace(/\s+/g, ' ').trim()).toBe('Garden pages 2 messages The roses are cut. The lawn is mown.')
    const each = row(p, id).locator('.relayed .writer-thread')
    for (const [by, nearest] of [[link(p, id), 170], [each.nth(0), 120], [each.nth(1), 170]] as const) {
      const was = await follow(p, id, by)
      await expect.poll(() => lit(p), { timeout }).toEqual([beds[nearest]])
      await still(p)
      await back(p, size)
      await expect.poll(() => height(p, id), { timeout }).toBe(was)
      await still(p)
      if (!await folded(p, id)) continue
      await arrow(p, id).click({ force: true })
      await expect.poll(() => each.count()).toBe(2)
      // Its words after its name, without the mark of the bot that took them together.
      expect((await row(p, id).locator('.relayed').innerText()).replace(/\s+/g, ' ').trim()).toMatch(/^Merged 2 queued messages Garden pages \d\d:\d\d: The roses are cut\. Garden pages \d\d:\d\d: The lawn is mown\. Merged into one queued message$/)
      await still(p)
    }
  } finally { await p.context().close() }
}, 120_000)

for (const size of SIZES) check(`${size}: at the newest where that is the moment, and Back to the same line, also with something new under it`, async () => {
  const p = await open(size)
  try {
    // One of the last messages there: lit where it stands. Nothing written there since: as the thread opens by itself.
    for (const [name, nearest, up] of [['newest', 236, 0], ['last', null, 0], ['last', null, 90]] as const) for (const more of [false, true]) {
      const id = told[size][name]!
      await reads(p, id)
      if (up) await wheel(p, -up)
      await still(p)
      const was = await follow(p, id)
      await row(p, beds.at(-1)!).waitFor()
      if (nearest) await expect.poll(() => lit(p), { timeout }).toEqual([beds[nearest]])
      await expect.poll(() => fromEnd(p), { timeout }).toBeLessThanOrEqual(3)
      await still(p)
      if (!nearest) expect(await lit(p)).toEqual([])
      if (more) {
        await f.hub.twin.simulateUserMessage({ channelId: shops[size], userId: f.hub.options.config.botUserId, content: 'One more order is packed.' })
        await p.waitForTimeout(500)
      }
      await back(p, size)
      await expect.poll(() => height(p, id), { message: `${name}, ${up} up, ${more ? 'one more' : 'as it was'}`, timeout }).toBe(was)
      await still(p)
      expect(await height(p, id)).toBe(was)
      if (more) expect(await fromEnd(p)).toBeGreaterThan(20)
      // Folded, for the next.
      await arrow(p, id).click({ force: true })
      await expect.poll(() => folded(p, id)).toBe(1)
      await still(p)
    }
  } finally { await p.context().close() }
}, 120_000)

for (const size of SIZES) check(`${size}: so do the link beside a name, one opened in a window of its own, and one sent on`, async () => {
  const p = await open(size), id = told[size]['whole']!
  try {
    await reads(p, id)
    const address = await link(p, id).evaluate((a) => (a as HTMLAnchorElement).href)
    expect(await row(p, id).locator('.message-head .writer-thread').count()).toBe(1)
    await follow(p, id)
    await expect.poll(() => lit(p), { timeout }).toEqual([beds[150]])
    const other = await p.context().newPage()
    await f.go(other, new URL(address).hash)
    await expect.poll(() => lit(other), { timeout }).toEqual([beds[150]])
    await other.close()
    const sent = await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content: `See ${address}` })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await row(p, sent.id).locator('.channel-chip', { hasText: 'Garden pages' }).click()
    await expect.poll(() => lit(p), { timeout }).toEqual([beds[150]])
  } finally { await p.context().close() }
}, 120_000)

check('a thread that is gone says so, as by its own address', async () => {
  const lost = await f.demo.website.threads.create({ name: 'Old beds' }), p = await f.page('desktop')
  try {
    await lost.delete()
    const said = async (hash: string) => {
      await p.goto('about:blank')
      await f.go(p, hash)
      await p.getByText('Channel unavailable').waitFor()
      return p.locator('.app').innerText()
    }
    const plain = await said(`#/c/${lost.id}`)
    expect(await said(`#/c/${lost.id}/${momentOf(told.desktop['after']!)}`)).toBe(plain)
  } finally { await p.context().close() }
}, 60_000)
