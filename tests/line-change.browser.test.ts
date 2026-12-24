// The line changes (Wi-Fi to 5G) with questions on their way: they may never be answered, and nothing says so. What
// only reads is asked again once the hub is back in reach; what does something never is.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** What matches stays without an answer for good, until the new line (`back`). */
async function lose(p: Page, what: RegExp) {
  const lost: Route[] = []
  let gone = true
  await p.route(what, (r) => { if (gone) lost.push(r); else return r.fallback() })
  return { asked: () => lost.length, back: () => { gone = false }, end: () => Promise.all(lost.map((r) => r.abort().catch(() => {}))) }
}
const list = (p: Page) => p.locator('.app > .chat .chat-history')
async function open(name: string, n: number) {
  const thread = await f.demo.kimaki.threads.create({ name }), ids: string[] = []
  for (let i = 0; i < n; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill`)).id)
  const p = await f.page('desktop'), hub = await hubGap(f, p)
  return { p, hub, thread, ids, go: async () => { await f.go(p, `#/c/${thread.id}`); await list(p).locator(`#m-${ids.at(-1)}`).waitFor() } }
}

test.skipIf(!behaviour)('a chat opened as the line changes comes on the new one', async () => {
  const t = await open('Harbour book', 5), { p, hub } = t
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.waitForTimeout(500)
    const q = await lose(p, new RegExp(`/channels/${t.thread.id}/messages\\?`))
    await p.evaluate((h) => { location.hash = h }, `#/c/${t.thread.id}`)
    await expect.poll(q.asked).toBeGreaterThan(0)
    await hub.away()
    q.back()
    await hub.back()
    await list(p).locator(`#m-${t.ids.at(-1)}`).waitFor({ timeout: 4000 })
    await q.end()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('older messages asked for as the line changes do not hold up the chat', async () => {
  const t = await open('Tide table', 130), { p, hub } = t
  try {
    const q = await lose(p, /\/messages\?.*before=/)
    await t.go()
    await expect.poll(q.asked).toBeGreaterThan(0)
    await hub.away()
    q.back()
    const missed = (await t.thread.send('Sent meanwhile')).id
    await hub.back()
    await list(p).locator(`#m-${missed}`).waitFor({ timeout: 4000 })
    // And the older ones come as he goes up.
    await list(p).hover()
    await expect.poll(async () => { await p.mouse.wheel(0, -4000); return list(p).locator(`#m-${t.ids[20]}`).count() }, { timeout: 8000, interval: 200 }).toBe(1)
    await q.end()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a search asked as the line changes finds on the new one', async () => {
  const t = await open('Sluice notes', 3), { p, hub } = t
  try {
    await t.thread.send('The osprey is back')
    await f.hub.search.flush()
    await t.go()
    const q = await lose(p, /\/client\/search\?.*osprey/)
    await p.keyboard.press('Control+f')
    await p.getByRole('textbox', { name: /Search/ }).last().fill('osprey')
    await p.keyboard.press('Enter')
    await expect.poll(q.asked).toBeGreaterThan(0)
    await hub.away()
    q.back()
    await hub.back()
    await p.locator('.result', { hasText: 'osprey' }).first().waitFor({ timeout: 4000 })
    await q.end()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what does something is asked once: a reaction whose answer was lost with the line', async () => {
  const t = await open('Buoy list', 3), { p, hub } = t
  try {
    await (await t.thread.messages.fetch(t.ids[1]!)).react('⚓')
    await t.go()
    const pill = list(p).locator(`#m-${t.ids[1]} .reaction`).first()
    await pill.waitFor()
    const asked: string[] = [], held: Route[] = []
    // The hub does it; its answer never comes.
    await p.route(/\/reactions\//, async (r) => {
      if (r.request().method() === 'GET') return r.fallback()
      asked.push(r.request().method())
      await r.fetch()
      held.push(r)
    })
    await pill.click()
    await expect.poll(() => held.length).toBe(1)
    await hub.away(); await hub.back()
    await p.waitForTimeout(3000)
    expect(asked).toHaveLength(1)
    await Promise.all(held.map((r) => r.abort().catch(() => {})))
  } finally { await p.context().close() }
}, 60_000)
