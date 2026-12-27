import { expect, test, vi } from 'vitest'
import { Notifications } from '../src/notifications.ts'
import { ClientEvents } from '../src/events.ts'
import { Presence } from '../src/presence.ts'
import type { Hub } from '../src/hub.ts'

const adapter = vi.hoisted(() => vi.fn(async (_target: { deviceId: string }) => 'sent'))
vi.mock('../src/push.ts', () => ({ loadVapidKeys: () => ({}), sendPush: adapter, isPushEndpoint: () => true }))

function fixture() {
  adapter.mockClear()
  const subscriptions: Array<{ deviceId: string; userId: string; endpoint: string }> = []
  const listed: Array<{ id: string; userId: string; kind: string; createdAt: number }> = []
  const hub = {
    options: { config: { ownerUserId: 'one' } }, guilds: [], userOf: (d: typeof listed[number]) => d.userId,
    iconNumbers: { heard: () => {}, beside: async () => new Map(), showed() {}, took: () => {} },
    guests: { is: () => false, tells: () => true, alerted: () => [], place: (_: string, where: unknown) => where },
    access: { listed: vi.fn(async () => true), view: async () => ({ listed: new Map([['101', 1n]]) }), isCurrent: () => true },
    store: { proveAlert: async () => {}, notificationSettings: async () => ({}), notificationSettingsNow: () => ({}),
      currentAppSession: () => true, currentSubscription: (s: typeof subscriptions[number]) => subscriptions.includes(s),
      pushSubscriptions: async () => subscriptions, listDevices: async () => listed, db: { execute: async () => ({}), batch: async () => ({}) } },
  } as unknown as Hub
  const events = new ClientEvents(hub)
  const presence = new Presence(hub)
  vi.spyOn(presence, 'doNotDisturb').mockReturnValue(false)
  Object.assign(hub, { events, presence })
  const delivery = new Notifications(hub, 'unused')
  vi.spyOn(delivery, 'chain').mockResolvedValue({ chain: ['101'], name: 'synthetic', guildId: null, guildName: null, machine: null })
  const alerts: string[] = []
  function add(deviceId: string, channelId: string | null, visible: boolean, userId = 'one', kind = 'app') {
    const socket = { readyState: 1, send: (text: string) => { if (JSON.parse(text).t === 'NOTIFY') alerts.push(deviceId) }, close: () => { socket.readyState = 2 } }
    const sockets = events['sockets'] as unknown as Map<object, object>
    sockets.set(socket, {deviceId, channelId, userId, kind, visible, front: true})
    if (kind === 'web') subscriptions.push({ deviceId, userId, endpoint: 'https://notify.invalid/' })
    else listed.push({ id: deviceId, userId, kind, createdAt: Date.now() })
  }
  const deliver = (id = '900') => delivery.deliver('one', { chain: ['101'], name: 'synthetic', guildId: null, guildName: null, machine: null }, { kind: 'mention', title: 'Example', body: 'Synthetic', message_id: id, source: { current: () => true } })
  return {hub, events, alerts, add, deliver, delivery, presence}
}

test('a reader suppresses just its own visible destination; a sibling still gets one notice', async () => {
  const {add,alerts,deliver} = fixture()
  add('phone','101',true)
  add('tablet','101',false)
  add('desktop','102',true)
  add('other','101',false,'two')
  await deliver(); await deliver()
  expect(alerts.sort()).toEqual(['desktop','tablet'])
})
test('the target browser, not all browsers, is quiet when a tab is reading the destination', async () => {
  const {add,deliver} = fixture()
  add('reader','101',true,'one','web')
  add('background','101',false,'one','web')
  add('elsewhere','102',true,'one','web')
  await deliver(); await deliver()
  expect(adapter.mock.calls.map(([target]) => target.deviceId).sort()).toEqual(['background','elsewhere'])
})
test('overlapping connections deliver once and a revoked, closing connection receives nothing', async () => {
  const {add,deliver,alerts,events} = fixture()
  add('gone',null,false);add('same',null,false);add('same',null,false)
  events.disconnectDevice('gone')
  await deliver()
  expect(alerts).toEqual(['same'])
})

test('one device with two delivery routes receives only one copy', async () => {
  const { add, deliver, alerts } = fixture()
  add('both', null, false)
  add('both', null, false, 'one', 'web')
  await deliver()
  expect(alerts.length + adapter.mock.calls.length).toBe(1)
})

test('reading quietly does not consume the next alert after leaving the chat', async () => {
  const { add, deliver, alerts, events } = fixture()
  add('reader', '101', true)
  await deliver()
  expect(alerts).toEqual([])
  events.connections()[0]!.channelId = '102'
  await deliver('901')
  expect(alerts).toEqual(['reader'])
})
test('revoked channel access prevents either adapter seeing content', async () => {
  const {hub,add,deliver,alerts} = fixture()
  add('phone','101',false);add('desktop','101',false,'one','web')
  vi.mocked(hub.access.listed).mockResolvedValue(false)
  await deliver()
  expect(alerts).toEqual([]); expect(adapter).not.toHaveBeenCalled()
})

test('an open overview is not the chat and one visible tab quiets its whole device', async () => {
  const {add, deliver, alerts} = fixture()
  add('overview', null, true)
  add('reading', '101', true)
  add('reading', '101', false)
  await deliver()
  expect(alerts).toEqual(['overview'])
})

test('a notification addressed to one device is not a broadcast or a chat echo', async () => {
  const {add, alerts, delivery} = fixture()
  add('one', '101', true)
  add('two', '102', false)
  await delivery.pushAll({ kind: 'security', tag: 'test', title: 'Test', body: 'Example', url: '/', channel_id: '101', message_id: null, guild_id: null }, { deviceId: 'one' })
  expect(alerts).toEqual(['one'])
})

test('do not disturb still silences both delivery paths', async () => {
  const {add, presence, deliver, alerts} = fixture()
  add('phone', '101', false)
  add('desktop', '101', false, 'one', 'web')
  vi.mocked(presence.doNotDisturb).mockReturnValue(true)
  await deliver()
  expect(alerts).toEqual([])
  expect(adapter).not.toHaveBeenCalled()
})
