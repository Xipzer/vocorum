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
