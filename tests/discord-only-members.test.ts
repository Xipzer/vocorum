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
