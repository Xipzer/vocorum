// A bot that registers its slash commands after a browser loaded the hub: the browser hears the
// guild's new list at once, so '/' offers them without a reload.

import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { DiscordRest } from '../src/discord/rest.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Heard = { t: string; d: { guild_id?: string; commands?: Array<{ name: string }> } }
let t: Awaited<ReturnType<typeof startTestHub>>
let rest: DiscordRest
let socket: WebSocket
const heard: Heard[] = []

beforeAll(async () => {
  t = await startTestHub()
  const bot = await t.hub.store.addBot('desk')
  await t.hub.reload()
  rest = new DiscordRest(`${bot.clientId}:${bot.secret}`, `${t.hub.localUrl}/api/v10`)
  const owner = await pairedDevice(t.hub)
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => heard.push(JSON.parse(String(raw)) as Heard))
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject))
}, 60_000)

afterAll(async () => {
  socket?.close()
  await t?.cleanup()
})

const last = () => heard.filter((e) => e.t === 'GUILD_APPLICATION_COMMANDS_UPDATE').at(-1)

test('a command a bot creates, edits or deletes later reaches an open browser as the guild\'s new list', async () => {
  const base = `/applications/${t.config.botUserId}/guilds/${t.config.guildId}/commands`
  const created = (await rest.call<{ id: string }>('POST', base, { name: 'login', description: 'Connect your AI plan', type: 1 })).data!
  await waitFor(() => last()?.d.commands?.some((c) => c.name === 'login'))
  expect(last()!.d.guild_id).toBe(t.config.guildId)

  await rest.call('PATCH', `${base}/${created.id}`, { name: 'connect' })
  await waitFor(() => last()?.d.commands?.some((c) => c.name === 'connect'))

  await rest.call('PUT', base, [{ name: 'model', description: 'Pick a model', type: 1 }, { name: 'abort', description: 'Stop', type: 1 }])
  await waitFor(() => last()?.d.commands?.length === 2)
  expect(last()!.d.commands!.map((c) => c.name).sort()).toEqual(['abort', 'model'])

  const listed = (await rest.call<Array<{ id: string; name: string }>>('GET', base)).data!
  await rest.call('DELETE', `${base}/${listed.find((c) => c.name === 'abort')!.id}`)
  await waitFor(() => last()?.d.commands?.length === 1)
})

test('a bot that sends its list again keeps the ids of the commands it had', async () => {
  const base = `/applications/${t.config.botUserId}/guilds/${t.config.guildId}/commands`
  const put = async (...names: string[]) =>
    (await rest.call<Array<{ id: string; name: string }>>('PUT', base, names.map((name) => ({ name, description: 'Stop', type: 1 })))).data!.map((c) => c.id)
  const [abort, model] = await put('abort', 'model')
  const again = await put('model', 'fork', 'abort')
  expect([again[0], again[2]]).toEqual([model, abort])
  expect(new Set(again).size).toBe(3)
  expect((await rest.call<Array<{ id: string }>>('GET', base)).data!.map((c) => c.id).sort()).toEqual([...again].sort())
})
