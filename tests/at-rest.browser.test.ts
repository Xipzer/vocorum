// The page at rest: his agents work, he touches nothing, and what he sees changes little. An event that changes nothing
// a part shows does not draw that part, on a hub of a busy owner's size (at-rest-kit.ts). Counts of draws, not times: a
// loaded machine changes the one and not the other.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { mix, openBig, settled, SIZE, tell, type Big, type Told } from './at-rest-kit.ts'

let f: Fold
let card: string
const windows: Record<string, Big> = {}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 0; i < 6; i++) {
    const thread = await (await f.demo.kimaki.send(`Piece of work ${i}`)).startThread({ name: `Card ${i}` })
    await thread.send('Begun.')
    card = thread.id
  }
  windows['a channel with cards'] = await openBig(f, `#/c/${f.demo.kimaki.id}`)
  windows['a chat'] = await openBig(f, `#/c/${f.demo.thread.id}`)
}, 180_000)
afterAll(async () => { if (behaviour) await f.stop() })

const drawn = async (big: Big, events: Told[]) => {
  await settled(big.p)
  const cost = await tell(big.p, events)
  return Object.values(cost.drawn).reduce((a, b) => a + b, 0)
}
const ten = <T,>(make: (i: number) => T) => Array.from({ length: 10 }, (_, i) => make(i))

describe.skipIf(!behaviour).each(['a channel with cards', 'a chat'])('at rest on %s', (name) => {
  test('a thread\'s count and where it is in its life draw no list', async () => {
    const big = windows[name]!, { say } = big
    expect(await drawn(big, ten((i) => say.count(say.thread(i))))).toBe(0)
    expect(await drawn(big, ten((i) => say.thread_update(say.thread(i), { lifecycle: i % 2 ? 'done' : 'live' })))).toBe(0)
  }, 60_000)

  test('a new reading of the services\' memory draws nothing, and one that failed the mark on Machines', async () => {
    const big = windows[name]!, { p, say } = big, mark = p.locator('.machines-button')
    await tell(p, [say.services()])
    expect(await drawn(big, ten(say.services))).toBe(0)
    expect(await mark.textContent()).toBe('1')
    const one = say.services()
    await tell(p, [{ ...one, d: { ...one.d, changed: (one.d['changed'] as Record<string, unknown>[]).slice(0, 1).map((s) => ({ ...s, status: 'failed' })) } }])
    await expect.poll(() => mark.textContent()).toBe('2')
    // As it was, for the next.
    await tell(p, [one])
  }, 60_000)

  test('a message in a chat that is unread already draws nothing', async () => {
    const big = windows[name]!, { p, say } = big
    // The first makes each unread, and is seen.
    await tell(p, ten((i) => say.message(say.thread(i))))
    await expect.poll(() => p.locator(`.sidebar [data-nav="${say.thread(1)['id']}"]`).getAttribute('class')).toContain('unread')
    expect(await drawn(big, ten((i) => say.message(say.thread(i))))).toBe(0)
  }, 60_000)
})

test.skipIf(!behaviour)('a chat read on another device is read here at once, and unread again with its next message', async () => {
  const { p, say } = windows['a chat']!, t = say.thread(2), row = p.locator(`.sidebar [data-nav="${t['id']}"]`)
  const ack = (m: Told) => ({ t: 'MESSAGE_ACK', d: { channel_id: t['id'], message_id: m.d['id'], manual: false } })
  for (let i = 0; i < 3; i++) {
    const m = say.message(t)
    await tell(p, [m])
    expect(await row.getAttribute('class')).toMatch(/\bunread\b/)
    await tell(p, [ack(m)])
    expect(await row.getAttribute('class')).not.toMatch(/\bunread\b/)
  }
}, 60_000)

test.skipIf(!behaviour)('a count draws the card that shows it, and a routine\'s mark its row', async () => {
  const big = windows['a channel with cards']!, { p, say } = big
  const shown = p.locator(`.thread-card[href="#/c/${card}"] .thread-card-count`)
  await expect.poll(() => shown.textContent()).toBe('1 Message')
  // The card and what stands in it.
  expect(await drawn(big, [say.count({ id: card, message_count: 41 })])).toBeLessThan(10)
  await expect.poll(() => shown.textContent()).toBe('42 Messages')
  const row = p.locator(`.sidebar [data-nav="${say.thread(1)['id']}"]`)
  await row.waitFor()
  expect(await row.locator('.channel-routine').count()).toBe(0)
  const mark = row.locator('.channel-routine'), t = say.thread(1)
  await tell(p, [say.thread_update(t, { lifecycle: 'routine' })])
  await mark.waitFor()
  // It says what the thread is: its agent's turns neither take it away nor draw the row for it.
  await tell(p, [say.thread_update(t, { lifecycle: 'live' })])
  expect(await mark.count()).toBe(1)
  await tell(p, [say.thread_update(t, { lifecycle: null })])
  await mark.waitFor({ state: 'detached' })
}, 60_000)

test.skipIf(!behaviour)('a bot that goes on typing in the open chat draws nothing more', async () => {
  const big = windows['a chat']!, { p, say } = big
  await tell(p, [say.typing(f.demo.thread as never)])
  await expect.poll(() => p.locator('.status-line').textContent()).toContain('working')
  expect(await drawn(big, ten(() => say.typing(f.demo.thread as never)))).toBeLessThan(10)
}, 60_000)

test.skipIf(!behaviour)('what waits for him in another chat is counted on the way back to the list, and the app is not drawn for it', async () => {
  const { p, say } = await openBig(f, `#/c/${f.demo.thread.id}`, 'phone')
  const badge = p.locator('.chat-header .back-badge'), was = Number(await badge.textContent({ timeout: 1000 }).catch(() => 0))
  await settled(p)
  // Not the first: until something waits, the mark itself is not there.
  await tell(p, [say.session(say.thread(1), { state: 'waiting' })])
  await expect.poll(() => badge.textContent()).toBe(String(was + 1))
  await settled(p)
  const { drawn } = await tell(p, [2, 3, 4].map((i) => say.session(say.thread(i), { state: 'waiting' })))
  await expect.poll(() => badge.textContent()).toBe(String(was + 4))
  await expect.poll(() => p.title()).toMatch(new RegExp(`^\\(\\d+\\) `))
  // The marks that count him, some fifty parts each time, and not the app with its chat and its lists (two hundred).
  expect(drawn['SESSION_STATE']).toBeLessThan(200)
  await p.context().close()
}, 60_000)

const seen = (p: Big['p'], on: boolean) => p.evaluate((on) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'visible' : 'hidden') })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !on })
  document.dispatchEvent(new Event('visibilitychange'))
}, on)

test.skipIf(!behaviour)('a page nobody sees is not drawn for his agents\' work, and shows it all as he comes back', async () => {
  const big = windows['a chat']!, { p, say } = big
  // Two of his agents' chats that the list shows as read.
  const read = await p.locator('.sidebar [data-nav]:not(.unread)').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-nav')))
  const [one, two] = Array.from({ length: SIZE.busy }, (_, i) => say.thread(i)).filter((t) => read.includes(t['id'] as string))
  const unread = async (t: typeof one) => /\bunread\b/.test((await p.locator(`.sidebar [data-nav="${t!['id']}"]`).getAttribute('class'))!)
  await tell(p, [say.session(one!, { state: 'busy' })])
  await seen(p, false)
  try {
    const title = await p.title()
    expect(await drawn(big, ten((i) => [say.message(one!), say.count(one!), say.session(one!, { lastStep: `Step ${i}` }), say.services()][i % 4]!))).toBe(0)
    expect(await unread(one)).toBe(false)
    // One that asks for him is counted in the tab's title and on the app's icon at once, and what came before it is shown too.
    await tell(p, [say.session(one!, { state: 'waiting', since: new Date().toISOString() })])
    await expect.poll(() => p.title()).not.toBe(title)
    expect(await unread(one)).toBe(true)
    await tell(p, [say.session(one!, { state: 'busy' })])
    await expect.poll(() => p.title()).toBe(title)
    await tell(p, [say.message(two!)])
    expect(await unread(two)).toBe(false)
  } finally { await seen(p, true) }
  expect(await unread(two)).toBe(true)
}, 60_000)

test.skipIf(!behaviour)('what an agent writes is put on the device now and then, a person\'s message and what is deleted at once, and all as the page is left', async () => {
  const big = windows['a chat']!, { p, say } = big, here = { ...say.thread(0), id: f.demo.thread.id, name: 'here' }
  await p.evaluate(() => {
    const w = window as any, put = IDBObjectStore.prototype.put
    w.__puts = 0
    IDBObjectStore.prototype.put = function (...a: [unknown, IDBValidKey?]) { if (this.name === 'pages') w.__puts++; return put.apply(this, a) }
  })
  const puts = () => p.evaluate(() => (window as any).__puts as number)
  const kept = () => p.evaluate((id) => new Promise<string>((done) => {
    const open = indexedDB.open('vocorum-messages')
    open.onsuccess = () => {
      const all = open.result.transaction('pages').objectStore('pages').getAll()
      all.onsuccess = () => { open.result.close(); done(String(all.result.find((e: any) => e.channelId === id)?.messages.at(-1)?.content)) }
    }
  }), here.id)
  const his = say.message(here), m = say.message(here), more = say.message(here), last = say.message(here)
  const edit = (n: number): Told => ({ t: 'MESSAGE_UPDATE', d: { ...m.d, content: `Written ${n}`, edited_timestamp: new Date().toISOString(), delete_revision: 5000 + n } })
  await tell(p, [{ ...his, d: { ...his.d, content: 'From a person', author: { id: '4210', username: 'sam', global_name: 'Sam' } } }])
  await expect.poll(kept, { timeout: 4000 }).toBe('From a person')
  const before = await puts()
  await tell(p, [m])
  for (let i = 1; i <= 8; i++) { await tell(p, [edit(i)]); await p.waitForTimeout(400) }
  await tell(p, [more])
  await p.locator('.message', { hasText: 'Written 8' }).waitFor()
  await p.waitForTimeout(2500)
  expect(await puts()).toBe(before)
  await tell(p, [{ t: 'MESSAGE_DELETE', d: { id: more.d.id, channel_id: here.id } }])
  await expect.poll(kept, { timeout: 4000 }).toBe('Written 8')
  await tell(p, [{ ...last, d: { ...last.d, content: 'The last of it' } }])
  await p.locator('.message', { hasText: 'The last of it' }).waitFor()
  await seen(p, false)
  await expect.poll(kept).toBe('The last of it')
  await seen(p, true)
}, 60_000)

// Each time a timer of the app's runs, by how long it waits.
const timers = () => {
  const w = window as any, ran = (w.__ran = {} as Record<string, number>), later = w.setTimeout, again = w.setInterval
  const counted = (run: any, ms = 0) => typeof run !== 'function' || ms < 50 ? run : (...a: unknown[]) => { ran[ms >= 900 && ms <= 1100 ? 'second' : ms] = (ran[ms >= 900 && ms <= 1100 ? 'second' : ms] ?? 0) + 1; return run(...a) }
  w.setTimeout = (run: any, ms?: number, ...a: unknown[]) => later.call(w, counted(run, ms), ms, ...a)
  w.setInterval = (run: any, ms?: number, ...a: unknown[]) => again.call(w, counted(run, ms), ms, ...a)
}
test.skipIf(!behaviour)('the page wakes by itself no more than it must: with nothing to show, while an agent works in the open chat, and unseen', async () => {
  const big = await openBig(f, `#/c/${f.demo.thread.id}`, 'desktop', { first: timers }), { p, say } = big, here = { ...say.thread(0), id: f.demo.thread.id }
  const wakes = async (seconds: number) => {
    await p.evaluate(() => { for (const k in (window as any).__ran) delete (window as any).__ran[k] })
    await p.waitForTimeout(seconds * 1000)
    return await p.evaluate(() => (window as any).__ran as Record<string, number>)
  }
  const all = (ran: Record<string, number>) => Object.values(ran).reduce((a, b) => a + b, 0)
  let asked = 0
  p.on('request', (r) => { if (/\/messages\?/.test(r.url())) asked++ })
  try {
    // The start is over: what it reads ahead too.
    await p.waitForTimeout(12_000)
    // On a device that has nothing yet that is the last screen of each chat in his lists, one every 250 ms (last-screens.ts):
    // with as many as here two minutes, so that wait is none here.
    await p.evaluate(() => { const w = window as any, later = w.setTimeout; w.setTimeout = (run: any, ms?: number, ...a: unknown[]) => later.call(w, run, ms === 250 ? 1 : ms, ...a); w.__asBefore = () => { w.setTimeout = later } })
    await expect.poll(async () => { const was = asked; await p.waitForTimeout(1500); return asked - was }, { timeout: 60_000 }).toBe(0)
    await p.evaluate(() => (window as any).__asBefore())
    // Is the line to the hub alive (every 5 s), what he did (every 10 s), what the page holds (every 30 s).
    const still = await wakes(10)
    expect(all(still), JSON.stringify(still)).toBeLessThanOrEqual(6)
    await tell(p, [say.typing(here), say.session(here, { state: 'busy', runStartedAt: Date.now() - 60_000, lastStep: 'Reads a file', since: new Date().toISOString() })])
    await p.locator('.working-for').first().waitFor()
    await p.waitForTimeout(1500)
    // The line's own second, and one for all else that ages.
    const works = await wakes(5)
    expect(works['second'] ?? 0, JSON.stringify(works)).toBeLessThanOrEqual(11)
    await seen(p, false)
    await p.waitForTimeout(3500)
    const unseen = await wakes(5)
    expect(unseen['second'] ?? 0, JSON.stringify(unseen)).toBe(0)
    expect(all(unseen), JSON.stringify(unseen)).toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 120_000)
