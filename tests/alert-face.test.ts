// The picture an alert names: that of the message in the app, only for who may see it, and none where the title keeps the writer back.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { PushPayload } from '../src/notifications.ts'
import { ownNumber } from '../src/own-colour.ts'
import { PLAIN_FACES } from '../src/plain-faces.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: Awaited<ReturnType<typeof memberDevice>>
type Bot = { token: string; machine: string; project: string }
let desk: Bot, laptop: Bot, shop: string, me: string
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const call = async ({ token }: { token: string }, path: string, json?: unknown) => {
  const response = await fetch(`${t.hub.localUrl}/api/v10${path}`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(json) })
  if (response.status >= 300) throw new Error(`${path} ${response.status} ${await response.text()}`)
  return response.json() as Promise<{ id: string }>
}
async function computer(machine: string, guilds: string[]): Promise<Bot> {
  const minted = await t.hub.store.addBot(machine)
  await t.hub.store.setBotGuilds(machine, guilds)
  const bot = { token: `${minted.clientId}:${minted.secret}`, machine, project: '' }
  await t.hub.reload()
  const category = await call(bot, `/guilds/${guilds[0]}/channels`, { name: `Kimaki ${machine}`, type: 4 })
  bot.project = (await call(bot, `/guilds/${guilds[0]}/channels`, { name: `${machine}-work`, type: 0, parent_id: category.id })).id
  await t.hub.inbox.hello(machine, 'none', ['delivery-v1', 'relay-v1'])
  return bot
}
/** What each person is told of this kind while this runs. */
async function told(act: () => Promise<unknown>, kind: PushPayload['kind'] = 'mention') {
  const out: Record<string, PushPayload> = {}
  const push = vi.spyOn(t.hub.notifications, 'pushAll').mockImplementation(async (payload, only) => { if (only.userId && payload.kind === kind) out[only.userId] = payload; return { sent: 1, failed: 0 } })
  await act()
  await new Promise((done) => setTimeout(done, 50))
  await t.hub.notifications.flush()
  push.mockRestore()
  return out
}
const picture = async (device: TestDevice, path: string | undefined) => (path ? (await device.fetch(path)).status : null)
const both = () => `<@${me}> <@${friend.userId}> look`

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  me = t.config.ownerUserId
  owner = await pairedDevice(t.hub)
  const room = await t.hub.store.addGuild('Laptop Room')
  desk = await computer('desk', [t.config.guildId])
  laptop = await computer('laptop', [room.id, t.config.guildId])
  shop = (await call(desk, `/channels/${desk.project}/threads`, { name: 'Shop', type: 11 })).id
  friend = await memberDevice(t.hub, 'sam')
  for (const machine of ['desk', 'laptop']) await t.hub.machineIcons.set(machine, 'avatar', PNG)
}, 120_000)
afterEach(() => vi.restoreAllMocks())
afterAll(() => t?.cleanup())

test('an agent has the picture of its computer, for who sees that computer', async () => {
  const alerts = await told(() => call(desk, `/channels/${shop}/messages`, { content: both() }))
  expect(alerts[me]!.picture).toMatch(/^\/client\/machine-icons\/desk\/avatar\?v=\w+$/)
  expect(await picture(owner, alerts[me]!.picture)).toBe(200)
  expect(await picture(friend.device, alerts[friend.userId]!.picture)).toBe(200)
})

test('an agent of a computer a reader does not know is "Another agent" to them, with no picture', async () => {
  const alerts = await told(() => call(laptop, `/channels/${shop}/messages`, { content: both(), embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'aa', options: { threadId: shop } })}` } }] }))
  expect(alerts[me]).toMatchObject({ title: expect.stringContaining('Laptop'), picture: expect.stringMatching(/machine-icons\/laptop\/avatar/) })
  expect(alerts[friend.userId]!.title).toContain('Another agent')
  expect(alerts[friend.userId]).not.toHaveProperty('picture')
})

test('a person has their own, and before they chose one the colour the app gives them', async () => {
  const say = () => told(() => t.hub.twin.simulateUserMessage({ channelId: shop, userId: friend.userId, content: `<@${me}> hello` }))
  const before = (await say())[me]!.picture!
  expect(before).toMatch(new RegExp(`^/client/plain-faces/${ownNumber(friend.userId)}\\?v=\\w+$`))
  const face = await owner.fetch(before)
  expect([face.status, face.headers.get('content-type'), face.headers.get('cache-control')]).toEqual([200, 'image/png', 'private, max-age=31536000, immutable'])
  expect(Buffer.from(await face.arrayBuffer()).equals(PLAIN_FACES[ownNumber(friend.userId)]!)).toBe(true)
  expect((await friend.device.fetch('/client/me/avatar', { method: 'PUT', body: PNG })).status).toBeLessThan(300)
  const alert = (await say())[me]!
  expect(alert.picture).toMatch(new RegExp(`^/client/avatars/${friend.userId}\\?v=`))
  expect(await picture(owner, alert.picture)).toBe(200)
})

test('a computer without a picture has the colour of its name, for who sees that computer', async () => {
  await t.hub.machineIcons.set('laptop', 'avatar', null)
  const alerts = await told(() => call(laptop, `/channels/${shop}/messages`, { content: both(), embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab', options: { threadId: shop } })}` } }] }))
  expect(alerts[me]!.picture).toMatch(new RegExp(`^/client/plain-faces/${ownNumber('laptop')}\\?v=`))
  expect(alerts[friend.userId]).not.toHaveProperty('picture')
  await t.hub.machineIcons.set('laptop', 'avatar', PNG)
})

test('there are six plain faces and no seventh, and only for who is signed in', async () => {
  for (const asked of ['6', '-1', '1.5', 'length', '']) expect((await owner.fetch(`/client/plain-faces/${asked}`)).status, asked).toBe(404)
  expect((await fetch(`${t.hub.localUrl}/client/plain-faces/0`)).status).toBeGreaterThanOrEqual(401)
})

test('of several unread messages told as one, only the newest is looked up for its picture', async () => {
  await t.hub.store.setNotificationSetting(me, shop, { level: 'all', muted_until: null })
  const ids: string[] = []
  for (const content of ['one', 'two', 'three']) ids.push((await call(desk, `/channels/${shop}/messages`, { content })).id)
  await t.hub.notifications.flush()
  const list = vi.spyOn(t.hub.machineIcons, 'list')
  const again = await t.hub.notifications.again({ kind: 'message', userId: me, channelId: shop, about: ids[0]!, key: '' } as unknown as Parameters<typeof t.hub.notifications.again>[0])
  expect(again).toMatchObject({ body: 'three (and 2 more)', picture: expect.stringMatching(/machine-icons\/desk\/avatar/) })
  expect(list).toHaveBeenCalledTimes(1)
})

test('a question has the picture of the computer it is asked on', async () => {
  const since = new Date(Date.now() + 1000).toISOString()
  const { id } = await call(desk, `/channels/${desk.project}/threads`, { name: 'Colours', type: 11 })
  const alerts = await told(async () => t.hub.notifications.hubEvent('SESSION_STATE', { id, title: 'Colours', machine: 'desk', state: 'waiting', since, ask: { text: 'Which colour?', messageId: '1' } }), 'needs_you')
  expect(alerts[me]).toMatchObject({ picture: expect.stringMatching(/machine-icons\/desk\/avatar/) })
})

test('a guest is told that something is new, without a picture', () => {
  const alert = t.hub.guests.alert({ kind: 'mention', title: 'sam in #shop', body: 'hello', tag: shop, url: '/', channel_id: shop, guild_id: null, message_id: '1', picture: '/client/avatars/1?v=a' })
  expect(alert).not.toHaveProperty('picture')
})

test('the picture is looked up only for who is told, and an alert whose picture cannot be read still comes', async () => {
  await t.hub.store.setNotificationSetting(me, shop, { level: 'mentions', muted_until: null })
  const read = vi.spyOn(t.hub.machineIcons, 'list')
  await told(() => call(desk, `/channels/${shop}/messages`, { content: 'Nobody is meant.' }))
  expect(read).not.toHaveBeenCalled()
  read.mockRejectedValue(new Error('locked'))
  const alerts = await told(() => call(desk, `/channels/${shop}/messages`, { content: both() }))
  expect(alerts[me]!.body).toContain('look')
  expect(alerts[me]).not.toHaveProperty('picture')
  expect(alerts[friend.userId]).toBeDefined()
})

test('an agent that waits for a person names its computer to whoever sees that computer, and to nobody else', async () => {
  const room = await t.hub.store.addGuild('Attic Room')
  await computer('attic', [room.id])
  const title = async (userId: string) => (await (t.hub.notifications as unknown as { question: (userId: string, summary: object) => Promise<{ title: string }> }).question(userId, { title: 'Lamps', machine: 'attic', ask: null, lastMessageId: null })).title
  expect([await title(me), await title(friend.userId)]).toEqual(['Needs you: Lamps (Attic)', 'Needs you: Lamps'])
})
