// An update the hub installs by itself restarts it, and for some seconds the app answers nothing. So it waits until nobody has
// touched the app for a minute, and no longer than twenty. The hub's clock stands still here and is set forward by hand.
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, expect, test, vi, type Mock } from 'vitest'
import WebSocket from 'ws'
import { updateSources } from '../src/extensions.ts'
import { PutOff } from '../src/put-off.ts'
import { lastCall } from '../src/setup.ts'
import { apply, waitsForHand } from '../src/updates.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

// The updater is a process of its own. Where a test lets it begin (last look) it runs in this one, on the hub's own folder.
vi.mock('../src/discord/local.ts', async (original) => {
  const real = await original<typeof import('../src/discord/local.ts')>()
  return { ...real, detach: async (paths: Parameters<typeof apply>[0]) => void apply(paths, paths.root).catch(() => {}) }
})

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, guest: TestDevice, pass = ''

let clock = Math.ceil(performance.now())
const forward = (seconds: number) => { clock += seconds * 1000 }

const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
const version = (letter: string) => letter.repeat(40)
let target = version('b'), urgent = false, onlyApp = false
type Inside = { begin(): Promise<void>; again(ms: number): void; ended(): void; handSince: number | null; following: unknown }
const inside = () => t.hub.updates as unknown as Inside
// What a look ends with: the updater is a process of its own, and the next look comes when a test says so.
let begin: Mock<Inside['begin']>, again: Mock<Inside['again']>, begins: Inside['begin']
// What happens while a version is prepared, and which ones went in.
let meanwhile: () => Promise<unknown> = async () => {}
const went: string[] = []

beforeAll(async () => {
  t = await startTestHub()
  Object.assign(t.hub.options.config, { guests: true, updates: 'auto', updatesWhileBusy: true })
  owner = await pairedDevice(t.hub, 'computer')
  const post = (path: string, json: object) => owner.json(path, { method: 'POST', json })
  const channel = (await post(`/client/guilds/${t.config.guildId}/channels`, { name: 'garden', type: 0 })).id
  const thread = (await post(`/client/channels/${channel}/messages/${(await post(`/client/channels/${channel}/messages`, { content: 'The beds are dug.' })).id}/threads`, { name: 'beds' })).id
  const { person } = await post('/client/shares', { new_name: 'Sam', kind: 'thread', ids: [thread], from: 'start', files: false })
  await t.hub.store.setProfile(person.id, { tailscaleLogin: 'sam@example.org' })
  await t.hub.refreshLogins()
  guest = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' })
  await guest.pair(person.code)
  pass = (await post(`/client/people/${person.id}/view`, {})).pass
  updateSources.push({
    runs: () => true, commit: async () => version('a'), urgent: async () => urgent, appOf: async () => (onlyApp ? '/next' : null), ownBackup: true,
    look: async () => ({ current: release(version('a'), 'Old'), source: 'test', target, available: [release(target, 'New')], blocked: null }),
    install: async (_paths, _repo, found, step) => {
      step('restart', 'Switching the hub to it')
      // The hub looks four times a second whether it has begun.
      await new Promise((resolve) => setTimeout(resolve, 300))
      await meanwhile()
      if ((await lastLook()).calls) throw new PutOff()
      went.push(found.target[0]!)
    },
  })
  begins = inside().begin
  begin = vi.spyOn(inside(), 'begin').mockResolvedValue()
  again = vi.spyOn(inside(), 'again').mockReturnValue()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
}, 60_000)
const open: WebSocket[] = []
afterEach(async () => {
  for (const ws of open.splice(0)) ws.terminate()
  await waitFor(() => sockets().length === 0 && inside().following === null)
  inside().handSince = null
  ;[target, urgent, onlyApp, meanwhile] = [version('b'), false, false, async () => {}]
  went.length = 0
  begin.mockResolvedValue()
  // Nor does an update that ended a moment ago stand for the next one.
  fs.rmSync(`${t.paths.root}/update.json`, { force: true })
})
afterAll(async () => {
  vi.restoreAllMocks()
  updateSources.pop()
  await t?.cleanup()
})

const sockets = () => [...(t.hub.events as unknown as { sockets: Map<unknown, { channelId: string | null }> }).sockets.values()]
let chat = 0
/** A window of this device. What it says has reached the hub when say() is done: each time it is in another chat. */
async function window(device: TestDevice, { view }: { view?: string } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events${view ? '?view=1' : ''}`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  open.push(ws)
  const greeted = new Promise((resolve) => ws.once('message', resolve))
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  if (view) ws.send(JSON.stringify({ op: 'view', d: { pass: view } }))
  await greeted
  return {
    async say(d: { hand?: unknown; recording?: boolean; visible?: boolean; front?: boolean; away?: string }) {
      const channel_id = String(++chat)
      ws.send(JSON.stringify({ op: 'focus', d: { channel_id, visible: true, front: true, ...d } }))
      await waitFor(() => sockets().some((c) => c.channelId === channel_id))
    },
    async close() {
      const before = sockets().length
      ws.close()
      await waitFor(() => sockets().length < before)
    },
  }
}
const untouched = (by?: 'recorded') => t.hub.events.untouched(by) / 1000

/** One look of the updater: in how many seconds it looks again, or that it goes in. */
async function look() {
  begin.mockClear()
  again.mockClear()
  await t.hub.updates.check()
  await waitFor(() => begin.mock.calls.length + again.mock.calls.length)
  return begin.mock.calls.length ? 'goes in' : again.mock.calls[0]![0] / 1000
}
/** From look to look, as the updater's own timer brings them: after how many seconds it went in. */
async function goesInAfter(between: (seconds: number) => Promise<unknown> | void) {
  for (let seconds = 0; ;) {
    const next = await look()
    if (next === 'goes in') return seconds
    expect(next).toBeGreaterThan(0)
    forward(next as number)
    seconds += next as number
    await between(seconds)
  }
}

test('the hub knows for how long no hand has been on any window that is open and in view', async () => {
  expect(untouched()).toBe(Infinity)
  const w = await window(owner)
  expect(untouched(), 'a window that has not said anything').toBe(Infinity)
  await w.say({ hand: null })
  expect(untouched(), 'none since its page was opened').toBe(Infinity)
  // It says so every twenty seconds at the most: until then others may have come.
  await w.say({ hand: 0 })
  expect(untouched()).toBe(-20)
  forward(50)
  expect(untouched()).toBe(30)
  await w.say({ hand: 61 })
  expect(untouched(), 'twenty seconds after a hand every other is told at once').toBe(61)

  // Not in view, or behind a locked screen: nobody has it in hand. A recording goes on there.
  for (const nobody of [{ visible: false }, { away: 'locked' }]) {
    await w.say({ hand: 0, ...nobody })
    expect(untouched()).toBe(Infinity)
    await w.say({ hand: 0, recording: true, ...nobody })
    expect([untouched(), untouched('recorded')]).toEqual([-20, -20])
  }
  forward(30)
  await w.say({ hand: 0 })
  expect([untouched(), untouched('recorded')], 'over since then').toEqual([-20, 10])
  // Beside another program it is in view.
  await w.say({ hand: 5, front: false })
  expect(untouched()).toBe(-15)

  // Any person's window counts, and the newest hand.
  const kim = await window((await memberDevice(t.hub, 'kim')).device)
  await w.say({ hand: 100 })
  await kim.say({ hand: 30 })
  expect(untouched()).toBe(30)
  await kim.close()
  expect(untouched()).toBe(100)
  await w.close()
  expect(untouched()).toBe(Infinity)
})

test('a page from before says nothing of hands: its message is one', async () => {
  const w = await window(owner)
  await w.say({})
  expect(untouched()).toBe(0)
  forward(40)
  expect(untouched()).toBe(40)
  await w.say({ visible: false })
  expect(untouched()).toBe(Infinity)
  for (const hand of ['now', {}, true]) {
    await w.say({ hand })
    expect([hand, untouched()]).toEqual([hand, 0])
  }
  await w.say({ hand: -5 })
  expect(untouched()).toBe(-20)
})

test('a guest\'s hand is no hand, neither on his own window nor on the owner\'s view as him', async () => {
  const his = await window(guest), view = await window(owner, { view: pass })
  for (const hand of [{ hand: 0 }, { hand: 0, recording: true }, {}]) for (const w of [his, view]) {
    await w.say(hand)
    expect([untouched(), untouched('recorded')]).toEqual([Infinity, Infinity])
  }
  expect(await look()).toBe('goes in')
})

test('a hand ten seconds ago is waited for until a minute has passed, one of 61 seconds ago is not', async () => {
  const w = await window(owner)
  await w.say({ hand: 10 })
  // Ten seconds in which others may have come and are not told yet, and the minute.
  expect(await goesInAfter(() => {})).toBe(70)
  await w.say({ hand: 61 })
  expect(await look()).toBe('goes in')
  // Put away: at once.
  await w.say({ hand: 0 })
  expect(await look()).toBe(80)
  await w.say({ hand: 0, visible: false })
  expect(await look()).toBe('goes in')
})

test('a hand that stays on holds it up for twenty minutes, however many newer versions come', async () => {
  const w = await window(owner)
  await w.say({ hand: 0 })
  const looks: number[] = []
  const passed = await goesInAfter((seconds) => {
    looks.push(seconds)
    target = version('bcdef'[looks.length % 5]!)
    return w.say({ hand: 0 })
  })
  expect(passed).toBe(20 * 60)
  expect(looks.length, `${looks}`).toBeLessThan(20)
})

test('a recording of ninety seconds holds it up until a minute after its end, in a window nobody sees too', async () => {
  const w = await window(owner)
  for (let at = 0; at < 160; at += 10) {
    // As its page says it: every twenty seconds while it runs.
    if (at < 90 && at % 20 === 0) await w.say({ hand: 0, recording: true, visible: false })
    expect(await look(), `after ${at} s`).not.toBe('goes in')
    forward(10)
  }
  expect(await look()).toBe('goes in')
})

test('the twenty minutes are those of a hand alone: after a call, which ends with one, they begin anew', async () => {
  const w = await window(owner), holding = vi.spyOn(t.hub.voice, 'holding').mockReturnValue(0)
  try {
    await w.say({ hand: 0 })
    expect(await look()).toBe(80)
    forward(15 * 60)
    await w.say({ hand: 0 })
    holding.mockReturnValue(2)
    expect(await look(), 'in a call').toBe(1)
    forward(25 * 60)
    await w.say({ hand: 0 })
    holding.mockReturnValue(0)
    expect(await goesInAfter(() => w.say({ hand: 0 })), 'after it').toBe(20 * 60)
  } finally { holding.mockRestore() }
})

// In minutes: from when to when it is recorded, while a hand is on all along.
test.each([
  ['that was over before gives them nothing more', 10, 15, 20],
  // Told last after 21:20: it may have gone on for twenty seconds, and has its minute.
  ['that is recorded as they end may finish, and has its minute', 19, 22, 22 + 40 / 60],
  ['without end gives them five more, and no longer', 19, 60, 25],
])('the twenty minutes and a voice message: one %s', async (_, from, to, minutes) => {
  const w = await window(owner)
  const says = (at: number) => w.say({ hand: 0, recording: at >= from * 60 && at < to * 60 })
  await says(0)
  expect(await goesInAfter(says)).toBeCloseTo(minutes * 60)
})

test('with nothing left to install the twenty minutes are over, and the next version has its own', async () => {
  const w = await window(owner)
  await w.say({ hand: 0 })
  expect(await look()).toBe(80)
  forward(15 * 60)
  t.hub.options.config.updates = null
  await t.hub.updates.check()
  t.hub.options.config.updates = 'auto'
  await w.say({ hand: 0 })
  expect(await goesInAfter(() => w.say({ hand: 0 }))).toBe(20 * 60)
})

test('an urgent version, one in which only the app is new and a press wait for no hand', async () => {
  const w = await window(owner)
  await w.say({ hand: 0 })
  expect(await look()).toBe(80)
  urgent = true
  expect(await look()).toBe('goes in')
  urgent = false
  onlyApp = true
  expect(await look()).toBe('goes in')
  onlyApp = false
  expect(await look()).toBe(80)
  begin.mockClear()
  expect(await owner.json('/client/hub/update', { method: 'POST', json: {} })).toEqual({ started: true })
  expect(begin).toHaveBeenCalledTimes(1)
  // Put off, and tried again: still the press. That update over, the next one waits.
  expect(await look()).toBe('goes in')
  inside().ended()
  expect(await look()).toBe(80)
})

test('it looks again no sooner than five seconds, and never later than the twenty minutes', async () => {
  const asked = vi.fn(async () => false), wait = (untouched: number, waited = 0, recorded = Infinity) => waitsForHand({ urgent: asked }, '.', target, untouched, recorded, waited)
  expect([await wait(58_000), await wait(59_999), await wait(10_000)]).toEqual([5000, 5000, 50_000])
  expect([await wait(0, 1_170_000), await wait(58_000, 1_199_000)]).toEqual([30_000, 1000])
  expect([await wait(0, 1_200_000, 0), await wait(0, 1_499_000, 0), await wait(0, 1_500_000, 0)], 'with a voice message').toEqual([60_000, 1000, 0])
  expect(await wait(Infinity, 1_200_000, 0), 'and the window put away after it').toBe(0)
  asked.mockClear()
  expect([await wait(60_000), await wait(Infinity), await wait(-20_000, 1_200_000)]).toEqual([0, 0, 0])
  expect(asked, 'whether it is urgent is asked only when a hand holds it up').not.toHaveBeenCalled()
  // A source that cannot say is not urgent, and one that knows of no such mark neither.
  expect(await waitsForHand({ urgent: () => Promise.reject(new Error('unreadable')) }, '.', target, 0, Infinity, 0)).toBe(60_000)
  expect(await waitsForHand({}, '.', target, 0, Infinity, 0)).toBe(60_000)
})

// What an installer asks right before it stops the hub, as it asks for a call that goes on.
const lastLook = async (): Promise<{ calls: number; hand: boolean }> => {
  const headers = { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  const res = await fetch(`${t.hub.localUrl}/admin/last-call`, { method: 'POST', headers, body: '{"within_ms":60000,"calls":true}' })
  return await res.json() as { calls: number; hand: boolean }
}
/** One look, and the update it begins if it does: in how many seconds the hub looks again, or which version went in. */
async function round() {
  const had = went.length
  begin.mockImplementation(() => begins.call(t.hub.updates))
  again.mockClear()
  await t.hub.updates.check()
  // The clock may be set forward meanwhile, and waitFor goes by it too.
  await waitFor(() => again.mock.calls.length > 0 || (went.length > had && inside().following === null), { timeout: Infinity })
  return again.mock.calls.length ? again.mock.calls[0]![0] / 1000 : `${went.at(-1)} goes in`
}
const running = () => t.hub.updates.summary().run?.status === 'running'

test('the last look: a hand that came while the version was prepared puts it off, the hub is as it was, and it goes in at the next pause', async () => {
  const w = await window(owner)
  await w.say({ hand: 61 })
  let prepared = 0
  meanwhile = async () => {
    expect(running()).toBe(true)
    if (!prepared++) await w.say({ hand: 0 })
  }
  expect(await round()).toBe(80)
  expect([prepared, went, running()]).toEqual([1, [], false])
  forward(50)
  expect(await round()).toBe(30)
  expect(prepared, 'not begun again before').toBe(1)
  forward(30)
  expect(await round()).toBe('b goes in')
  expect(prepared).toBe(2)
})

test('the last look goes by the same twenty minutes, and a voice message that is recorded then may finish', async () => {
  const w = await window(owner), began = clock, minutes = () => (clock - began) / 60_000
  const preparing = (says: object) => async () => { forward(20); await w.say(says) }
  const tillItGoesIn = async () => { for (let next = await round(); typeof next === 'number'; next = await round()) forward(next) }
  await w.say({ hand: 0 })
  expect(await round()).toBe(80)
  forward(15 * 60)
  meanwhile = preparing({ hand: 0 })
  await tillItGoesIn()
  // The last one was begun as they ended.
  expect(minutes()).toBeCloseTo(20 + 20 / 60)

  // Nothing went down here: the same twenty minutes are over for the next version as well.
  target = version('c')
  meanwhile = preparing({ hand: 0, recording: true })
  expect(await round()).toBe(80)
  await tillItGoesIn()
  expect(minutes()).toBeGreaterThan(25)
  expect(minutes()).toBeLessThan(26)
  expect(went).toEqual(['b', 'c'])
}, 60_000)

test('the last look holds back no press, no urgent version and none that this hub did not begin, nor for a guest', async () => {
  const w = await window(owner), his = await window(guest)
  const press = () => owner.json('/client/hub/update', { method: 'POST', json: {} })
  await w.say({ hand: 61 })
  meanwhile = () => his.say({ hand: 0 })
  expect(await round(), 'a guest').toBe('b goes in')

  meanwhile = () => w.say({ hand: 0 })
  begin.mockImplementation(() => begins.call(t.hub.updates))
  await press()
  await waitFor(() => went.length === 2 && inside().following === null)
  forward(80)
  // Pressed while it is prepared.
  meanwhile = async () => { await w.say({ hand: 0 }); await press() }
  expect(await round()).toBe('b goes in')

  urgent = true
  meanwhile = () => w.say({ hand: 0 })
  expect(await round()).toBe('b goes in')
  urgent = false

  await w.say({ hand: 0 })
  expect(await apply(t.paths, t.paths.root), 'begun in a terminal').toMatchObject({ status: 'done' })
  expect(went).toHaveLength(5)
  expect(await lastLook(), 'and with no update under way').toMatchObject({ calls: 0, hand: false })
})

test('put off at the last look, a newer version takes its place, and automatic updates switched off end it', async () => {
  const w = await window(owner)
  meanwhile = () => w.say({ hand: 0 })
  expect(await round()).toBe(80)
  target = version('c')
  forward(80)
  meanwhile = async () => {}
  expect(await round()).toBe('c goes in')

  meanwhile = () => w.say({ hand: 0 })
  expect(await round()).toBe(80)
  t.hub.options.config.updates = null
  forward(80)
  again.mockClear()
  begin.mockClear()
  await t.hub.updates.check()
  expect([went, begin.mock.calls.length, again.mock.calls.length]).toEqual([['c'], 0, 0])
  t.hub.options.config.updates = 'auto'
})

test('the last look tells a call from a hand; an update from git, which would build all of it again, goes on for a hand', async () => {
  const w = await window(owner), config = { ...t.config, port: t.hub.port }, said: unknown[] = []
  meanwhile = async () => {
    await w.say({ hand: 0 })
    // It goes on for the minute that a call is waited for.
    const holding = vi.spyOn(t.hub.voice, 'holding').mockReturnValue(2).mockImplementationOnce(() => { forward(60); return 2 })
    said.push(await lastLook())
    holding.mockRestore()
    said.push(await lastLook(), await lastCall(t.paths, config, undefined, true), await t.hub.lastCall())
  }
  expect(await round()).toBe(20)
  expect(said).toMatchObject([{ calls: 2, hand: false }, { calls: 1, hand: true }, { calls: 0 }, { calls: 0, hand: false }])
})
