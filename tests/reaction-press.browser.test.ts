// A press on a reaction is seen at once, as Discord's, and a press after it is about what he sees: two quick ones put it
// on and take it off again. Before, each was measured by the hub's last word, so both put it on.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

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
    expect(await s.p.locator('.snackbar').count()).toBe(0)
    await s.answer()
    await expect.poll(s.kept).toBe(2)
    expect(await s.pills()).toEqual(['mine 1', 'mine 1'])
  } finally { await s.p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a reaction the hub refuses goes again, and offers Retry', async () => {
  const s = await scene('refused')
  try {
    await s.pick(0)
    await s.p.locator('.snackbar.bad', { hasText: 'was not added' }).getByRole('button', { name: 'Retry' }).waitFor()
    // Said over the box alone, and nothing under the message.
    expect(await s.row.locator('.error-row, .send-waiting').count()).toBe(0)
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

// It waited a minute, was then called not added, and closing the app dropped it.
test.skipIf(!behaviour)('pressed while the hub is away it stays on, for as long as that takes and through a reload, and goes by itself, once', async () => {
  const p = await f.page('phone', {}, { touch: true }), channel = f.demo.website.id
  try {
    await p.clock.install()
    let away = false
    const asked: string[] = []
    const gap = await hubGap(f, p, false, { answer: (r) => (away ? r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection' }, json: { error: "Can't reach the hub." } }) : r.fallback()) })
    p.on('request', (r) => { if (!away && /\/reactions\//.test(r.url()) && r.method() !== 'GET') asked.push(r.method()) })
    await f.go(p, `#/c/${channel}`)
    const id = await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'The tide tables' }) }).then((r) => r.json()).then((m: { id: string }) => m.id), channel)
    const row = p.locator(`#m-${id}`), mine = () => row.locator('.reaction.me').count()
    await row.waitFor()
    const pages = () => p.evaluate(() => new Promise<number>((done) => { const open = indexedDB.open('vocorum-messages'); open.onsuccess = () => { const all = open.result.transaction('pages').objectStore('pages').getAll(); all.onsuccess = () => { open.result.close(); done(JSON.stringify(all.result).split('The tide tables').length - 1) } } }))
    await expect.poll(async () => { await p.clock.runFor(1000); return pages() }, { timeout: 20_000 }).toBeGreaterThan(0)
    away = true
    await gap.away()
    await row.getByText('The tide tables').dblclick()
    await expect.poll(mine).toBe(1)
    for (let n = 0; n < 4; n++) { await p.clock.fastForward(45_000); await p.waitForTimeout(150) }
    expect([await mine(), await p.locator('.snackbar.bad').count()]).toEqual([1, 0])
    await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await p.reload()
    await row.waitFor()
    await expect.poll(mine).toBe(1)
    expect([await p.locator('.snackbar.bad').count(), asked, await f.hub.twin.prisma.reaction.count({ where: { messageId: id } })]).toEqual([0, [], 0])
    away = false
    await gap.back()
    await expect.poll(async () => { await p.clock.runFor(1000); return f.hub.twin.prisma.reaction.count({ where: { messageId: id } }) }, { timeout: 20_000 }).toBe(1)
    await p.clock.runFor(5000)
    expect([await mine(), asked, await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('outbox:react:')).length)]).toEqual([1, ['PUT'], 0])
  } finally { await p.context().close() }
}, 90_000)

// A window that lay without the hub for hours came back with what he had pressed there, over what he did in another since.
for (const lost of [false, true]) test.skipIf(!behaviour)(`one that waits in a window${lost ? ', its first answer lost,' : ''} goes no more once another window has sent it and he has taken it back there`, async () => {
  const p = await f.page('phone', {}, { touch: true }), channel = f.demo.website.id
  try {
    let away = false
    const gap = await hubGap(f, p, false, { answer: (r) => (away ? r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection' }, json: { error: "Can't reach the hub." } }) : r.fallback()) })
    await f.go(p, `#/c/${channel}`)
    const id = await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'The spare oars' }) }).then((r) => r.json()).then((m: { id: string }) => m.id), channel)
    const at = () => f.hub.twin.prisma.reaction.count({ where: { messageId: id } })
    await p.locator(`#m-${id}`).waitFor()
    away = true
    // Tried while the page still thinks itself connected, or not at all.
    const tried = lost && p.waitForEvent('requestfailed', (r) => r.url().includes('/reactions/'))
    if (lost) await p.route('**/reactions/**', (r) => r.abort())
    else await gap.away()
    await p.locator(`#m-${id}`).getByText('The spare oars').dblclick()
    await expect.poll(() => p.locator(`#m-${id} .reaction.me`).count()).toBe(1)
    if (lost) { await tried; await gap.away(); await p.unroute('**/reactions/**') }
    const other = await p.context().newPage()
    await f.go(other, `#/c/${channel}`)
    await expect.poll(at, { timeout: 15_000 }).toBe(1)
    await other.locator(`#m-${id} .reaction.me`).click()
    await expect.poll(at).toBe(0)
    const put: string[] = []
    p.on('request', (r) => { if (/\/reactions\//.test(r.url()) && r.method() !== 'GET') put.push(r.method()) })
    away = false
    await gap.back()
    await p.waitForTimeout(4000)
    expect([await at(), put, await p.locator(`#m-${id} .reaction.me`).count(), await p.locator('.snackbar.bad').count()]).toEqual([0, [], 0, 0])
  } finally { await p.context().close() }
}, 60_000)
