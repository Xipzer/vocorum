// Discord presence (X057, src/presence.ts fromDiscord): a machine's Discord bot says who is online on
// Discord for a guild the hub has; the hub keeps it apart from Vocorum's own status as discord_status.
// Before this, a member copied from Discord always read offline.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, credential = '', other = '', samId = '', bot: Client
const updates: Array<{ user_id: string; status: string; discord_status?: string }> = []
const put = (body: unknown, as = credential) =>
  fetch(`${t.hub.localUrl}/hub/mirror/presences`, { method: 'PUT', headers: { authorization: `Bot ${as}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const presenceOf = async (id: string) => ((await owner.json('/client/state')).presence as Record<string, { status: string; discord_status?: string }>)[id]

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  // Someone on the hub who has never had a device, as a member copied from Discord is.
  samId = (await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })).user.id
  const a = await t.hub.store.addBot('desk'), b = await t.hub.store.addBot('laptop')
  credential = `${a.clientId}:${a.secret}`
  other = `${b.clientId}:${b.secret}`
  await t.hub.store.setBotGuilds('laptop', [(await t.hub.store.addGuild('Friends')).id])
  await t.hub.reload()
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as { t: string; d: (typeof updates)[number] }
    if (frame.t === 'PRESENCE_UPDATE') updates.push(frame.d)
  })
  await once(socket, 'open')
  // The desk's bot is connected, as a machine that sends presence is.
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(bot, 'clientReady')
  await bot.login(credential)
  await ready
}, 60_000)

afterAll(() => t?.cleanup())

test('a member online on Discord shows discord_status, apart from Vocorum status; a whole list replaces', async () => {
  expect(await presenceOf(samId)).toEqual({ user_id: samId, status: 'offline' })
  const answer = await put({ guild_id: t.config.guildId, whole: true, presences: [{ user_id: samId, status: 'online' }, { user_id: '999999999999999999', status: 'online' }] })
  expect(answer.status).toBe(200)
  // Someone not in that guild is not brought into being.
  expect(await answer.json()).toEqual({ people: 1 })
  expect(await presenceOf(samId)).toEqual({ user_id: samId, status: 'offline', discord_status: 'online' })
  await waitFor(() => (updates.some((u) => u.user_id === samId && u.discord_status === 'online') ? true : undefined))
  // A change.
  await put({ guild_id: t.config.guildId, whole: false, presences: [{ user_id: samId, status: 'idle' }] })
  expect((await presenceOf(samId))?.discord_status).toBe('idle')
  // A whole list without him: offline on Discord.
  await put({ guild_id: t.config.guildId, whole: true, presences: [] })
  expect(await presenceOf(samId)).toEqual({ user_id: samId, status: 'offline' })
})

test('only a machine in that guild speaks for it, with a valid list; its bot going away forgets it', async () => {
  expect((await put({ guild_id: t.config.guildId, whole: true, presences: [{ user_id: samId, status: 'online' }] }, other)).status).toBe(403)
  expect((await put({ guild_id: '123', whole: true, presences: [] })).status).toBe(404)
  expect((await put({ guild_id: t.config.guildId, whole: true, presences: [{ user_id: samId, status: 'away' }] })).status).toBe(400)
  // The desk's bot says Sam is on Do Not Disturb, and disconnects.
  await put({ guild_id: t.config.guildId, whole: true, presences: [{ user_id: samId, status: 'dnd' }] })
  expect((await presenceOf(samId))?.discord_status).toBe('dnd')
  await bot.destroy()
  await waitFor(async () => ((await presenceOf(samId))?.discord_status === undefined ? true : undefined), { timeout: 15_000 })
})

// batch430 P2: Discord often sends a presence's user as {id} only, so the machine's bot cannot always tell
// a bot from a person and passes the status on. The hub takes it only for people: a bot member's is dropped.
test('a status sent for a bot member of the guild is not taken', async () => {
  const botId = t.config.botUserId
  expect(await t.hub.twin.prisma.guildMember.findFirst({ where: { guildId: t.config.guildId, userId: botId } })).not.toBeNull()
  const answer = await put({ guild_id: t.config.guildId, whole: false, presences: [{ user_id: botId, status: 'online' }] })
  expect(await answer.json()).toEqual({ people: 0 })
  expect((await presenceOf(botId))?.discord_status).toBeUndefined()
})
