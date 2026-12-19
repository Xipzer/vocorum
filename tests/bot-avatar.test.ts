// A machine bot with its own user sets its own picture the Discord way: PATCH /users/@me with
// { avatar: data URI } (discord.js client.user.setAvatar), so the Talk bot and others show their faces,
// not a default. The shared bot, used by every machine, may not change itself; and only the avatar
// can be changed this way.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { snowflake } from '../src/config.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const clients: Client[] = []
// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function connect(machine: string) {
  const bot = await t.hub.store.addBot(machine)
  return `${bot.clientId}:${bot.secret}`
}
async function login(token: string) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  clients.push(client)
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  return client
}
const patchMe = (token: string, body: unknown) =>
  fetch(`${t.hub.localUrl}/api/v10/users/@me`, { method: 'PATCH', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
}, 60_000)

afterAll(async () => {
  for (const c of clients) await c.destroy()
  await t?.cleanup()
})

test('a bot with its own user sets its picture with setAvatar; everyone sees it', async () => {
  const token = await connect('helper')
  await t.hub.store.setBotUser('helper', 'Helper', snowflake)
  await t.hub.reload()
  const id = (await t.hub.store.botUsers()).get('helper')!.userId
  const updates: Array<{ id: string; avatar: string | null }> = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as { t: string; d: { id: string; avatar: string | null } }
    if (frame.t === 'USER_UPDATE') updates.push(frame.d)
  })
  await once(socket, 'open')
  const helper = await login(token)
  expect(helper.user!.avatar).toBeNull()
  await helper.user!.setAvatar(`data:image/png;base64,${PNG.toString('base64')}`)
  expect(helper.user!.avatar).toMatch(/^[0-9a-f]{32}$/)
  const user = ((await owner.json('/client/state')).users as Array<{ id: string; avatar: string | null }>).find((u) => u.id === id)
  expect(user?.avatar).toBe(helper.user!.avatar)
  const picture = await owner.fetch(`/client/avatars/${id}`)
  expect(picture.status).toBe(200)
  expect(Buffer.from(await picture.arrayBuffer()).equals(PNG)).toBe(true)
  await waitFor(() => (updates.some((u) => u.id === id && u.avatar === helper.user!.avatar) ? true : undefined))
  socket.close()
  // Not an image, or anything but the avatar: refused.
  expect((await patchMe(token, { avatar: 'data:image/png;base64,aGVsbG8=' })).status).toBe(400)
  expect((await patchMe(token, { username: 'Someone else' })).status).toBe(400)
  // Back to the default picture.
  await helper.user!.setAvatar(null)
  expect(helper.user!.avatar).toBeNull()
  expect((await owner.fetch(`/client/avatars/${id}`)).status).toBe(404)
})

test('the shared bot cannot change its own picture: every machine is that user', async () => {
  const token = await connect('desk-pc')
  await t.hub.reload()
  expect((await patchMe(token, { avatar: `data:image/png;base64,${PNG.toString('base64')}` })).status).toBe(403)
  const shared = (await t.hub.twin.prisma.user.findUnique({ where: { id: t.config.botUserId } }))!
  expect(shared.avatar).toBeNull()
})
