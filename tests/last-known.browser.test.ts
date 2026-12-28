// What an agent did last, while no hub says what it does now (kept-fleet.ts): each row opens in the colour and the place it
// had, still and without a Stop, and goes over into the hub's word in one step. Before, an app opened without a hub, and any
// start until the hub's second answer, drew every agent as resting, and those listed only for their work were not there.
// Once the app says that there is no hub, one that worked is shown as nobody knows any more (unheard.ts); one that waits for
// him stands as it was. The same for the agents of a computer the hub itself has not heard of for too long.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT, waitFor } from './helpers.ts'

let f: Fold
const ids: string[] = []
const names = ['Harbour lamps', 'Tide tables', 'Paint the boat', 'Mend the nets', 'Old pier']
const LAST = ['busy', 'background', 'waiting', null, null], OLD = ['busy', undefined, 'waiting', undefined, undefined]
const unheard = (marks: typeof LAST | typeof OLD) => marks.map((mark) => (mark === 'busy' || mark === 'background' ? 'unheard' : mark))
const HEARD = /last heard of at \d{1,2}:\d\d( [AP]M)?$/
const feed = () => f.hub.sessions.activity as unknown as { hello: (machine: string) => string; report: (machine: string, told: object) => void; limits: { quiet: number; gone: number } }
let epoch = '', seq = 0
const report = (busy = true) => feed().report('workstation', { epoch, seq: ++seq, threads: [
  ...(busy ? [{ id: ids[0], running: true, workers: false, waiting: false, startedAt: Date.now() - 134_000 }] : []),
  { id: ids[1], running: false, workers: false, waiting: false, background: 2 },
  { id: ids[2], running: false, workers: false, waiting: true },
] })
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const name of names) {
    const thread = await (await f.demo.website.send(name)).startThread({ name })
    await thread.send('Ready')
    ids.push(thread.id)
  }
  await waitFor(() => ids.every((id) => f.hub.sessions.summaryOf(id)))
  epoch = feed().hello('workstation')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const HUB = '**/client/**'
const row = (p: Page, id: string) => p.locator(`.sidebar [data-thread-row][data-nav="${id}"]`)
/** What each row says its agent does; undefined where there is no row. */
const marks = (p: Page) => p.evaluate((ids) => ids.map((id) => document.querySelector(`.sidebar [data-thread-row][data-nav="${id}"]`)?.getAttribute('data-thread-activity')), ids)
const order = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.sidebar [data-nav]')].map((row) => row.getAttribute('data-nav')))
const kept = (p: Page) => p.evaluate(() => localStorage.getItem('lastRead:fleet'))
/** Every state the rows go through from here on, or from the page's next start. */
const follow = async (p: Page, next = false) => {
  const look = (ids: string[]) => {
    const seen: Array<Array<string | null | undefined>> = ((window as unknown as { rows: unknown }).rows = [])
    const look = () => {
      const rows = ids.map((id) => document.querySelector(`.sidebar [data-thread-row][data-nav="${id}"]`))
      const now = rows.map((row) => row?.getAttribute('data-thread-activity'))
      if (rows.some(Boolean) && JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }
  await (next ? p.addInitScript(look, ids) : p.evaluate(look, ids))
}
const went = (p: Page) => p.evaluate(() => (window as unknown as { rows: Array<Array<string | null | undefined>> }).rows)

/** A page that knows what they do. `days`: so much later than their last message, so that a thread is listed for its work alone. */
async function open(size: 'desktop' | 'phone', { days = 0, at = NO_CHAT } = {}) {
  report()
  const p = await f.page(size)
  await p.addInitScript((ms) => { const now = Date.now.bind(Date); Date.now = () => now() + ms }, days * 86_400_000)
  let away = false
  const lines = new Set<{ close: () => unknown }>()
  await p.routeWebSocket('**/client/events', (client) => { if (away) return void client.close(); client.connectToServer(); lines.add(client) })
  await f.go(p, at)
  await row(p, ids[0]!).and(p.locator('[data-thread-activity="busy"]')).waitFor({ state: 'attached' })
  return {
    p,
    lose: async () => { away = true; await p.route(HUB, (r) => r.abort()); for (const line of lines) await line.close() },
    back: async () => { away = false; await p.unroute(HUB) },
  }
}

test.skipIf(!behaviour)('opened with no hub in reach, each row has the colour and the place it had, and says at last that nobody knows', async () => {
  const { p, lose, back } = await open('desktop', { days: 2, at: `#/c/${ids[0]}` })
  try {
    const halo = row(p, ids[0]!).locator('.mark-halo')
    await expect.poll(() => halo.getAttribute('data-visible')).toBe('')
    const before = { marks: await marks(p), order: await order(p) }
    // They are older by now: a run and a question alone list a thread still.
    expect(before.marks).toEqual(OLD)
    await expect.poll(() => kept(p)).not.toBe(null)
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await p.waitForTimeout(1500)
    await lose()
    await follow(p, true)
    await p.reload()
    await p.locator('.offline-notice').first().waitFor({ timeout: 15_000 })
    await expect.poll(() => marks(p)).toEqual(unheard(before.marks as typeof OLD))
    // By way of no other look, and in its place.
    const plain = (all: Array<Array<string | null | undefined>>) => all.map((marks) => marks.map((mark) => mark ?? undefined))
    expect(plain(await went(p))).toEqual([OLD, unheard(OLD)])
    expect(await order(p)).toEqual(before.order)
    // What it did, and when it was last heard of; not that a run goes on, and none is offered to be stopped.
    expect(await row(p, ids[0]!).getAttribute('aria-description')).toMatch(/^was working, last heard of (yesterday at|on) /)
    expect(await p.locator('.status-line .rainbow-words').innerText()).toMatch(/^Was working, last heard of (yesterday at|on) /)
    expect(await halo.count()).toBe(0)
    // With motion reduced its colours stand still.
    expect(await row(p, ids[0]!).locator('.name-rainbow').evaluate((el) => { const s = getComputedStyle(el); return [s.animationName, s.backgroundImage.split('(')[0]] })).toEqual(['none', 'linear-gradient'])
    await row(p, ids[0]!).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mute Thread' }).waitFor()
    expect(await p.getByRole('menuitem', { name: 'Stop the Run' }).count()).toBe(0)
    await p.keyboard.press('Escape')
    await back()
    await halo.and(p.locator('[data-visible=""]')).waitFor({ timeout: 20_000 })
    expect(plain(await went(p))).toEqual([OLD, unheard(OLD), OLD])
  } finally { await p.context().close() }
}, 90_000)

for (const days of [0, 2]) test.skipIf(!behaviour)(`a start with the hub there has no moment without them, and nothing in the list changes its place (${days} days on)`, async () => {
  const { p } = await open('phone', { days })
  try {
    await expect.poll(() => kept(p)).not.toBe(null)
    const stood = await order(p)
    await p.addInitScript((ids) => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = [])
      const look = () => {
        const rows = [...document.querySelectorAll('.sidebar [data-nav]')]
        const now = rows.map((row) => `${row.getAttribute('data-nav')} ${row.getAttribute('data-thread-activity')}`).join('\n')
        if (rows.some((row) => ids.includes(row.getAttribute('data-nav')!)) && seen.at(-1) !== now) seen.push(now)
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, ids)
    const { promise: gate, resolve: answer } = Promise.withResolvers<void>()
    await p.route('**/client/overview', async (r) => { await gate; await r.fallback() })
    await p.reload()
    await row(p, ids[0]!).waitFor({ state: 'attached' })
    expect(await marks(p)).toEqual(days ? OLD : LAST)
    const said = p.waitForResponse('**/client/overview')
    answer()
    await said
    await p.waitForTimeout(500)
    expect(await order(p)).toEqual(stood)
    expect(await p.evaluate(() => (window as unknown as { seen: string[] }).seen.length)).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('it is kept while the app is open, soon after one does something else, and not for what a run says on its way', async () => {
  const { p } = await open('desktop')
  try {
    const states = async () => { const held = JSON.parse((await kept(p)) ?? 'null') as { value: { sessions: Record<string, { state: string }> } } | null; return held && ids.map((id) => held.value.sessions[id]?.state) }
    await expect.poll(states, { timeout: 8000 }).toEqual(['busy', 'idle', 'waiting', undefined, undefined])
    expect((await kept(p))!.length).toBeLessThan(4000)
    await p.evaluate(() => {
      const put = Storage.prototype.setItem
      const w = window as unknown as { writes: number }
      w.writes = 0
      Storage.prototype.setItem = function (key, value) { if (key === 'lastRead:fleet') w.writes++; put.call(this, key, value) }
    })
    report()
    await p.waitForTimeout(4000)
    expect(await p.evaluate(() => (window as unknown as { writes: number }).writes)).toBe(0)
    report(false)
    await expect.poll(async () => (await states())?.[0], { timeout: 8000 }).toBe(undefined)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a line that goes while the app is open: what worked is nobody\'s word any more until it is back, what waits stands as it was', async () => {
  const { p, lose, back } = await open('desktop')
  try {
    const halo = row(p, ids[0]!).locator('.mark-halo')
    await expect.poll(() => halo.getAttribute('data-visible')).toBe('')
    await follow(p)
    await lose()
    await p.locator('.offline-notice').first().waitFor({ timeout: 15_000 })
    await expect.poll(() => marks(p)).toEqual(unheard(LAST))
    expect(await row(p, ids[1]!).getAttribute('aria-description')).toMatch(new RegExp(`^was working in the background, ${HEARD.source}`))
    expect(await row(p, ids[2]!).getAttribute('aria-description')).toBe('needs you')
    await back()
    await halo.and(p.locator('[data-visible=""]')).waitFor({ timeout: 20_000 })
    expect(await went(p)).toEqual([LAST, unheard(LAST), LAST])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a computer the hub has not heard of for too long: its agents say what they did last and when, and are back with its next word', async () => {
  const { p } = await open('desktop', { at: `#/c/${ids[1]}` })
  const { limits } = feed(), had = { ...limits }
  try {
    await follow(p)
    limits.quiet = limits.gone = 500
    report()
    await expect.poll(() => marks(p), { timeout: 15_000 }).toEqual(unheard(LAST))
    expect(await row(p, ids[0]!).getAttribute('aria-description')).toMatch(new RegExp(`^was working, ${HEARD.source}`))
    expect(await row(p, ids[1]!).getAttribute('aria-description')).toMatch(new RegExp(`^was working in the background, ${HEARD.source}`))
    expect(await p.locator('.status-line .rainbow-words').innerText()).toMatch(/^Was working in the background, last heard of at /)
    Object.assign(limits, had)
    epoch = feed().hello('workstation')
    report()
    await expect.poll(() => marks(p), { timeout: 15_000 }).toEqual(LAST)
    // The hub tells of each by itself: each goes over once, and back once.
    const seen = await went(p)
    expect(ids.map((_, i) => seen.map((rows) => rows[i]).filter((mark, n, all) => !n || mark !== all[n - 1]))).toEqual(LAST.map((mark) => (unheard([mark])[0] === mark ? [mark] : [mark, 'unheard', mark])))
  } finally { Object.assign(limits, had); await p.context().close() }
}, 90_000)
