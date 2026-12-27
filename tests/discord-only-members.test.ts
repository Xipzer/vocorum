// X057: someone only on Discord, brought in by a machine's mirror, is not "offline" on Vocorum: the hub
// has no Discord presence for them (its bots do not get presences). The state says they are on Discord
// (`discord`) beside `pending`, so the app can list them apart, without a status. Someone invited here who
// has not paired yet is pending too, but not on Discord.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const GUILD = '910000000000000077'
const CHANNEL = '920000000000000077'
const FRIEND = '900000000000000077'
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let token = ''

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desktop')
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
})
afterAll(async () => { await t.cleanup() })

const put = (path: string, body: unknown) =>
  fetch(`${t.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('a person only on Discord is pending and on Discord; one invited here is pending only', async () => {
  expect((await put(`/guilds/${GUILD}`, { name: 'Friends' })).status).toBe(200)
  expect((await put(`/channels/${CHANNEL}`, { guild_id: GUILD, type: 0, name: 'general' })).status).toBe(200)
  const message = { id: '930000000000000077', channel_id: CHANNEL, author: { id: FRIEND, username: 'falcon', global_name: 'Falcon' }, content: 'hello', timestamp: new Date().toISOString() }
  expect((await put(`/messages/${message.id}`, message)).status).toBe(200)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  const users = (await owner.json('/client/state')).users as Array<{ id: string; pending?: boolean; discord?: boolean }>
  const of = (id: string) => users.find((u) => u.id === id)!
  expect(of(FRIEND)).toMatchObject({ pending: true, discord: true })
  expect(of(invite.user.id).pending).toBe(true)
  expect(of(invite.user.id).discord).toBeUndefined()
  // The owner is on Vocorum: neither.
  expect(of(t.config.ownerUserId).pending).toBeUndefined()
  expect(of(t.config.ownerUserId).discord).toBeUndefined()
})

// It has no connection here, so it stood under Offline while its computer worked. Known to be a computer's, it is that.
test('a bot brought from Discord is on Discord until the hub knows whose it is, also in a server an import made', async () => {
  const bots = { [GUILD]: '900000000000000078', '910000000000000079': '900000000000000079' }
  for (const [guild, bot] of Object.entries(bots)) {
    const channel = guild === GUILD ? CHANNEL : '920000000000000079', message = { id: guild === GUILD ? '930000000000000078' : '930000000000000079', channel_id: channel, author: { id: bot, username: `robot${bot.slice(-2)}`, bot: true }, content: 'done', timestamp: new Date().toISOString() }
    if (guild !== GUILD) {
      expect((await put(`/guilds/${guild}`, { name: 'Brought once' })).status).toBe(200)
      expect((await put(`/channels/${channel}`, { guild_id: guild, type: 0, name: 'general' })).status).toBe(200)
    }
    expect((await put(`/messages/${message.id}`, message)).status).toBe(200)
  }
  // The import asked for it: no machine is in it.
  await t.hub.store.setBotGuilds('desktop', [GUILD])
  await t.hub.reload()
  const state = async () => (await owner.json('/client/state')) as { users: Array<{ id: string; discord?: boolean; pending?: boolean }>; bot: { id: string } }
  const of = async (id: string) => (await state()).users.find((u) => u.id === id)!
  for (const bot of Object.values(bots)) expect(await of(bot)).toMatchObject({ discord: true })
  expect((await of(bots[GUILD]!)).pending).toBeUndefined()
  expect((await of(t.config.botUserId)).discord).toBeUndefined()
  await t.hub.mirror.machineBot('desktop', { discord_user_id: bots[GUILD], name: 'Robot' }, 'owner')
  expect((await of(bots[GUILD]!)).discord).toBeUndefined()
})
