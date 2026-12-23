// Xipz, 23 Dec 01:26 (R157): "maybe our V spinner should be added to that region, that void that temporarily appears as
// it fetches the prior chat". The V stands in the room that is there already, in the middle of what he sees of it; it
// moves no row, is not seen on a fast answer, and where the page failed the note with Retry stands in its place.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const BEFORE = /\/messages\?.*before=/
const pane = (p: Page) => p.locator('.app > .chat .chat-history')
async function open(name: string, phone: boolean, local: Record<string, string> = {}, more = '') {
  const thread = await f.demo.kimaki.threads.create({ name })
  const ids: string[] = []
  for (let i = 0; i < 130; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill\nWind from the west, the outer gate is open.${more}`)).id)
  const p = await f.page(phone ? 'phone' : 'desktop', local, phone ? { touch: true } : {})
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  let hold: 'no' | 'held' | 'fail' = 'no', late = 0
  const held: Route[] = []
  await p.route(BEFORE, async (r) => {
    if (hold === 'fail') return r.fulfill({ status: 500, json: { message: 'no' } })
    if (hold === 'held') return void held.push(r)
    if (late) await new Promise((d) => setTimeout(d, late))
    await r.continue().catch(() => {})
  })
  hold = 'held'
  await f.go(p, `#/c/${thread.id}`)
  await p.locator(`#m-${ids.at(-1)}`).waitFor()
  await p.waitForTimeout(500)
  return {
    p, ids,
    late: (ms: number) => { hold = 'no'; late = ms },
    free: async () => { hold = 'no'; for (const r of held.splice(0)) await r.continue().catch(() => {}) },
    refuse: async () => { hold = 'fail'; for (const r of held.splice(0)) await r.fulfill({ status: 500, json: { message: 'no' } }).catch(() => {}) },
  }
}
/** Reads up, by his wheel, until `left` px of the list are above him. */
const up = async (p: Page, left = 0) => {
  for (let i = 0; i < 60; i++) {
    const at = await pane(p).evaluate((el, left) => {
      const by = Math.min(400, el.scrollTop - left)
      if (by > 0) { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -by, bubbles: true })); el.scrollTop -= by }
      return el.scrollTop
    }, left)
    if (at <= left + 1) return
    await p.waitForTimeout(30)
  }
}
/** The V as he sees it: where its middle is in the list, and how far from the middle of the room in view. */
const v = (p: Page) => pane(p).evaluate((el) => {
  const mark = el.querySelector<HTMLElement>('.fetching-mark'), view = el.getBoundingClientRect()
  if (!mark || !mark.offsetParent || getComputedStyle(mark).visibility !== 'visible') return null
  const r = mark.getBoundingClientRect(), room = mark.closest('.fetching-room')!.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2 - view.left - el.clientWidth / 2), top: Math.round(r.top - view.top), inside: r.top >= room.top - 8 && r.bottom <= room.bottom + 8, seen: r.bottom > view.top && r.top < view.bottom, turns: getComputedStyle(mark.querySelector('.mark')!).animationName }
})
const y = (p: Page, id: string) => p.locator(`#m-${id}`).evaluate((el) => el.getBoundingClientRect().top)
/** A row he reads: not the oldest, which joins the ones above it as they come (its name and the day over it go). */
const row = (p: Page) => pane(p).evaluate((el) => el.querySelectorAll('[id^="m-"]')[3]!.id.slice(2))
const oldest = (p: Page) => pane(p).evaluate((el) => el.querySelector('[id^="m-"]')!.id.slice(2))

for (const phone of [true, false]) test.skipIf(!behaviour)(`${phone ? 'phone' : 'computer'}: the V stands in the room above the oldest message until the page is there, and moves no row`, async () => {
  const t = await open(`Older ${phone}`, phone), { p } = t
  try {
    // Asked for ahead of him: nothing is drawn for what he does not see.
    expect(await v(p)).toBeNull()
    await up(p)
    await pane(p).locator('.history-skeleton').first().waitFor()
    await expect.poll(() => v(p)).toMatchObject({ x: 0, inside: true, seen: true, turns: 'mark-flip' })
    await up(p)
    const first = await oldest(p), read = await row(p), before = await y(p, read)
    await p.waitForTimeout(400)
    expect(Math.abs(await y(p, read) - before)).toBeLessThanOrEqual(1)
    // In the middle of the list as the room fills it.
    const at = await v(p), high = await pane(p).evaluate((el) => el.clientHeight)
    expect(at!.top + 24).toBeGreaterThan(high * 0.3)
    expect(at!.top + 24).toBeLessThan(high * 0.6)
    await t.free()
    await expect.poll(() => oldest(p)).not.toBe(first)
    expect(Math.abs(await y(p, read) - before)).toBeLessThanOrEqual(1)
    await expect.poll(() => p.locator('.fetching.leaving').count()).toBe(0)
    expect(await v(p)).toBeNull()
  } finally { await p.context().close() }
}, 90_000)

// Seen on a copy of his hub: he read on while the page was on its way, and an answer further down, under what he sees,
// got a line more as the page landed with the message it answers. All he read went up by that line.
test.skipIf(!behaviour)('phone: a row under what he sees that grows as the page lands moves nothing he reads', async () => {
  const t = await open('Grows', true), { p } = t
  try {
    await up(p)
    await pane(p).locator('.history-skeleton').first().waitFor()
    // Down to the first messages, under the outlines.
    await pane(p).evaluate((el) => { const by = el.querySelector('.history-skeleton')!.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 60; el.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true })); el.scrollTop += by })
    await p.waitForTimeout(400)
    // The page was asked for two screens further down: a row just under his view is between that place and this one.
    const under = await pane(p).evaluate((el) => { const foot = el.getBoundingClientRect().bottom; return [...el.querySelectorAll('[id^="m-"]')].find((r) => r.getBoundingClientRect().top > foot)!.id })
    await p.addStyleTag({ content: `.chat-history:not(:has(.history-skeleton)) [id="${under}"] { padding-bottom: 60px !important; }` })
    const first = await oldest(p), read = await row(p), at = await y(p, read)
    await t.free()
    await expect.poll(() => oldest(p)).not.toBe(first)
    expect(await p.evaluate((id) => getComputedStyle(document.getElementById(id)!).paddingBottom, under)).toBe('60px')
    expect(Math.abs(await y(p, read) - at)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a fast answer shows no V', async () => {
  const t = await open('Fast', false), { p } = t
  try {
    await p.evaluate(() => {
      const w = window as unknown as { __v: number }
      w.__v = 0
      const look = () => {
        const mark = document.querySelector<HTMLElement>('.chat-history .fetching-mark')
        if (mark?.offsetParent && getComputedStyle(mark).visibility === 'visible') w.__v++
        requestAnimationFrame(look)
      }
      look()
    })
    t.late(60)
    await t.free()
    const first = await oldest(p)
    await up(p)
    await expect.poll(() => oldest(p)).not.toBe(first)
    expect(await p.evaluate(() => (window as unknown as { __v: number }).__v)).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || engine !== 'chromium')('phone: under a finger the page waits, and the V stands at the edge he has come to', async () => {
  const t = await open('Finger', true, {}, '\nOne\nTwo\nThree\nFour'), { p } = t
  try {
    const cdp = await p.context().newCDPSession(p), box = (await pane(p).boundingBox())!
    const touch = (type: string, y?: number) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: y === undefined ? [] : [{ x: box.x + 200, y }] })
    // His finger is down before he comes near the top, and stays.
    await touch('touchStart', box.y + 120)
    await pane(p).evaluate((el) => { el.scrollTop = 300 })
    for (let i = 1; i <= 60 && await pane(p).evaluate((el) => el.scrollTop) > 14; i++) { await touch('touchMove', box.y + 120 + i * 8); await p.waitForTimeout(16) }
    expect(await pane(p).locator('.history-skeleton').count(), 'nothing is put in under his finger').toBe(0)
    await expect.poll(() => v(p)).toMatchObject({ x: 0, seen: true })
    const first = await oldest(p), at = await y(p, first)
    await p.waitForTimeout(300)
    expect(await y(p, first)).toBe(at)
    await touch('touchEnd')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a page that failed: the note with Retry in its place, no row moved, and Retry reads it', async () => {
  const t = await open('Failed', true), { p } = t
  try {
    await up(p)
    await expect.poll(() => v(p)).toMatchObject({ seen: true })
    const first = await oldest(p), before = await y(p, first)
    await t.refuse()
    const note = pane(p).locator('.fetching-room .error-note')
    await note.waitFor()
    expect(await note.innerText()).toContain("Couldn't load earlier messages.")
    // The gap's own quiet line turns its arrow up: not the note's sign.
    expect(await note.locator('svg').first().evaluate((el) => getComputedStyle(el).transform)).toBe('none')
    expect(await v(p)).toBeNull()
    expect(Math.abs(await y(p, first) - before)).toBeLessThanOrEqual(1)
    t.late(0)
    await note.getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => oldest(p)).not.toBe(first)
    expect(await note.count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('with less motion it stands still, and goes at once', async () => {
  const t = await open('Still', false, { 'reduce-motion': 'on' }), { p } = t
  try {
    await up(p)
    await expect.poll(() => v(p)).toMatchObject({ seen: true, turns: 'none' })
    await t.free()
    await expect.poll(() => v(p)).toBeNull()
    expect(await p.locator('.fetching.leaving').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

// On an iPad the system runs a trackpad's glide, and a position written meanwhile ends it there.
test.skipIf(!behaviour)('iPad: the hub is back while his wheel moves the list: the note goes, and nothing is written, only once it rests', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Glide' })
  let last = ''
  for (let i = 0; i < 90; i++) last = (await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill\nWind from the west\nThe outer gate is open`)).id
  const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true })
  try {
    await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
    const hub = await hubGap(f, p, true)
    await p.route(BEFORE, (r) => r.abort())
    await f.go(p, `#/c/${thread.id}`)
    await pane(p).locator(`#m-${last}`).waitFor()
    await hub.away()
    const box = (await pane(p).boundingBox())!, note = pane(p).locator('.fetching-room .history-edge').getByText("Couldn't load earlier messages. Try again")
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 80 && await pane(p).evaluate((el) => el.scrollTop) > 0; i++) { await p.mouse.wheel(0, -300); await p.waitForTimeout(40) }
    await note.waitFor()
    // Back at the note, a little under the top: the first message he sees is under it.
    await p.waitForTimeout(600)
    await p.mouse.wheel(0, 30)
    await p.waitForTimeout(600)
    await pane(p).evaluate((el) => {
      const w = window as unknown as { __writes: number[] }, own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      w.__writes = []
      Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return own.get!.call(this) }, set(y) { if (y !== own.get!.call(this)) w.__writes.push(performance.now()); own.set!.call(this, y) } })
      for (const name of ['scrollTo', 'scrollBy', 'scroll'] as const) { const was = el[name].bind(el) as (...a: unknown[]) => void; (el as any)[name] = (...a: unknown[]) => { w.__writes.push(performance.now()); was(...a) } }
    })
    const wheel = async (n: number) => { for (let i = 0; i < n; i++) { await p.mouse.wheel(0, i % 2 ? -4 : 4); await p.waitForTimeout(50) } }
    await wheel(3)
    await p.unroute(BEFORE)
    const back = hub.back()
    await wheel(16)
    await back
    await wheel(16)
    expect(await p.evaluate(() => (window as unknown as { __writes: number[] }).__writes.length), 'positions written while it moved').toBe(0)
    expect(await note.count(), 'the note, while it moved').toBe(1)
    const read = await row(p), before = await y(p, read)
    await note.waitFor({ state: 'detached' })
    expect(Math.abs(await y(p, read) - before)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 90_000)
