// Alerts for an app that was asleep, away or cut off when they were sent, over real connections.
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { Hub } from '../src/hub.ts'
import { appSocket, type AppSocket } from './app-socket.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let desk: TestDevice
let phone = ''
let bot = ''
let agent = ''
let chat = ''
const open: AppSocket[] = []

async function connect(options?: { asleep?: boolean }) {
  const app = await appSocket(t.hub, phone, options)
  open.push(app)
  return app
}
// The phone comes back with its overview open, and has read all it was sent.
async function back(channel: string | null = null, visible = false) {
  const app = await connect()
  app.focus(channel, visible)
  await settle()
  return app
}
const settle = async () => {
  await t.hub.events.flush()
  await t.hub.notifications.flush()
  await new Promise((r) => setTimeout(r, 120))
}
const owed = async () => (await t.hub.store.db.execute({ sql: 'SELECT * FROM owed_alerts WHERE device_id = ?', args: [phone] })).rows
const room = async (name = 'room') => (await t.hub.twin.simulateChannelCreate({ name, guildId: t.config.guildId })).id
const say = async (content: string, channelId = chat) => {
  const message = await t.hub.twin.simulateUserMessage({ channelId, userId: bot, content })
  await settle()
  return message.id
}
const you = () => `<@${t.config.ownerUserId}>`
const bodies = (app: AppSocket) => app.alerts.map((a) => a.body)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  desk = await pairedDevice(t.hub, 'desk')
  bot = await t.hub.twin.createUser({ username: 'writer' })
  await t.hub.twin.addGuildMember({ guildId: t.config.guildId, userId: bot })
  agent = await t.hub.twin.createUser({ username: 'agent' })
  await t.hub.twin.prisma.user.update({ where: { id: agent }, data: { bot: true } })
  await t.hub.twin.addGuildMember({ guildId: t.config.guildId, userId: agent })
})
beforeEach(async () => {
  for (const app of open.splice(0)) if (app.ws.readyState === WebSocket.OPEN) await app.end()
  if (phone) await t.hub.store.revokeDevice(phone)
  phone = (await t.hub.store.createDevice('phone', null, 'app')).id
  chat = await room()
  t.hub.access.invalidate()
})
afterAll(async () => { await t?.cleanup() })

test('an app that answers is owed nothing, and is not told twice', async () => {
  const app = await connect()
  app.focus()
  await say(`${you()} the build is done`)
  expect(app.alerts).toEqual([expect.objectContaining({ kind: 'mention', body: '@you the build is done', alert_id: expect.any(String) })])
  await waitFor(async () => (await owed()).length === 0)
  await app.end()
  expect((await back()).alerts).toEqual([])
})

test('what is sent as the app opens is told once, however late the hub looks up what it missed', async () => {
  const db = t.hub.store.db, run = db.execute.bind(db)
  let look!: () => void
  const later = new Promise<void>((done) => { look = done })
  const held = vi.spyOn(db, 'execute').mockImplementation(async (q) => {
    if (typeof q === 'object' && q.sql.startsWith('SELECT * FROM owed_alerts')) await later
    return run(q)
  })
  const app = await connect({ asleep: true })
  try {
    app.focus()
    await say(`${you()} the build is done`)
    look()
    await settle()
  } finally { held.mockRestore() }
  expect(bodies(app)).toEqual(['@you the build is done'])
  // It has not answered: the next line it opens is told.
  await app.end()
  expect(bodies(await back())).toEqual(['@you the build is done'])
})

test('an alert written to a phone that is asleep is told once when it is back', async () => {
  const app = await connect({ asleep: true })
  app.focus()
  const id = await say(`${you()} which database?`)
  expect(app.alerts).toHaveLength(1)
  expect(await owed()).toHaveLength(1)
  await app.end()
  const again = await back()
  expect(again.alerts).toEqual([expect.objectContaining({ kind: 'mention', body: '@you which database?', title: 'writer in #room', channel_id: chat, message_id: id, url: `/?channel=${chat}&message=${id}` })])
  await waitFor(async () => (await owed()).length === 0)
  await again.end()
  expect((await back()).alerts).toEqual([])
})

test('so is one sent while the phone had no connection at all', async () => {
  await say(`${you()} are you there?`)
  expect(bodies(await back())).toEqual(['@you are you there?'])
})

test('a phone that fell asleep with the chat open is told when it is back somewhere else, not in that chat', async () => {
  const app = await connect({ asleep: true })
  app.focus(chat, true)
  await settle()
  await say(`${you()} you were looking at this`)
  expect(app.alerts).toEqual([])
  expect(await owed()).toHaveLength(1)
  await app.end()
  expect(bodies(await back())).toEqual(['@you you were looking at this'])
  await waitFor(async () => (await owed()).length === 0)
  // Awake with the chat open, and back with it open: it is in front of them.
  const awake = await back(chat, true)
  await say(`${you()} and at this`)
  expect(awake.alerts).toEqual([])
  await waitFor(async () => (await owed()).length === 0)
  await awake.end()
  await say(`${you()} and away`)
  expect((await back(chat, true)).alerts).toEqual([])
  await waitFor(async () => (await owed()).length === 0)
})

test('read on another device, deleted, or muted meanwhile: nothing is told', async () => {
  const id = await say(`${you()} read elsewhere`)
  await desk.json('/client/read', { method: 'PUT', json: { read: { [chat]: id } } })
  expect((await back()).alerts).toEqual([])
  expect(await owed()).toEqual([])

  chat = await room()
  const gone = await say(`${you()} withdrawn`)
  await t.hub.twin.mirrorMessageDelete(gone)
  expect((await back()).alerts).toEqual([])
  expect(await owed()).toEqual([])

  chat = await room()
  await say(`${you()} silenced`)
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'nothing', muted_until: null })
  expect((await back()).alerts).toEqual([])
  expect(await owed()).toEqual([])
})

test('access lost meanwhile: neither the alert nor its words reach the device', async () => {
  const { userId } = await member()
  const theirs = (await t.hub.store.createDevice('their phone', userId, 'app')).id
  await say(`<@${userId}> the plan`)
  const rows = async () => (await t.hub.store.db.execute({ sql: 'SELECT * FROM owed_alerts WHERE device_id = ?', args: [theirs] })).rows
  expect(await rows()).toHaveLength(1)
  await t.hub.twin.removeGuildMember({ guildId: t.config.guildId, userId })
  t.hub.access.invalidate()
  const c = { deviceId: theirs, userId, name: 'their phone', kind: 'app' as const, channelId: null, visible: false, front: true, live: null, typing: null, takes: new Set<string>() }
  const told: unknown[] = []
  await t.hub.notifications.owed.back(c, (payload) => told.push(payload))
  expect(told).toEqual([])
  expect(await rows()).toEqual([])
})
async function member() {
  const userId = await t.hub.twin.createUser({ username: 'guest' })
  await t.hub.twin.addGuildMember({ userId, guildId: t.config.guildId })
  t.hub.access.invalidate()
  return { userId }
}

test('an edited message is told as it is now', async () => {
  const id = await say(`${you()} first words`)
  const row = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })
  await t.hub.twin.mirrorMessage({ ...row, embeds: [], components: [], attachments: [], mentions: [], messageReference: null, content: `${you()} the ||secret|| plan` })
  expect(bodies(await back())).toEqual(['@you the Spoiler plan'])
})

test('twelve messages in one chat are one alert, the newest and how many more; a mention is not lost behind plain ones', async () => {
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'all', muted_until: null })
  for (let i = 1; i <= 12; i++) await say(`step ${i}`)
  const app = await back()
  expect(bodies(app)).toEqual(['step 12 (and 11 more)'])
  await app.end()

  await say(`${you()} a question for you`)
  await new Promise((r) => setTimeout(r, 3100))
  await say('and a plain line')
  const again = await back()
  expect(bodies(again)).toEqual(['@you a question for you', 'and a plain line'])
}, 30_000)

test('only what is still unread is counted', async () => {
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'all', muted_until: null })
  await say('one')
  const two = await say('two')
  await say('three')
  await say('four')
  await desk.json('/client/read', { method: 'PUT', json: { read: { [chat]: two } } })
  expect(bodies(await back())).toEqual(['four (and 1 more)'])
})

test('every mention is an alert of its own, also of a burst; from the sixth in a chat one line says how many', async () => {
  const ids: string[] = []
  for (let i = 1; i <= 7; i++) ids.push(await say(`${you()} number ${i}`))
  expect(await owed()).toHaveLength(7)
  // One of them is withdrawn: it is neither told nor counted.
  await t.hub.twin.mirrorMessageDelete(ids[3]!)
  const app = await back()
  expect(app.alerts.map((a) => [a.title, a.body])).toEqual([
    ...[7, 6, 5, 3, 2].map((i) => ['writer in #room', `@you number ${i}`]),
    ['And 1 more in room', 'Questions and mentions.'],
  ])
  expect(app.alerts.at(-1)).toMatchObject({ channel_id: chat, url: `/?channel=${chat}` })
  await waitFor(async () => (await owed()).length === 0)
})

test('from the sixth direct message on the line says whose they are', async () => {
  const { user } = await desk.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'kim' } })
  await t.hub.twin.prisma.user.update({ where: { id: user.id }, data: { globalName: 'Kim' } })
  const { id: dm } = await desk.json('/client/dms', { method: 'POST', json: { user_id: user.id } })
  for (let i = 1; i <= 7; i++) await t.hub.twin.simulateUserMessage({ channelId: dm, userId: user.id, content: `number ${i}` })
  await settle()
  const app = await back()
  expect(app.alerts.map((a) => [a.title, a.body])).toEqual([...[7, 6, 5, 4, 3].map((i) => ['Kim', `number ${i}`]), ['And 2 more from Kim', 'Direct messages.']])
})

test('past fifty in one chat the line says so', async () => {
  const devices = [{ id: phone, userId: t.config.ownerUserId }]
  for (let i = 1; i <= 53; i++) {
    const { id } = await t.hub.twin.simulateUserMessage({ channelId: chat, userId: bot, content: `${you()} number ${i}` })
    t.hub.notifications.owed.owe({ kind: 'mention', tag: chat, channel_id: chat }, id, devices)
  }
  await settle()
  expect(await owed()).toHaveLength(50)
  const app = await back()
  await waitFor(() => app.alerts.length === 6)
  expect(bodies(app).slice(0, 2)).toEqual(['@you number 53', '@you number 52'])
  expect(app.alerts.at(-1)!.title).toBe('50 or more in room')
  expect(app.alerts).toHaveLength(6)
}, 30_000)

test('eight chats: the one with a mention, three more, and one line for the rest', async () => {
  const chats = [chat]
  while (chats.length < 8) chats.push(await room(`room ${chats.length}`))
  for (const id of chats) await t.hub.store.setNotificationSetting(t.config.ownerUserId, id, { level: 'all', muted_until: null })
  for (const [i, id] of chats.entries()) await say(i === 2 ? `${you()} number ${i}` : `number ${i}`, id)
  const app = await back()
  await waitFor(() => app.alerts.length === 5)
  expect(bodies(app)).toEqual(['@you number 2', 'number 7', 'number 6', 'number 5', 'They are in your Inbox, under Unreads.'])
  expect(app.alerts.at(-1)!.title).toBe('And 4 more chats')
  // All of them were answered for with the last line.
  await waitFor(async () => (await owed()).length === 0)
  await app.end()
  expect((await back()).alerts).toEqual([])
})

test('a reminder and a message in one chat are both told; a dismissed reminder is not', async () => {
  const about = await say('look at this later')
  const remind = async (note: string) => desk.json('/client/reminders', { method: 'POST', json: { channel_id: chat, message_id: about, at: Date.now() + 3_600_000, note } })
  const first = await remind('call them')
  await t.hub.schedules.runDue(first.at)
  await say(`${you()} and this`)
  const app = await back()
  await waitFor(() => app.alerts.length === 2)
  expect(bodies(app).sort()).toEqual(['@you and this', 'call them'])
  await app.end()
  const second = await remind('never mind')
  await t.hub.schedules.runDue(second.at)
  expect(await owed()).toHaveLength(1)
  await desk.json(`/client/reminders/${second.id}`, { method: 'DELETE' })
  expect((await back()).alerts).toEqual([])
})

test('two connections of one app: the newer one, which the app reads, gets the alert', async () => {
  const old = await connect({ asleep: true })
  old.focus()
  const app = await back()
  await say(`${you()} on the new line`)
  expect(old.alerts).toEqual([])
  expect(bodies(app)).toEqual(['@you on the new line'])
  await waitFor(async () => (await owed()).length === 0)
})

test('an answer that comes late, or only to the last of several pings, answers for all before it', async () => {
  const app = await connect({ asleep: true })
  app.focus()
  await say(`${you()} one`)
  const other = await room('other')
  await say(`${you()} two`, other)
  expect(app.pings).toHaveLength(2)
  expect(await owed()).toHaveLength(2)
  app.ws.pong(app.pings[1]!)
  await waitFor(async () => (await owed()).length === 0)
  // A pong nobody asked for (an app's own sign of life) answers for nothing.
  await say(`${you()} three`, await room('third'))
  app.ws.pong('')
  app.ws.pong('hello')
  await settle()
  expect(await owed()).toHaveLength(1)
})

test('Do Not Disturb holds them until a return without it', async () => {
  await say(`${you()} not now`)
  await t.hub.presence.choose(t.config.ownerUserId, { status: 'dnd' })
  const app = await back()
  expect(app.alerts).toEqual([])
  await app.end()
  await t.hub.presence.choose(t.config.ownerUserId, { status: 'online' })
  expect(bodies(await back())).toEqual(['@you not now'])
})

test('too old is not told, and a plain message is that after an hour, a mention after a day', async () => {
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'all', muted_until: null })
  await say('plain')
  const other = await room('other')
  await say(`${you()} asked`, other)
  await t.hub.store.db.execute({ sql: 'UPDATE owed_alerts SET at = at - ? WHERE device_id = ?', args: [2 * 3600_000, phone] })
  expect(bodies(await back())).toEqual(['@you asked'])
  await waitFor(async () => (await owed()).length === 0)
})

test('what is kept holds no words, and goes with the device', async () => {
  // Letters no id can hold: digits are found in one by chance.
  await say(`${you()} the gate opens with lantern`)
  const [row] = await owed()
  expect(Object.keys(row!).sort()).toEqual(['about', 'at', 'channel_id', 'device_id', 'id', 'key', 'kind', 'user_id'])
  expect(JSON.stringify(row)).not.toMatch(/gate|lantern|writer|room/)
  await t.hub.store.revokeDevice(phone)
  expect(await owed()).toEqual([])
})

test('a device not used for two weeks is owed nothing', async () => {
  await t.hub.store.db.execute({ sql: 'UPDATE devices SET created_at = ?, last_seen_at = ? WHERE id = ?', args: [0, Date.now() - 15 * 24 * 3600_000, phone] })
  await say(`${you()} long gone`)
  expect(await owed()).toEqual([])
})

const button = (custom_id: string, disabled = false) => ({ type: 1, components: [{ type: 2, style: 1, label: 'Go', custom_id, disabled }] })
async function ask(content: string, disabled = false, id?: string) {
  const { id: asked } = id ? { id } : await t.hub.twin.simulateUserMessage({ channelId: chat, userId: agent, content })
  await t.hub.twin.prisma.message.update({ where: { id: asked }, data: { content, components: JSON.stringify([button('go', disabled)]) } })
  return asked
}
const waits = (ask?: { text: string; messageId: string }) => ({ id: chat, title: 'Pick a database', machine: 'laptop', state: ask ? 'waiting' : 'idle', since: new Date().toISOString(), ask })

test('each open question is told in its words now, one answered elsewhere is not', async () => {
  const first = await ask('Postgres?')
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Postgres?', messageId: first }))
  const second = await ask('Which port?')
  // Still waiting: a second question of the same thread is news of its own, and its next edits are not.
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Which port?', messageId: second }))
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Which port then?', messageId: second }))
  await settle()
  expect((await owed()).map((r) => [r['kind'], r['about']])).toEqual([['needs_you', first], ['needs_you', second]])
  await ask('Postgres or SQLite?', false, first)
  const asleep = await connect({ asleep: true })
  asleep.focus()
  await settle()
  expect(asleep.alerts.map((a) => [a.kind, a.title, a.body, a.message_id])).toEqual([
    ['needs_you', 'Needs you: untitled', 'Which port?', second],
    ['needs_you', 'Needs you: untitled', 'Postgres or SQLite?', first],
  ])
  await asleep.end()
  // The newer one is answered on another device: the older one is still told.
  await ask('Which port?', true, second)
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Postgres or SQLite?', messageId: first }))
  const app = await back()
  expect(bodies(app)).toEqual(['Postgres or SQLite?'])
  await waitFor(async () => (await owed()).length === 0)
})

test('two questions right after each other in one chat both alert an app that is awake', async () => {
  const app = await connect()
  app.focus()
  const first = await ask('Postgres?')
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Postgres?', messageId: first }))
  const second = await ask('Which port?')
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Which port?', messageId: second }))
  await settle()
  expect(bodies(app)).toEqual(['Postgres?', 'Which port?'])
  await waitFor(async () => (await owed()).length === 0)
})

test('a question answered with a message is over', async () => {
  const id = await ask('Postgres?')
  t.hub.notifications.hubEvent('SESSION_STATE', waits({ text: 'Postgres?', messageId: id }))
  await settle()
  expect(await owed()).toHaveLength(1)
  await t.hub.twin.simulateUserMessage({ channelId: chat, userId: t.config.ownerUserId, content: 'SQLite' })
  expect((await back()).alerts).toEqual([])
  expect(await owed()).toEqual([])
})

test('a thread its bot reports as waiting, with no message for it: a hub that has just started keeps the alert', async () => {
  const published = (t.hub.sessions as unknown as { published: Map<string, unknown> }).published
  const clock = t.hub.notifications as unknown as { started: number }
  const { started } = clock
  const waiting = { ...waits(), state: 'waiting' }
  t.hub.notifications.hubEvent('SESSION_STATE', waiting)
  await settle()
  expect((await owed()).map((r) => r['kind'])).toEqual(['needs_you'])
  const early = await back()
  expect(early.alerts).toEqual([])
  await early.end()
  expect(await owed()).toHaveLength(1)
  published.set(chat, waiting)
  const app = await connect({ asleep: true })
  app.focus()
  await settle()
  expect(app.alerts).toEqual([expect.objectContaining({ kind: 'needs_you', title: 'Needs you: Pick a database (Laptop)', body: 'Asks you something' })])
  await app.end()
  published.delete(chat)
  clock.started = started - 3 * 60_000
  expect((await back()).alerts).toEqual([])
  expect(await owed()).toEqual([])
  clock.started = started
})

test('a terminal opened while a device was away is told there', async () => {
  const other = (await t.hub.store.createDevice('laptop app', null, 'app')).id
  const { terminal } = t.hub as unknown as { terminal: { tellOthers(v: { userId: string; device: { id: string; name: string } }, machine: string): Promise<void> } }
  await terminal.tellOthers({ userId: t.config.ownerUserId, device: { id: other, name: 'laptop app' } }, 'desktop')
  expect((await back()).alerts).toEqual([expect.objectContaining({ kind: 'security', title: 'Terminal opened on desktop', body: 'From laptop app' })])
  await t.hub.store.revokeDevice(other)
})

// Last: the hub of the tests above is replaced.
test('a hub that restarts still tells it once', async () => {
  await say(`${you()} before the restart`)
  await t.hub.stop()
  t.hub = new Hub({ ...t.hub.options, port: 0 })
  await t.hub.start()
  const app = await back()
  expect(bodies(app)).toEqual(['@you before the restart'])
  await waitFor(async () => (await owed()).length === 0)
  await app.end()
  expect((await back()).alerts).toEqual([])
})
