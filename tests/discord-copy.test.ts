// The Discord copy switch (src/discord-copy.ts): per hub, with an override per channel or thread;
// off for a new hub, on for one that already copies Discord; machines read it and hear changes, and
// a channel its owner turned off takes no mirrored writes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { DISCORD_COPY_UPDATE } from '../src/discord-copy.ts'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const GUILD = '910000000000000101'
const CHANNEL = '920000000000000101'
const THREAD = '930000000000000101'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice
let bot: Client, token = ''
const heard: unknown[] = []

const mirror = (path: string, body: unknown) => fetch(`${t.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const message = (id: string, channel_id: string) => mirror(`/messages/${id}`, { channel_id, author: { id: '900000000000000009', username: 'someone' }, content: `hello ${id}`, timestamp: new Date().toISOString() })
const set = (scope: string, copy: boolean | null, device = owner) => device.fetch('/client/discord-copy', { method: 'PUT', json: { scope, copy } })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('desktop')
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('raw', (p: { t: string; d: unknown }) => p.t === DISCORD_COPY_UPDATE && heard.push(p.d))
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(token)
  await ready
})
afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

test('a new hub starts with the copy off, and a machine that has not learnt the switch still mirrors', async () => {
  expect(await owner.json('/client/discord-copy')).toEqual({ hub: false, channels: {} })
  expect(await (await fetch(`${t.hub.localUrl}/hub/discord-copy`, { headers: { authorization: `Bot ${token}` } })).json()).toEqual({ hub: false, channels: {} })
  // Nothing of Discord is here yet: the owner's app is told so, and offers no copy. Nobody else is told.
  expect((await owner.json('/client/state')).discord).toBe(false)
  expect(await member.json('/client/state')).not.toHaveProperty('discord')
  expect((await mirror(`/guilds/${GUILD}`, { name: 'Side Projects' })).status).toBe(200)
  expect((await mirror(`/channels/${CHANNEL}`, { guild_id: GUILD, type: 0, name: 'project' })).status).toBe(200)
  expect((await mirror(`/channels/${THREAD}`, { guild_id: GUILD, type: 11, name: 'A thread', parent_id: CHANNEL })).status).toBe(200)
  expect((await message('950000000000000101', THREAD)).status).toBe(200)
  expect((await owner.json('/client/state')).discord).toBe(true)
})

test('the owner sets it per hub and per channel; a thread follows its channel; machines hear each change', async () => {
  expect((await set('hub', true, member)).status).toBe(403)
  expect(await (await set('hub', true)).json()).toEqual({ hub: true, channels: {} })
  await waitFor(() => heard.length === 1)
  expect(await t.hub.discordCopy.copies(THREAD)).toBe(true)
  expect(await (await set(CHANNEL, false)).json()).toEqual({ hub: true, channels: { [CHANNEL]: false } })
  await waitFor(() => heard.length === 2)
  expect(heard[1]).toEqual({ hub: true, channels: { [CHANNEL]: false } })
  expect(await t.hub.discordCopy.copies(THREAD)).toBe(false)
  // Turned off there by its owner: nothing more comes in from Discord, a new thread included.
  expect((await message('950000000000000102', THREAD)).status).toBe(409)
  expect((await mirror('/channels/930000000000000102', { guild_id: GUILD, type: 11, name: 'New', parent_id: CHANNEL })).status).toBe(409)
  // A thread of its own setting wins over its channel's.
  await set(THREAD, true)
  expect((await message('950000000000000103', THREAD)).status).toBe(200)
  // Off for the whole hub stops what goes out. What people write on Discord still comes in, but not where a channel is off.
  await set('hub', false)
  await set(THREAD, null)
  expect((await message('950000000000000104', THREAD)).status).toBe(409)
  await set(CHANNEL, null)
  expect(await t.hub.discordCopy.copies(THREAD)).toBe(false)
  expect((await message('950000000000000104', THREAD)).status).toBe(200)
  expect((await mirror('/channels/930000000000000102', { guild_id: GUILD, type: 11, name: 'New', parent_id: CHANNEL })).status).toBe(200)
  await set('hub', true)
  // Back to following: null.
  await set(THREAD, null)
  await set(CHANNEL, null)
  expect(await owner.json('/client/discord-copy')).toEqual({ hub: true, channels: {} })
  expect((await set('hub', null)).status).toBe(400)
  expect((await set('920000000000009999', false)).status).toBe(404)
})

test('a hub that already copies Discord starts with the copy on', async () => {
  await t.hub.store.db.execute('DELETE FROM discord_copy')
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
  expect(t.hub.discordCopy.current).toEqual({ hub: true, channels: {} })
})
