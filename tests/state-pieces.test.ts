// A state read in pieces (src/state-pieces.ts): the app says what it holds, the hub names of that only what is in the
// state it has just authorised, and what the app puts together is that state, field for field.
import { expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { Hub } from '../src/hub.ts'
import { StateCheckpoints } from '../src/state-checkpoints.ts'
import { MAX_TAGS, TAG, asTags, stepFor } from '../src/state-pieces.ts'
import { StateReader, type Held, type Keep } from '../web/src/state-reader.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

type State = Record<string, any>
const ids = { me: { id: 'me' }, bot: { id: 'bot' }, device: { id: 'phone', name: 'Phone' } }
/** What a device keeps, as kept-answer.ts does: a copy, so nothing is shared with the page. */
const shelf = () => {
  const box: { held?: Held } = {}
  const keep: Keep = {
    read: async () => box.held && { whose: box.held.whose, steps: box.held.steps, order: box.held.pieces.map(({ key, print }) => [key, print] as [string, string]), values: Promise.resolve(box.held.pieces.map(({ value }) => value)) },
    write: (held) => { box.held = structuredClone(held) },
  }
  return { box, keep }
}
/** A hub that answers `state()` and counts what goes over the line. */
const line = (state: () => State, hub = { now: new StateCheckpoints() }, user = 'me') => {
  const asks: string[] = [], sizes: number[] = []
  const fetch = async (since: string) => {
    asks.push(since)
    const { device, ...rest } = state()
    if (hub.now.lost(since, user, device.id)) return { checkpoint: { v: 3, lost: true } } as never
    const text = hub.now.replyPieces(structuredClone(rest), { device }, user, device.id, since)
    sizes.push(text.length)
    return JSON.parse(text)
  }
  return { hub, asks, sizes, fetch }
}
const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: String(1_585_000_000_000_000_000n + BigInt(from + i) * 4_194_304_123n), type: 11, name: `Thread ${from + i}`, parent_id: 'one', permissions: '1024', last_message: { content: `Message of ${from + i}` } }))

test('a few hundred random changes, starts, returns and restarts of the hub: what the app puts together is the state itself', async () => {
  let seed = 7
  const pick = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n
  const state: State = { ...ids, channels: rows(40, 100_000), threads: rows(900), users: rows(12, 200_000), read: Object.fromEntries(rows(900).map((r) => [r.id, r.id])), favourites: [] as string[], output: {}, commands: rows(20, 300_000), history: 1 }
  const { box, keep } = shelf(), { hub, asks, fetch } = line(() => state)
  let reader = new StateReader(keep), next = 1_000
  for (let step = 0; step < 400; step++) {
    const list = state[['threads', 'threads', 'channels', 'users'][pick(4)]!] as Array<{ id: string; name: string; permissions: string }>
    switch (pick(9)) {
      case 0: if (list.length) list[pick(list.length)]!.name = `Renamed ${step}`; break
      case 1: if (list.length) list[pick(list.length)]!.permissions = String(step); break
      case 2: list.splice(pick(list.length + 1), 0, ...rows(1 + pick(3), next += 5)); break
      case 3: list.splice(pick(list.length + 1), pick(4)); break
      case 4: if (list.length > 1) list.unshift(list.splice(pick(list.length), 1)[0]!); break
      case 5: state.read[Object.keys(state.read)[pick(900)] ?? 'x'] = String(step); break
      case 6: delete state.read[Object.keys(state.read)[pick(900)] ?? 'x']; break
      case 7: state.output = pick(2) ? Object.fromEntries(rows(pick(9), 400_000).map((r) => [r.id, true])) : {}; break
      case 8: if (pick(6) === 0) list.length = 0; else state.history = step; break
    }
    if (pick(5) === 0) reader = new StateReader(keep)
    if (pick(12) === 0) hub.now = new StateCheckpoints()
    const told: State = await reader.read(true, fetch)
    expect(told).toEqual(state)
    for (const key of ['channels', 'threads', 'users']) expect(told[key].map((r: any) => r.id), key).toEqual(state[key].map((r: any) => r.id))
    expect(Object.keys(told.read)).toEqual(Object.keys(state.read))
    expect(box.held!.name).toMatch(/^[\w-]{43}$/)
  }
  // Everything was asked for once, at the very first.
  expect(asks.filter((since) => since === 'v3')).toHaveLength(1)
}, 60_000)

test('a start after the hub was started anew brings the piece of the row that changed, not the list; so does a return', async () => {
  const threads = rows(5_000), state = { ...ids, threads, read: Object.fromEntries(threads.map((r) => [r.id, r.id])) }
  const { keep } = shelf(), { hub, asks, sizes, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  threads[2_345]!.name = 'Renamed'
  hub.now = new StateCheckpoints()
  const reader = new StateReader(keep)
  expect((await reader.read(false, fetch)).threads).toEqual(threads)
  expect(sizes[1]).toBeLessThan(sizes[0]! / 40)
  state.read[threads[17]!.id] = 'later'
  expect((await reader.read(true, fetch)).read).toEqual(state.read)
  expect(asks[2]).toMatch(/^v3-[\w-]{43}$/)
  expect(sizes[2]).toBeLessThan(sizes[0]! / 40)
  // The order alone.
  threads.unshift(threads.pop()!)
  expect((await reader.read(true, fetch)).threads!.map((r) => r.id)).toEqual(threads.map((r) => r.id))
  expect(sizes[3]).toBeLessThan(sizes[0]! / 40)
})

test('20,000 threads: what a start sends stays within one header', async () => {
  const threads = rows(20_000), state = { ...ids, threads, channels: rows(500, 50_000), read: Object.fromEntries(threads.map((r) => [r.id, r.id])) }
  const { keep } = shelf(), { asks, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  threads[9]!.name = 'Renamed'
  expect((await new StateReader(keep).read(false, fetch)).threads).toEqual(threads)
  expect(asks).toHaveLength(2)
  expect(asks[1]!.length).toBeLessThanOrEqual(8 + TAG * MAX_TAGS)
  expect(asks[1]!.length).toBeGreaterThan(1_000)
})

test.each(['missing', 'of another list', 'not rows', 'with another print', 'twice'])('a kept piece that is %s: everything is asked for', async (what) => {
  const state = { ...ids, threads: rows(300), channels: rows(60, 5_000) }
  const { box, keep } = shelf(), { asks, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  const pieces = box.held!.pieces, at = pieces.findIndex((p) => p.key === 'threads') + 3
  if (what === 'missing') keep.read = async () => ({ whose: ids as never, steps: box.held!.steps, order: pieces.map(({ key, print }) => [key, print]), values: Promise.resolve(undefined) })
  else if (what === 'of another list') pieces[at] = { ...pieces[at]!, key: 'channels' }
  else if (what === 'not rows') pieces[at] = { ...pieces[at]!, value: { id: '1' } }
  else if (what === 'with another print') pieces[at] = { ...pieces[at]!, print: `${pieces[at]!.print.slice(0, TAG)}${'x'.repeat(14)}` }
  else pieces[at] = { ...pieces[at]!, value: pieces[at + 1]!.value }
  expect((await new StateReader(keep).read(false, fetch)).threads).toEqual(state.threads)
  expect(asks.map((since) => since.slice(0, 3))).toEqual(['v3', 'v3.', 'v3'])
})

test.each(['another person', 'another device', 'another hub'])('what was kept of %s is not used', async (what) => {
  const state = { ...ids, threads: rows(100) }
  const { box, keep } = shelf()
  await new StateReader(keep).read(false, line(() => state).fetch)
  const now = { ...state, ...(what === 'another person' ? { me: { id: 'robin' } } : what === 'another device' ? { device: { id: 'laptop', name: 'Laptop' } } : { bot: { id: 'other' } }) }
  const { asks, fetch } = line(() => now)
  expect(await new StateReader(keep).read(false, fetch)).toEqual(now)
  expect(asks.at(-1)).toBe('v3')
  expect(box.held!.whose).toEqual({ me: now.me, bot: now.bot, device: now.device })
})

test('a list that crosses the border and comes back is cut anew once, not at each thread', async () => {
  const threads = rows(1_530), state = { ...ids, threads }
  const { box, keep } = shelf(), { sizes, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  expect(box.held!.steps).toBe('0000')
  for (const n of [1_540, 1_529, 1_541, 1_300, 1_550]) {
    if (n > threads.length) threads.push(...rows(n - threads.length, 20_000 + n)); else threads.length = n
    expect((await new StateReader(keep).read(false, fetch)).threads).toEqual(threads)
    expect(box.held!.steps).toBe('0100')
  }
  expect(sizes.slice(1).filter((size) => size > sizes[0]! / 2)).toHaveLength(1)
  expect([stepFor(780, 1), stepFor(760, 1), stepFor(20_000, 0), stepFor(10, 0)]).toEqual([1, 0, 4, 0])
})

test('a new message brings the row of its chat and its read mark, not those around them; only the newest are pieces by themselves', async () => {
  const at = (hoursAgo: number) => String((BigInt(Date.now() - hoursAgo * 3600_000) - 1_420_070_400_000n) << 22n)
  const threads = rows(5_000).map((row, i) => ({ ...row, topic: `What thread ${i} is about`, last_message_id: at(i % 50 ? 24 * 30 + i : i / 100) }))
  const state = { ...ids, threads, read: Object.fromEntries(threads.map((r) => [r.id, r.last_message_id])) }
  const { box, keep } = shelf(), { hub, asks, sizes, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  const alone = (key: string) => box.held!.pieces.filter((p) => p.key === key && (Array.isArray(p.value) ? p.value.length : Object.keys(p.value as object).length) === 1).length
  expect(alone('threads')).toBeGreaterThanOrEqual(100)
  for (const i of [50, 2_500]) {
    threads[i] = { ...threads[i]!, last_message_id: at(0) }
    state.read[threads[i]!.id] = threads[i]!.last_message_id
  }
  hub.now = new StateCheckpoints()
  expect(await new StateReader(keep).read(false, fetch)).toEqual(state)
  expect(sizes[1]).toBeLessThan(4_500)
  // All of them written in today: a device cannot name each by itself.
  for (const [i, row] of threads.entries()) threads[i] = { ...row, last_message_id: at(i / 1_000) }
  expect((await new StateReader(keep).read(false, fetch)).threads).toEqual(threads)
  expect((await new StateReader(keep).read(false, fetch)).threads).toEqual(threads)
  expect(asks[3]!.length).toBeLessThanOrEqual(8 + TAG * MAX_TAGS)
  expect(sizes[3]).toBeLessThan(sizes[0]! / 20)
})

test.each([800, 1_530, 5_000, 12_000])('of %i threads a device can name all it holds, however many were written in lately', (n) => {
  const at = (hoursAgo: number) => String((BigInt(Date.now() - hoursAgo * 3600_000) - 1_420_070_400_000n) << 22n)
  for (const lately of [20, 60, 90, 100, 101, 150, 199, 200, 201, 400]) {
    const every = Math.floor(n / lately), last = (i: number) => at(i % every ? 24 * 30 : 1)
    const threads = rows(n).map((row, i) => ({ ...row, last_message_id: last(i) })), channels = rows(90, 100_000).map((row, i) => ({ ...row, last_message_id: at(i % 2 ? 1 : 24 * 30) }))
    const state = { ...ids, threads, channels, users: rows(1_500, 200_000), read: Object.fromEntries([...channels, ...threads].map((r) => [r.id, r.last_message_id])) }
    const { checkpoint } = JSON.parse(new StateCheckpoints().replyPieces(state, {}, 'me', 'phone', 'v3')) as { checkpoint: { pieces: Record<string, unknown[]> } }
    expect(Object.values(checkpoint.pieces).flat().length, `${lately} lately`).toBeLessThanOrEqual(MAX_TAGS)
  }
})

test.each([431, 400])('a header refused on the way (%i): everything, once, without it; so too on a return', async (status) => {
  const state = { ...ids, threads: rows(300) }
  const { keep } = shelf(), { hub, asks, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  asks.length = 0
  const narrow = (since: string) => { if (since.length < 60) return fetch(since); asks.push(since); return Promise.reject(Object.assign(new Error('refused'), { status })) }
  const reader = new StateReader(keep)
  expect((await reader.read(false, narrow)).threads).toEqual(state.threads)
  hub.now = new StateCheckpoints()
  expect((await reader.read(true, narrow)).threads).toEqual(state.threads)
  expect(asks.map((since) => since.slice(0, 3))).toEqual(['v3.', 'v3', 'v3-', 'v3.', 'v3'])
  // Not reached is not refused: it is asked for again as any start is.
  await expect(new StateReader(keep).read(false, () => Promise.reject(Object.assign(new Error('gone'), { status: 0 })))).rejects.toThrow('gone')
})

test('a line that is dropped at so long a header, with no word of why: the third try goes without it', async () => {
  const state = { ...ids, threads: rows(300) }
  const { keep } = shelf(), { asks, fetch } = line(() => state)
  await new StateReader(keep).read(false, fetch)
  asks.length = 0
  const cut = (since: string) => { if (since.length < 60) return fetch(since); asks.push(since); return Promise.reject(Object.assign(new Error('no answer'), { status: 0 })) }
  const reader = new StateReader(keep)
  for (let n = 0; n < 2; n++) await expect(reader.read(false, cut)).rejects.toThrow('no answer')
  expect((await reader.read(false, cut)).threads).toEqual(state.threads)
  expect(asks.map((since) => since.slice(0, 3))).toEqual(['v3.', 'v3.', 'v3'])
})

test('the longest header goes through beside a full cookie and what else the app sends', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub), since = asTags('0000', Array.from({ length: MAX_TAGS }, (_, i) => String(i).padStart(TAG, 'x')))
    expect(since.length).toBeLessThanOrEqual(7_208)
    const headers = { 'x-vocorum-state': since, cookie: `${owner.cookie}; other=${'c'.repeat(4_000)}`, 'user-agent': 'M'.repeat(300), 'x-vocorum-input': 'i'.repeat(80), referer: `https://hub.example.test/#/c/${'1'.repeat(60)}`, 'accept-language': 'en-GB,en;q=0.9' }
    const state = await owner.json('/client/state', { headers })
    expect(state.checkpoint.v).toBe(3)
    // Tags it does not know are not spoken of.
    expect(JSON.stringify(state)).not.toContain('xxxxxxx1')
  } finally { await t.cleanup() }
}, 60_000)

test('the name of an answer is known to the device that got it alone', () => {
  const hub = new StateCheckpoints(), threads = rows(100)
  const { checkpoint } = JSON.parse(hub.replyPieces({ ...ids, threads }, {}, 'me', 'phone', 'v3'))
  expect(hub.lost(`v3-${checkpoint.name}`, 'me', 'phone')).toBe(false)
  expect(hub.lost(`v3-${checkpoint.name}`, 'me', 'laptop')).toBe(true)
  expect(hub.lost(`v3-${checkpoint.name}`, 'robin', 'phone')).toBe(true)
  // A hundred devices awake do not push it out; newer answers to this one do.
  for (let i = 0; i < 100; i++) hub.replyPieces({ ...ids, threads: rows(20, i * 100) }, {}, 'me', `other ${i}`, 'v3')
  expect(hub.lost(`v3-${checkpoint.name}`, 'me', 'phone')).toBe(false)
  for (let i = 0; i < 4; i++) hub.replyPieces({ ...ids, threads: rows(20, i * 100) }, {}, 'me', 'phone', 'v3')
  expect(hub.lost(`v3-${checkpoint.name}`, 'me', 'phone')).toBe(true)
})

test('a hub that stops in order leaves the names of its answers to the next: a device that comes back is answered at once', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const phone = await pairedDevice(t.hub), laptop = await pairedDevice(t.hub), { port } = t.hub
    const ask = (device: typeof phone, since: string) => device.json('/client/state', { headers: { 'x-vocorum-state': since } })
    const { name } = (await ask(phone, 'v3')).checkpoint
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port })
    await t.hub.start()
    for (const device of [phone, laptop]) (device as unknown as { hub: Hub }).hub = t.hub
    expect((await ask(laptop, `v3-${name}`)).checkpoint).toEqual({ v: 3, lost: true })
    const back = await ask(phone, `v3-${name}`)
    expect(back.checkpoint).toMatchObject({ v: 3, pieces: expect.anything() })
    // What it holds is named by its place, not sent again.
    expect(back.checkpoint.pieces.channels).toEqual([expect.any(Number)])
  } finally { await t.cleanup() }
}, 60_000)

test('the model found for a thread is left to the next hub; one that is still looked for is looked for again there', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    type Inner = { older: Map<string, unknown>; summaries: Map<string, unknown> }
    const sessions = t.hub.sessions, inner = sessions as unknown as Inner, model = { id: 'model-a', provider: 'maker' }
    for (const id of ['1', '2']) inner.summaries.set(id, { id })
    inner.older = new Map<string, unknown>([['1', model], ['2', null], ['3', model]])
    const left = JSON.parse(JSON.stringify(sessions.leave())) as ReturnType<typeof sessions.leave>
    sessions.hold({ ...left, summaries: [] })
    expect([...inner.older]).toEqual([['1', model]])
  } finally { await t.cleanup() }
}, 60_000)

test('a right taken while the app was closed: the chat is in no list, and in no piece kept afterwards; a role that changes permissions alone is told', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub), guild = `/client/guilds/${t.config.guildId}`
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const memberId = invite.user.id as string, login = 'robin@example.test'
    await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const secret = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'secret-plans' } })
    for (let i = 0; i < 30; i++) await owner.json(`${guild}/channels`, { method: 'POST', json: { name: `room-${i}` } })
    const { box, keep } = shelf(), asks: string[] = []
    const fetch = (since: string) => { asks.push(since); return member.json('/client/state', { headers: { 'x-vocorum-state': since } }) }
    const before = await new StateReader(keep).read(false, fetch)
    expect(before.channels.map((c) => c.id)).toContain(secret.id)
    expect(JSON.stringify(box.held)).toContain('secret-plans')
    await owner.json(`/client/channels/${secret.id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    const after = await new StateReader(keep).read(false, fetch)
    expect(after.channels.map((c) => c.id)).not.toContain(secret.id)
    expect(JSON.stringify(after)).not.toContain('secret-plans')
    expect(JSON.stringify(box.held)).not.toContain('secret-plans')
    // As someone who holds nothing is told.
    const whole = await member.json('/client/state')
    expect({ ...after, history: 0, presence: 0 }).toEqual({ ...whole, history: 0, presence: 0 })
    const room = after.channels.find((c) => c.name === 'room-3')!
    await owner.json(`/client/channels/${room.id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.SEND_MESSAGES) } })
    const less = await new StateReader(keep).read(false, fetch), told = less.channels.find((c) => c.id === room.id)!
    expect(BigInt(told.permissions!) & P.SEND_MESSAGES).toBe(0n)
    expect(asks.map((since) => since.slice(0, 3))).toEqual(['v3', 'v3.', 'v3.'])
  } finally { await t.cleanup() }
}, 60_000)
