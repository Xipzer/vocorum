// Hold in a voice room (src/voice.ts): a bot there with its own user tells one person his sentence so far, and that
// person's hold is told to the bots in his room alone. It may ask how the names in what it heard are spelled. A talk with a thread's agent has its own (talk-post.test.ts).

import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Hold = { channel_id: string; user_id: string; on: boolean; fresh?: boolean }
type Bot = { credential: string; userId: string; client: Client; holds: Hold[] }

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let sam: Awaited<ReturnType<typeof memberDevice>>
let me = '', room = '', elsewhere = '', thread = '', direct = ''
const bots = {} as Record<'helper' | 'neighbour' | 'talk' | 'plain', Bot>
const open: WebSocket[] = []

async function join(device: TestDevice, channel: string, talk = false) {
  const login = device === owner ? LOGIN : 'sam@example.test'
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}${talk ? '&talk=1' : ''}`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  open.push(ws)
  const told: string[] = [], gone: { at?: number } = {}
  ws.on('message', (data, binary) => {
    const message = binary ? {} : JSON.parse(String(data))
    if (message.op === 'open' && message.text !== null) told.push(message.text)
    if (message.op === 'open' && message.text === null) gone.at = told.length
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
    ws.once('error', reject)
  })
  const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()))
  return { told, gone, keep: (on: boolean) => ws.send(JSON.stringify({ op: 'keep', on })), leave: async () => { ws.close(); await closed } }
}
const tell = async (bot: Bot, body: Record<string, unknown>) =>
  (await fetch(`${t.hub.localUrl}/hub/talk/open`, { method: 'POST', headers: { authorization: `Bot ${bot.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status
const put = (bot: Bot, channelId: string | null) => t.hub.twin.setUserVoiceChannel({ userId: bot.userId, guildId: t.config.guildId, channelId })
const settled = () => new Promise((resolve) => setTimeout(resolve, 250))

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  me = t.config.ownerUserId
  for (const name of ['helper', 'neighbour', 'talk', 'plain'] as const) {
    const { clientId, secret } = await t.hub.store.addBot(name)
    if (name !== 'plain') await t.hub.store.setBotUser(name, name, generateSnowflake)
    bots[name] = { credential: `${clientId}:${secret}`, userId: '', client: new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${t.hub.localUrl}/api`, version: '10' } }), holds: [] }
  }
  await t.hub.reload()
  for (const bot of Object.values(bots)) {
    bot.client.on('raw', (p: { t?: string; d?: Hold }) => { if (p.t === 'TALK_HOLD') bot.holds.push(p.d!) })
    const ready = new Promise<void>((resolve) => bot.client.once('clientReady', () => resolve()))
    await bot.client.login(bot.credential)
    await ready
    bot.userId = bot.client.user!.id
  }
  sam = await memberDevice(t.hub, 'sam')
  const channel = async (name: string) => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name, type: 2 } })).id as string
  room = await channel('Lounge')
  elsewhere = await channel('Library')
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Start Plans' } })
  thread = (await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Plans' } })).id
  direct = (await owner.json('/client/dms', { method: 'POST', json: { recipient_id: sam.userId } })).id
}, 90_000)

afterEach(async () => {
  for (const ws of open.splice(0)) ws.close()
  for (const bot of Object.values(bots)) if (bot.userId !== t.config.botUserId) await put(bot, null)
  await waitFor(() => t.hub.twin.voiceStates().length === 0)
  await settled()
  for (const bot of Object.values(bots)) bot.holds.length = 0
})
afterAll(async () => {
  for (const bot of Object.values(bots)) await bot.client.destroy()
  await t?.cleanup()
})

test('only a bot with its own user in that room may tell what is said there', async () => {
  const his = await join(owner, room)
  await put(bots.helper, room)
  await put(bots.neighbour, elsewhere)
  expect(await tell(bots.neighbour, { channel_id: room, text: 'From next door' })).toBe(403)
  expect(await tell(bots.plain, { channel_id: room, text: 'No user of its own' })).toBe(403)
  expect(await tell(bots.helper, { channel_id: elsewhere, text: 'Not its room' })).toBe(403)
  expect(await tell(bots.helper, { channel_id: room })).toBe(400)
  expect(await tell(bots.helper, { channel_id: room, text: 'Move the', user_id: 7 })).toBe(400)
  // The Talk bot hears talks only.
  await tell(bots.talk, { channel_id: room, text: 'From the Talk bot' })
  expect(await tell(bots.helper, { channel_id: room, text: 'Move the' })).toBe(200)
  await put(bots.helper, null)
  expect(await tell(bots.helper, { channel_id: room, text: 'It has left' })).toBe(403)
  await settled()
  expect(his.told).toEqual(['Move the'])
})

test('a sentence goes to the one who says it, never to the others there; with several and no name, to nobody', async () => {
  await put(bots.helper, room)
  const mine = await join(owner, room), sams = await join(sam.device, room)
  expect(await tell(bots.helper, { channel_id: room, text: 'Whose is it' })).toBe(200)
  expect(await tell(bots.helper, { channel_id: room, text: 'For Sam', user_id: sam.userId })).toBe(200)
  expect(await tell(bots.helper, { channel_id: room, text: 'For the owner', user_id: me })).toBe(200)
  await settled()
  expect([mine.told, sams.told]).toEqual([['For the owner'], ['For Sam']])
  // Sam goes next door: what he said here does not follow him, and the one left needs no name.
  const next = await join(sam.device, elsewhere)
  expect(await tell(bots.helper, { channel_id: room, text: 'For Sam, late', user_id: sam.userId })).toBe(200)
  expect(await tell(bots.helper, { channel_id: room, text: 'Alone' })).toBe(200)
  await settled()
  expect([mine.told, next.told]).toEqual([['For the owner', 'Alone'], []])
})

test('a hold is told to the bots in his room, and to nobody else; leaving or moving ends it', async () => {
  await put(bots.helper, room)
  await put(bots.neighbour, elsewhere)
  const his = await join(owner, room)
  const hold = (on: boolean, fresh?: true) => ({ channel_id: room, user_id: me, on, ...(fresh && { fresh }) })
  const { holds } = bots.helper
  // He comes with nothing held, whatever this bot still thinks.
  await waitFor(() => holds.length === 1)
  his.keep(true)
  his.keep(false)
  await waitFor(() => holds.length === 3)
  await his.leave()
  await settled()
  expect(holds).toEqual([hold(false, true), hold(true), hold(false)])
  holds.length = 0
  const again = await join(owner, room)
  again.keep(true)
  await waitFor(() => holds.length === 2)
  await again.leave()
  await waitFor(() => holds.length === 3)
  // On another device of his, in the same room.
  const first = await join(owner, room)
  first.keep(true)
  await waitFor(() => holds.length === 5)
  await join(owner, room)
  await waitFor(() => holds.length >= 6)
  await settled()
  expect(holds.slice(0, 6)).toEqual([hold(false, true), hold(true), hold(false, true), hold(false, true), hold(true), hold(false, true)])
  expect(holds.slice(6).some((h) => h.on)).toBe(false)
  expect([bots.neighbour.holds, bots.talk.holds, bots.plain.holds]).toEqual([[], [], []])
})

test('the last bot leaves: he is told that nobody hears his sentence, but not for a bot that comes straight back', async () => {
  await put(bots.helper, room)
  const his = await join(owner, room)
  await tell(bots.helper, { channel_id: room, text: 'Move the' })
  await put(bots.helper, null)
  await settled()
  await put(bots.helper, room)
  await new Promise((resolve) => setTimeout(resolve, 7_500))
  expect([his.told, his.gone]).toEqual([['Move the'], {}])
  await put(bots.helper, null)
  await waitFor(() => his.gone.at === 1)
}, 40_000)

test('a talk\'s hold is the Talk bot\'s alone; a call between two people has none', async () => {
  await put(bots.helper, room)
  const talk = await join(owner, thread, true)
  talk.keep(true)
  await waitFor(() => bots.talk.holds.length === 2)
  expect(bots.talk.holds).toEqual([{ channel_id: thread, user_id: me, on: false, fresh: true }, { channel_id: thread, user_id: me, on: true }])
  expect(await tell(bots.helper, { channel_id: thread, text: 'Not its talk' })).toBe(403)
  await talk.leave()
  bots.talk.holds.length = 0
  const call = await join(owner, direct)
  call.keep(true)
  for (const bot of [bots.helper, bots.talk]) await tell(bot, { channel_id: direct, text: 'In a call' })
  await settled()
  expect(call.told).toEqual([])
  expect(Object.values(bots).flatMap((bot) => bot.holds)).toEqual([])
})

test('a bot in the room has the names of what it heard spelled as they are here, for who is in it with the bot', async () => {
  await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'quillbrook-press', type: 0 } })
  const ask = async (bot: Bot, body: Record<string, unknown>) => {
    const answer = await fetch(`${t.hub.localUrl}/hub/voice-names`, { method: 'POST', headers: { authorization: `Bot ${bot.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return answer.ok ? ((await answer.json()) as { text: string }).text : answer.status
  }
  const heard = { channel_id: room, user_id: me, text: 'Is kwill brook press done yet?' }
  await put(bots.helper, room)
  expect(await ask(bots.helper, heard)).toBe(403)
  await join(owner, room)
  expect(await ask(bots.helper, heard)).toBe('Is quillbrook-press done yet?')
  expect(await ask(bots.neighbour, heard)).toBe(403)
  expect(await ask(bots.helper, { ...heard, user_id: sam.userId })).toBe(403)
  expect(await ask(bots.helper, { ...heard, text: undefined })).toBe(400)
})
