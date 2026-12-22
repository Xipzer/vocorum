// A press on a bot's button and a new post or channel sent with the app's attempt id happens once: asked for
// again, after a lost answer or a restart of the hub, it is given what the first did (src/attempts.ts).
import { ChannelType } from 'discord-api-types/v10'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let guild = '', general = '', forum = '', token = '', message = ''
let gateway: WebSocket | undefined
const presses: string[] = []

async function connect() {
  gateway?.terminate()
  let ready = false
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  gateway = socket
  socket.on('message', (raw) => {
    const p = JSON.parse(raw.toString()) as { op: number; t?: string; d?: Record<string, any> }
    if (p.op === 10) socket.send(JSON.stringify({ op: 2, d: { token, intents: 513, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (p.t === 'GUILD_CREATE') ready = true
    if (p.t !== 'INTERACTION_CREATE') return
    presses.push(p.d!['data'].custom_id)
    void bot(`/interactions/${p.d!['id']}/${p.d!['token']}/callback`, 'POST', { type: 4, data: { content: `press ${presses.length}` } })
  })
  await waitFor(() => ready)
}
const bot = (path: string, method: string, body: unknown) => fetch(`http://127.0.0.1:${t.hub.port}/api/v10${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.status === 204 ? null : r.json()))

async function restart({ bots = true } = {}) {
  gateway?.terminate()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
  const next = new TestDevice(t.hub)
  next.cookie = owner.cookie
  owner = next
  if (bots) await connect()
}

const post = (path: string, json: Record<string, unknown>) => owner.fetch(path, { method: 'POST', json })
const answer = async (response: Promise<Response>) => (await (await response).json()) as Record<string, any>
const count = (name: string) => t.hub.twin.prisma.channel.count({ where: { name } })
const button = { type: 1, components: [{ type: 2, style: 1, label: 'Go', custom_id: 'go' }] }
const press = (attempt?: string) => ({ type: 'button', channelId: general, messageId: message, customId: 'go', ...(attempt && { attempt }) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  guild = t.config.guildId
  const added = await t.hub.store.addBot('sample-worker')
  token = `${added.clientId}:${added.secret}`
  await t.hub.reload()
  general = (await owner.json('/client/state')).channels.find((c: { name: string; guild_id: string }) => c.name === 'general' && c.guild_id === guild).id
  forum = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'ideas', type: ChannelType.GuildForum } })).id
  await connect()
  message = ((await bot(`/channels/${general}/messages`, 'POST', { content: 'Ready?', components: [button] })) as { id: string }).id
})
afterAll(async () => {
  gateway?.terminate()
  await t?.cleanup()
})

test('the app is told that the hub knows an attempt again', async () => {
  expect((await owner.json('/client/state')).features).toContain('attempts')
})

test("a press again under the same attempt is the first press, also after a restart and once the buttons are gone", async () => {
  const first = await answer(post('/client/interactions', press('press-1')))
  expect(first).toMatchObject({ acknowledged: true, data: { content: 'press 1' } })
  await bot(`/channels/${general}/messages/${message}`, 'PATCH', { components: [] })
  expect(await answer(post('/client/interactions', press('press-1')))).toEqual(first)
  await restart()
  expect(await answer(post('/client/interactions', press('press-1')))).toEqual(first)
  expect((await post('/client/interactions', press('press-2'))).status).toBe(400)
  await bot(`/channels/${general}/messages/${message}`, 'PATCH', { components: [button] })
  expect(presses.length).toBe(1)
})

test('two at once are one press; without an attempt, or with a new one, each is its own', async () => {
  const before = presses.length
  const [a, b] = await Promise.all([post('/client/interactions', press('press-3')), post('/client/interactions', press('press-3'))])
  expect(await a.json()).toEqual(await b.json())
  expect(presses.length).toBe(before + 1)
  for (const body of [press(), press(), press('press-4')]) expect((await post('/client/interactions', body)).status).toBe(200)
  expect(presses.length).toBe(before + 4)
})

test('another press under the same attempt is refused', async () => {
  const before = presses.length
  expect((await post('/client/interactions', { ...press('press-3'), type: 'select', values: ['x'] })).status).toBe(409)
  expect(presses.length).toBe(before)
})

test('a new post is made once, and one the hub stopped in the middle of gets its message', async () => {
  const body = { name: 'One post', content: 'Do the work', attempt: 'post-1' }
  const first = await answer(post(`/client/channels/${forum}/threads`, body))
  await restart()
  const second = await answer(post(`/client/channels/${forum}/threads`, body))
  expect(second.thread).toMatchObject({ id: first.thread.id, name: 'One post', owner_id: t.config.ownerUserId, parent_id: forum })
  expect(second.message).toMatchObject({ id: first.message.id, content: 'Do the work' })
  expect(await count('One post')).toBe(1)

  await t.hub.twin.prisma.message.delete({ where: { id: first.message.id } })
  const third = await answer(post(`/client/channels/${forum}/threads`, body))
  expect([third.thread.id, third.message.content]).toEqual([first.thread.id, 'Do the work'])
  expect(await count('One post')).toBe(1)

  expect((await post(`/client/channels/${forum}/threads`, { ...body, content: 'Something else' })).status).toBe(409)
  await post(`/client/channels/${forum}/threads`, { ...body, attempt: 'post-2' })
  expect(await count('One post')).toBe(2)
})

test('a new channel is made once, with its permissions', async () => {
  const body = { name: 'made-once', type: 0, permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: '1024' }], attempt: 'channel-1' }
  const [a, b] = await Promise.all([answer(post(`/client/guilds/${guild}/channels`, body)), answer(post(`/client/guilds/${guild}/channels`, body))])
  await restart()
  const c = await answer(post(`/client/guilds/${guild}/channels`, body))
  expect([b.id, c.id]).toEqual([a.id, a.id])
  expect(c).toMatchObject({ name: 'made-once', permission_overwrites: a.permission_overwrites })
  expect(await count('made-once')).toBe(1)
})

test('a message has one thread: starting it again opens that one, under any name', async () => {
  const path = `/client/channels/${general}/messages/${message}/threads`
  const first = await answer(post(path, { name: 'From a message' }))
  expect((await answer(post(path, { name: 'From a message' }))).id).toBe(first.id)
  expect((await answer(post(path, { name: 'Another name' }))).id).toBe(first.id)
  expect(await count('Another name')).toBe(0)
  expect(await count('From a message')).toBe(1)
})

test('a press just after the hub starts waits for the bot, which connects a few seconds later', async () => {
  await restart({ bots: false })
  const before = presses.length
  const pressed = answer(post('/client/interactions', press('press-early')))
  await new Promise((resolve) => setTimeout(resolve, 3500))
  await connect()
  expect(await pressed).toMatchObject({ acknowledged: true, type: 4 })
  expect(presses.length).toBe(before + 1)
})
