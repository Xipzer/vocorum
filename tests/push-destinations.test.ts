import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ClientEvents, type DeviceConnection } from '../src/events.ts'
import type { PushPayload } from '../src/notifications.ts'
import { startTestHub } from './helpers.ts'

// A browser's Web Push subscription is checked again just before the send: one revoked, re-paired,
// re-keyed or re-subscribed while a notice waited does not inherit it, and a late "gone" removes
// only the subscription that was sent to. Only the adapters are synthetic; nothing reaches a push service.
const web = vi.hoisted(() => vi.fn(async (_t: { deviceId: string; endpoint: string }, _p: PushPayload) => 'sent'))
vi.mock('../src/push.ts', () => ({ loadVapidKeys: () => ({}), sendPush: web, isPushEndpoint: () => true }))

let t: Awaited<ReturnType<typeof startTestHub>>, sockets: ClientEvents
let owner: string, channel: string, browser: string, phone: string
let app: DeviceConnection
const local: Array<{ id: string; notice: PushPayload }> = []
const devices: string[] = []
const sub = (name = 'first') => ({ endpoint: `https://synthetic.invalid/${name}`, p256dh: 'unused', auth: 'unused' })
const counts = () => [local.length, web.mock.calls.length]
const bodies = () => [...local.map(x => x.notice.body), ...web.mock.calls.map(([, p]) => p.body)]
async function device(kind: 'app' | 'web', user: string | null = null) {
  const row = await t.hub.store.createDevice(`synthetic-${kind}`, user, kind)
  devices.push(row.id)
  return row.id
}
async function connect(id: string, userId = owner) {
  const login = await t.hub.store.createSession(id, 60_000, 'bearer')
  const c: DeviceConnection & { sequence: number } = {
    userId, deviceId: id, name: 'synthetic', kind: 'app', channelId: null, visible: false, front: true, sequence: 0,
    live: null, typing: null, takes: new Set(), session: { kind: 'bearer', token: login.token },
  }
  const socket = { readyState: 1, ping() {}, send: (frame: string) => {
    const { t: type, d } = JSON.parse(frame)
    if (type === 'NOTIFY') local.push({ id, notice: d })
  } }
  ;(sockets['sockets'] as unknown as Map<object, object>).set(socket, c)
  return c
}
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = t.config.ownerUserId
})
beforeEach(async () => {
  channel = (await t.hub.twin.simulateChannelCreate({ name: 'garden', guildId: t.config.guildId })).id
  t.hub.access.invalidate()
  sockets = new ClientEvents(t.hub)
  vi.spyOn(t.hub.events, 'connections').mockImplementation(sockets.connections.bind(sockets))
  vi.spyOn(t.hub.events, 'notifyApps').mockImplementation(sockets.notifyApps.bind(sockets))
  vi.spyOn(t.hub.events, 'reading').mockImplementation(sockets.reading.bind(sockets))
  browser = await device('web')
  phone = await device('app')
  app = await connect(phone)
  await t.hub.store.setPushSubscription(browser, sub())
  local.length = 0
  web.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await t.hub.notifications.flush()
  await t.hub.presence.choose(owner, { status: 'online' })
  await t.hub.store.setNotificationSetting(owner, t.config.guildId, { level: null, muted_until: null })
  for (const id of devices.splice(0)) await t.hub.store.revokeDevice(id)
})
afterAll(async () => { await t?.cleanup() })
function barrier() {
  let resume!: () => void, ready!: () => void
  const entered = new Promise<void>(resolve => { ready = resolve })
  const release = new Promise<void>(resolve => { resume = resolve })
  return { entered, resume, wait: async () => { ready(); await release } }
}
function holding() {
  const b = barrier()
  const read = t.hub.store.pushSubscriptions.bind(t.hub.store)
  vi.spyOn(t.hub.store, 'pushSubscriptions').mockImplementationOnce(async () => {
    const snapshot = await read()
    await b.wait()
    return snapshot
  })
  return b
}
async function message(text = `<@${owner}> original`) {
  return t.hub.twin.simulateUserMessage({ channelId: channel, userId: t.config.botUserId, content: text })
}
async function during(change: (id: string) => Promise<unknown>, text?: string) {
  const b = holding()
  const m = await message(text)
  await b.entered
  try { await change(m.id) } finally { b.resume() }
  await t.hub.notifications.flush()
}
test.each(['revoked', 'repaired', 'endpoint', 'key', 'removed', 'resubscribed'])('discard a stale web destination: %s', async change => {
  if (change === 'resubscribed') {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    await t.hub.store.setPushSubscription(browser, sub())
  }
  await during(async () => {
    const db = t.hub.store
    if (change === 'revoked' || change === 'repaired') await db.revokeDevice(browser)
    if (change === 'repaired') await db.setPushSubscription(await device('web'), sub())
    if (change === 'endpoint') await db.setPushSubscription(browser, sub('second'))
    if (change === 'key') await db.setPushSubscription(browser, { ...sub(), p256dh: 'changed' })
    if (change === 'removed') await db.deletePushSubscription(browser)
    if (change === 'resubscribed') {
      await db.deletePushSubscription(browser)
      await db.setPushSubscription(browser, sub())
    }
  })
  expect(counts()).toEqual([1, 0])
})

test('a changed web account is refused even with the same endpoint', async () => {
  await during(() => t.hub.store.db.execute({ sql: 'UPDATE devices SET user_id = ? WHERE id = ?', args: ['another', browser] }))
  expect(counts()).toEqual([1, 0])
})

test('someone else subscribing the same browser takes it over: the owner notice does not reach it', async () => {
  await during(async () => { await t.hub.store.setPushSubscription(await device('web', 'other'), sub()) })
  expect(counts()).toEqual([1, 0])
  await message(`<@${owner}> later`)
  await t.hub.notifications.flush()
  expect(web).not.toHaveBeenCalled()
})

test('an endpoint still held by two live pairings is ambiguous', async () => {
  const other = await device('web', 'other')
  await t.hub.store.db.execute({ sql: 'INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)', args: [other, sub().endpoint, 'unused', 'unused', Date.now()] })
  await message()
  await t.hub.notifications.flush()
  expect(counts()).toEqual([1, 0])
})

// Reviewer Part 22j: signing out ended only the session, so the same browser paired again held
// its endpoint on two live pairings and got no Web Push at all.
test('a browser that signs out and pairs again gets its notices', async () => {
  const login = await t.hub.store.createSession(browser, 60_000, 'bearer')
  // What /client/auth/logout runs for this browser's sign-out.
  await t.hub.auth.logout({ headers: { authorization: `Bearer ${login.token}` } } as never)
  expect((await t.hub.store.pushSubscriptions()).some(x => x.deviceId === browser)).toBe(false)
  const again = await device('web')
  await t.hub.store.setPushSubscription(again, sub())
  await message()
  await t.hub.notifications.flush()
  expect(web.mock.calls.map(([x]) => x.deviceId)).toEqual([again])
})

test('a browser paired again without signing out moves its endpoint to the new pairing', async () => {
  const again = await device('web')
  await t.hub.store.setPushSubscription(again, sub())
  await message()
  await t.hub.notifications.flush()
  expect(web.mock.calls.map(([x]) => x.deviceId)).toEqual([again])
  expect((await t.hub.store.pushSubscriptions()).filter(x => x.endpoint === sub().endpoint).map(x => x.deviceId)).toEqual([again])
})

test('a stale endpoint does not suppress an unchanged browser', async () => {
  const sibling = await device('web')
  await t.hub.store.setPushSubscription(sibling, sub('other'))
  await during(() => t.hub.store.setPushSubscription(browser, sub('replacement')))
  expect(counts()).toEqual([1, 1])
  expect(web.mock.calls[0]?.[0].deviceId === sibling).toBe(true)
})

test('a late gone result cannot remove a replacement subscription', async () => {
  const b = barrier()
  web.mockImplementationOnce(async () => { await b.wait(); return 'gone' })
  await message()
  await b.entered
  await t.hub.store.setPushSubscription(browser, sub('replacement'))
  b.resume()
  await t.hub.notifications.flush()
  expect((await t.hub.store.pushSubscriptions()).some(x => x.deviceId === browser && x.endpoint === sub('replacement').endpoint)).toBe(true)
})
