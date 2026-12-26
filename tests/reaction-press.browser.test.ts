// A press on a reaction is seen at once, as Discord's, and a press after it is about what he sees: two quick ones put it
// on and take it off again. Before, each was measured by the hub's last word, so both put it on.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** A message of his with a 👍 of another person, and the hub's answers to a reaction held until `answer`. */
async function scene(answers: 'held' | 'refused' = 'held') {
  const p = await f.page('desktop'), channel = f.demo.website.id
  await f.go(p, `#/c/${channel}`)
  const id = await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Shall we?' }) }).then((r) => r.json()).then((m) => m.id as string), channel)
  const row = p.locator(`#m-${id}`)
  await row.waitFor()
  const said: string[] = [], waiting: Array<() => Promise<void>> = []
  await p.route(`**/messages/${id}/reactions/**`, async (route: Route) => {
    if (route.request().method() === 'GET') return route.continue()
    said.push(`${route.request().method()} ${decodeURIComponent(route.request().url().split('/').at(-1)!)}`)
    if (answers === 'refused') return route.fulfill({ status: 403, json: { message: 'Not here' } })
    await new Promise<void>((done) => waiting.push(async () => { await route.continue(); done() }))
  })
  const pick = async (n: number) => { await row.hover(); await row.locator('.message-actions .quick').nth(n).click() }
  const pills = () => row.locator('.reaction:not(.add)').evaluateAll((all) => all.map((el) => `${el.getAttribute('aria-pressed') === 'true' ? 'mine' : 'theirs'} ${el.querySelector('.num')!.textContent}`))
  const answer = async () => { await expect.poll(() => waiting.length).toBeGreaterThan(0); await waiting.shift()!() }
  const kept = () => f.hub.twin.prisma.reaction.count({ where: { messageId: id } })
  return { p, row, said, pick, pills, answer, kept, waiting }
}
const frames = (p: Page) => p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

test.skipIf(!behaviour)('a reaction is there at once, and a second press takes it off again, whatever the hub has said by then', async () => {
  const s = await scene()
  try {
    await s.pick(0)
    await frames(s.p)
    expect(await s.pills()).toEqual(['mine 1'])
    await s.row.locator('.reaction.me').click()
    await frames(s.p)
    expect(await s.pills()).toEqual([])
    // One at a time, in the order pressed.
    expect(s.said.map((x) => x.split(' ')[0])).toEqual(['PUT'])
    await s.answer()
    await expect.poll(() => s.said.map((x) => x.split(' ')[0])).toEqual(['PUT', 'DELETE'])
    expect(await s.pills()).toEqual([])
    await s.answer()
    await expect.poll(s.kept).toBe(0)
    await s.p.waitForTimeout(300)
    expect([await s.pills(), await s.row.locator('.send-waiting').count()]).toEqual([[], 0])
  } finally { await s.p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('of many quick presses only the first and the last are sent, and the last holds', async () => {
  const s = await scene()
  try {
    for (let n = 0; n < 5; n++) await s.pick(0)
    await frames(s.p)
    expect(await s.pills()).toEqual(['mine 1'])
    await s.answer()
    await s.answer()
    await expect.poll(s.kept).toBe(1)
    await s.p.waitForTimeout(300)
    expect([s.said.map((x) => x.split(' ')[0]), await s.pills(), s.waiting.length]).toEqual([['PUT', 'PUT'], ['mine 1'], 0])
  } finally { await s.p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('one that is answered does not offer to send again another that is still under way', async () => {
  const s = await scene()
  try {
    await s.pick(0)
    await s.pick(1)
    await frames(s.p)
    expect(await s.pills()).toEqual(['mine 1', 'mine 1'])
    await s.answer()
    await expect.poll(s.kept).toBe(1)
    await s.p.waitForTimeout(300)
    expect(await s.row.locator('.send-waiting, .reaction-failed').count()).toBe(0)
    await s.answer()
    await expect.poll(s.kept).toBe(2)
    expect(await s.pills()).toEqual(['mine 1', 'mine 1'])
  } finally { await s.p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a reaction the hub refuses goes again, and offers Retry', async () => {
  const s = await scene('refused')
  try {
    await s.pick(0)
    await s.row.locator('.reaction-failed', { hasText: 'was not added.' }).getByRole('button', { name: 'Retry' }).waitFor()
    // Said there alone, not once more over the message box.
    expect(await s.p.locator('.snackbar').count()).toBe(0)
    expect([await s.pills(), await s.kept()]).toEqual([[], 0])
  } finally { await s.p.context().close() }
}, 45_000)

// Put on where this page did not hear of it (its news and its answer were lost): asked again, the hub has no news to tell.
test.skipIf(!behaviour)('a reaction the hub had already stays on the screen, and the next press takes it off', async () => {
  const s = await scene()
  try {
    const id = (await s.row.getAttribute('id'))!.slice(2)
    await s.pick(0)
    await expect.poll(() => s.said.length).toBe(1)
    await f.hub.twin.prisma.reaction.create({ data: { messageId: id, userId: f.owner, emoji: s.said[0]!.split(' ')[1]! } })
    await s.answer()
    await s.p.waitForTimeout(3500)
    expect([await s.pills(), await s.kept()]).toEqual([['mine 1'], 1])
    await s.row.locator('.reaction.me').click()
    await s.answer()
    await expect.poll(s.kept).toBe(0)
    expect(await s.pills()).toEqual([])
  } finally { await s.p.context().close() }
}, 45_000)
