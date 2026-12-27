// When the hub restarts, all of a person's devices ask for the state at the same moment. They share
// one build of it; what is a device's own, and whether it may have it, is still settled for each.
import { expect, test, vi } from 'vitest'
import { SharedReads } from '../src/shared-reads.ts'
import { StateCheckpoints } from '../src/state-checkpoints.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

// No Kimaki or OpenCode of this computer is found, so none is started to ask its version: on a busy machine that takes
// longer than a state waits for (localMachineAtOnce), which then says nothing of this computer.
vi.stubEnv('PATH', '')
test('a read joins the build that waits, never the one that runs, and nothing is kept', async () => {
  const reads = new SharedReads<number>()
  const builds: Array<ReturnType<typeof Promise.withResolvers<number>>> = []
  const ask = (key = 'a') => reads.read(key, () => { const b = Promise.withResolvers<number>(); builds.push(b); return b.promise })
  const first = ask()
  await vi.waitFor(() => expect(builds).toHaveLength(1))
  const joined = [ask(), ask(), ask()]
  const other = ask('b')
  await vi.waitFor(() => expect(builds).toHaveLength(2))
  builds[1]!.resolve(20)
  expect(await other).toBe(20)
  builds[0]!.resolve(1)
  expect(await first).toBe(1)
  await vi.waitFor(() => expect(builds).toHaveLength(3))
  const next = ask()
  builds[2]!.resolve(2)
  expect(await Promise.all(joined)).toEqual([2, 2, 2])
  await vi.waitFor(() => expect(builds).toHaveLength(4))
  // A build that fails fails those who waited for it, and no one after them.
  builds[3]!.reject(new Error('no'))
  await expect(next).rejects.toThrow('no')
  const after = ask()
  await vi.waitFor(() => expect(builds).toHaveLength(5))
  builds[4]!.resolve(3)
  expect(await after).toBe(3)
})

test('a build that never ends does not hold back the next one for good', async () => {
  const reads = new SharedReads<number>(50)
  let begun = 0
  const ask = () => reads.read('a', () => (++begun === 1 ? new Promise<number>(() => {}) : Promise.resolve(begun)))
  void ask()
  await vi.waitFor(() => expect(begun).toBe(1))
  expect(await ask()).toBe(2)
  expect(await ask()).toBe(3)
})

test('devices at the door share a build although nothing else runs while one is made', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const phone = await pairedDevice(t.hub)
    // The first state of a process compiles its code, so its requests come in drops: not what is counted here.
    await phone.json('/client/state')
    const builds = vi.spyOn(t.hub.settings, 'privacy')
    await Promise.all(Array.from({ length: 12 }, () => phone.json('/client/state')))
    expect(builds.mock.calls.length).toBeLessThan(6)
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
})

async function held(run: (h: { t: Awaited<ReturnType<typeof startTestHub>>; phone: Awaited<ReturnType<typeof pairedDevice>>; ipad: Awaited<ReturnType<typeof pairedDevice>>; builds: () => number; release: () => void; started: Promise<void> }) => Promise<void>) {
  const t = await startTestHub({ extensions: [] })
  try {
    const phone = await pairedDevice(t.hub, 'phone'), ipad = await pairedDevice(t.hub, 'ipad')
    const privacy = t.hub.settings.privacy.bind(t.hub.settings)
    const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
    const spy = vi.spyOn(t.hub.settings, 'privacy').mockImplementation(async (user) => {
      started.resolve()
      await gate.promise
      return privacy(user)
    })
    await run({ t, phone, ipad, builds: () => spy.mock.calls.length, release: () => gate.resolve(), started: started.promise })
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
}

test('devices that ask together get one build, each with its own name and push', () => held(async ({ t, phone, ipad, builds, release, started }) => {
  const own = (await t.hub.store.listDevices()).find((d) => d.name === 'phone')!
  await t.hub.store.setPushSubscription(own.id, { endpoint: 'https://push.example.test/1', p256dh: 'p', auth: 'a' })
  const signedIn = vi.spyOn(t.hub.auth, 'anyone')
  const first = phone.json('/client/state')
  await started
  const rest = Array.from({ length: 10 }, (_, i) => (i % 2 ? phone : ipad).json('/client/state'))
  await vi.waitFor(() => expect(signedIn).toHaveBeenCalledTimes(11))
  release()
  const [one, ...more] = await Promise.all([first, ...rest])
  expect(builds()).toBe(2)
  for (const [i, state] of [...more, one].entries()) {
    const isPhone = i % 2 === 1 || state === one
    expect(state.device.name).toBe(isPhone ? 'phone' : 'ipad')
    expect(state.notifications.push_subscribed).toBe(isPhone)
  }
  // local_machine is each device's own too, and left out where it was not known in time (localMachineAtOnce).
  const { device: _, notifications: a, local_machine: _here, ...left } = more[0], { device: __, notifications: b, local_machine: _there, ...right } = more[1]
  expect(left).toEqual(right)
  expect({ ...a, push_subscribed: null }).toEqual({ ...b, push_subscribed: null })
}))

test.skipIf(process.platform !== 'linux')('with no agent yet, only the device at the hub\'s own computer is told it is there', () => held(async ({ t, phone, ipad, builds, release, started }) => {
  vi.spyOn(t.hub, 'atThisComputer').mockImplementation((req) => req.headers['x-test-here'] === '1')
  const signedIn = vi.spyOn(t.hub.auth, 'anyone')
  const first = phone.json('/client/state')
  await started
  const rest = [ipad.json('/client/state', { headers: { 'x-test-here': '1' } }), phone.json('/client/state')]
  await vi.waitFor(() => expect(signedIn).toHaveBeenCalledTimes(3))
  release()
  const answers = await Promise.all([first, ...rest])
  expect(builds()).toBe(2)
  expect(answers.map((a) => a.local_machine?.here)).toEqual([false, true, false])
  expect(answers.map((a) => a.device.here)).toEqual([undefined, true, undefined])
}))

test('what a device wrote before it asked is in its answer, also while another read runs', () => held(async ({ t, phone, ipad, release, started }) => {
  const channel = (await t.hub.twin.channels.all()).find((c) => c.type === 0)!.id
  const { id } = await phone.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'read me' } })
  const running = ipad.json('/client/state')
  await started
  await phone.json('/client/read', { method: 'PUT', json: { read: { [channel]: id } } })
  const asked = phone.json('/client/state')
  release()
  await running
  expect((await asked).read[channel]).toBe(id)
}))

test('a device signed out while the build ran gets nothing; the others get theirs', () => held(async ({ t, phone, ipad, release, started }) => {
  const own = (await t.hub.store.listDevices()).find((d) => d.name === 'phone')!
  const refused = phone.fetch('/client/state')
  await started
  const kept = ipad.json('/client/state')
  await t.hub.store.revokeDevice(own.id)
  release()
  const reply = await refused
  expect(reply.status).toBe(401)
  expect(await reply.json()).not.toHaveProperty('channels')
  expect((await kept).device.name).toBe('ipad')
}))

test('a channel closed to a person while the build ran is in none of the answers, nor are another person\'s things', () => held(async ({ t, phone, release, started }) => {
  const { device: guest, userId } = await memberDevice(t.hub, 'guest')
  const channel = (await t.hub.twin.channels.all()).find((c) => c.type === 0)!.id
  const asked = [guest.json('/client/state'), phone.json('/client/state')]
  await started
  asked.push(guest.json('/client/state'), guest.json('/client/state'))
  await t.hub.store.setOverwrite(channel, { id: userId, type: 1, allow: '0', deny: String(1n << 10n) } as never)
  t.hub.access.invalidate()
  release()
  const [one, owners, ...more] = await Promise.all(asked)
  for (const state of [one, ...more]) {
    expect(state.me.id).toBe(userId)
    expect(state.hub_owner).toBe(false)
    expect(state.telemetry).toBeUndefined()
    expect(state.channels.map((c: { id: string }) => c.id)).not.toContain(channel)
  }
  expect(owners.hub_owner).toBe(true)
  expect(owners.channels.map((c: { id: string }) => c.id)).toContain(channel)
}))

test('a shared state is written out once, however many devices it goes to', () => {
  let written = 0
  const threads = Array.from({ length: 200 }, (_, i) => ({ id: String(i), name: `Thread ${i}`, toJSON() { written++; return { id: this.id, name: this.name } } }))
  const states = new StateCheckpoints()
  const state = { me: { id: 'me' }, threads, notifications: { settings: {} } }
  const answers = ['phone', 'ipad', 'mac'].map((id) => JSON.parse(states.reply(state, { device: { id }, notifications: { settings: {}, push_subscribed: id === 'phone' } }, 'me', id, 'v1')))
  expect(written).toBe(200)
  expect(answers.map((a) => a.device.id)).toEqual(['phone', 'ipad', 'mac'])
  expect(answers.map((a) => a.notifications.push_subscribed)).toEqual([true, false, false])
  for (const a of answers) expect(a.threads).toEqual(answers[0].threads)
  // The next state is a new one, also when a row was changed in place.
  threads[0]!.name = 'Renamed'
  expect(JSON.parse(states.reply({ ...state }, {}, 'me', 'phone')).threads[0].name).toBe('Renamed')
})
