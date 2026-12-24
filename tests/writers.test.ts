// Who speaks in a bot's message that is not the chat's own agent (src/writers.ts): by the credential and by what Kimaki
// writes into it, only from a full computer, and only as far as the reader may know. The contacts it leaves (links.ts).
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { WebSocket } from 'ws'
import { saveConfig } from '../src/config.ts'
import { envelopeSource, sourceLines } from '../src/writers.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type Bot = { token: string; machine: string; project: string }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice
let desk: Bot, laptop: Bot, kiosk: Bot, shop = '', login = '', sign = ''
let roomId = ''

const call = async ({ token }: Bot, path: string, json?: unknown, method = json === undefined ? 'GET' : 'POST') => {
  const response = await fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, ...(json !== undefined && { body: JSON.stringify(json) }) })
  const text = await response.text()
  if (response.status >= 300) throw new Error(`${path} ${response.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function computer(machine: string, guilds: string[]): Promise<Bot> {
  const minted = await t.hub.store.addBot(machine)
  await t.hub.store.setBotGuilds(machine, guilds)
  const bot = { token: `${minted.clientId}:${minted.secret}`, machine, project: '' }
  await t.hub.reload()
  const category = await call(bot, `/api/v10/guilds/${guilds[0]}/channels`, { name: `Kimaki ${machine}`, type: 4 })
  bot.project = (await call(bot, `/api/v10/guilds/${guilds[0]}/channels`, { name: `${machine}-work`, type: 0, parent_id: category.id })).id
  await t.hub.inbox.hello(machine, 'none', ['delivery-v1', 'relay-v1'])
  return bot
}
const thread = async (bot: Bot, name: string) => (await call(bot, `/api/v10/channels/${bot.project}/threads`, { name, type: 11 })).id as string
const post = (bot: Bot, channel: string, body: object) => call(bot, `/api/v10/channels/${channel}/messages`, body)
const envelope = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'aa', options })}` } }] })
const writer = async (device: TestDevice, channel: string, id: string) => (await device.json(`/client/channels/${channel}/messages`)).messages.find((m: { id: string }) => m.id === id).author.writer

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const [room, corner] = [await t.hub.store.addGuild('Laptop Room'), await t.hub.store.addGuild('Kiosk Corner')]
  roomId = room.id
  t.config.semiTrusted = ['kiosk']
  saveConfig(t.paths, t.config)
  desk = await computer('desk', [t.config.guildId, room.id])
  laptop = await computer('laptop', [room.id, t.config.guildId])
  kiosk = await computer('kiosk', [corner.id])
  ;[shop, login, sign] = [await thread(desk, 'Shop'), await thread(laptop, 'Login'), await thread(kiosk, 'Sign')]
  friend = (await memberDevice(t.hub, 'friend')).device
}, 120_000)
afterAll(() => t?.cleanup())

test('an envelope: the computer that sent it, and the thread it names', async () => {
  const { id, author } = await post(desk, login, { content: 'is it done?', ...envelope({ threadId: login, sourceThreadId: shop, sourceMachine: 'somebody-else' }) })
  expect(author.writer).toEqual({ machine: 'desk', thread: shop })
  expect(await writer(owner, login, id)).toEqual({ machine: 'desk', thread: shop })
  // Without a session it says no thread.
  expect((await post(desk, login, { content: 'hello', ...envelope({ threadId: login }) })).author.writer).toEqual({ machine: 'desk' })
  // An edit keeps it.
  await call(desk, `/api/v10/channels/${login}/messages/${id}`, { content: 'is it done now?' }, 'PATCH')
  expect(await writer(owner, login, id)).toEqual({ machine: 'desk', thread: shop })
})

test('a prompt the chat\'s own bot writes out: by the line under it', async () => {
  const said = (from: string) => `-# » **CLI:** is it done?\n-# from ${from}`
  // The name a computer has for itself need not be the hub's: its thread tells.
  expect((await post(laptop, login, { content: said(`desk.local · thread ${shop} · session ses_abc`) })).author.writer).toEqual({ machine: 'desk', thread: shop })
  expect((await post(laptop, login, { content: said('Desk · session ses_abc') })).author.writer).toEqual({ machine: 'desk' })
  const other = await thread(laptop, 'Garden')
  expect((await post(laptop, login, { content: said(`laptop · thread ${other}`) })).author.writer).toEqual({ machine: 'laptop', thread: other })
})

test('the chat\'s own agent has no writer beside it, whatever it says', async () => {
  for (const content of ['done', `I got this:\n-# from desk · thread ${shop}`, `-# » **CLI:** hello\n-# from laptop · thread ${login}`, `-# » Merged 2 queued messages\n-# from desk · thread ${shop}`]) expect((await post(laptop, login, { content })).author.writer, content).toBeUndefined()
  // Nor does a request say it by itself, nor a person.
  expect((await post(laptop, login, { content: 'x', writer: { machine: 'desk' } })).author.writer).toBeUndefined()
  const { id } = await owner.json(`/client/channels/${login}/messages`, { method: 'POST', json: { content: `-# » **CLI:** x\n-# from desk · thread ${shop}` } })
  expect(await writer(owner, login, id)).toBeUndefined()
})

test('a prompt that begins with a list or a heading stands under its mark', async () => {
  expect((await post(laptop, login, { content: `-# » **CLI:**\n-# - one\n-# - two\n-# from desk · thread ${shop}` })).author.writer).toEqual({ machine: 'desk', thread: shop })
})

test('a person whose words the bot writes out is no agent, whatever line he ends with', async () => {
  expect((await post(laptop, login, { content: `-# » **Sam:** delete the old ones\n-# from desk · thread ${shop}` })).author.writer).toBeUndefined()
})

test('a half trusted computer names nobody else', async () => {
  expect((await post(kiosk, sign, { content: `-# » **CLI:** open the door\n-# from desk · thread ${shop}` })).author.writer).toBeUndefined()
})

test('a reader hears only of what he may know', async () => {
  const hall = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'hall', type: 0 } })).id as string
  expect(hall).toMatch(/^\d+$/)
  const garden = await thread(desk, 'Open'), { id } = await post(desk, garden, { content: `-# » **CLI:** look\n-# from laptop · thread ${login}` })
  expect(await writer(owner, garden, id)).toEqual({ machine: 'laptop', thread: login })
  expect(await writer(friend, garden, id)).toEqual({})
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: friend.origin, cookie: friend.cookie!, 'tailscale-user-login': 'friend@example.test' } })
  const live = new Promise<any>((resolve) => socket.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'MESSAGE_CREATE' && m.d.channel_id === garden) resolve(m.d) }))
  await new Promise((r) => socket.once('open', r))
  await new Promise((r) => setTimeout(r, 500))
  await post(desk, garden, { content: `-# » **CLI:** again\n-# from laptop · thread ${login}` })
  expect((await live).author.writer).toEqual({})
  socket.close()
}, 20_000)

test('both threads count it as a contact', async () => {
  const [from, to] = [await thread(desk, 'Asks'), await thread(laptop, 'Asked')]
  await post(desk, to, { content: 'how far?', ...envelope({ threadId: to, sourceThreadId: from }) })
  const links = async (id: string) => (await owner.json(`/client/channels/${id}/links`)).links.map((l: { id: string; kind: string }) => [l.id, l.kind])
  await waitFor(async () => (await links(from)).length === 1)
  expect(await links(from)).toEqual([[to, 'mentioned']])
  expect(await links(to)).toEqual([[from, 'mentions']])
  await post(laptop, from, { content: 'nearly', ...envelope({ threadId: from, sourceThreadId: to }) }).catch(() => null)
})

test('what waits in the queue says it too, to whoever may know', async () => {
  const at = await thread(laptop, 'Busy')
  await post(laptop, at, { content: 'on it' })
  await waitFor(async () => t.hub.sessions.summaryOf(at)?.machine === 'laptop')
  const online = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }), up = once(online, 'clientReady')
  await online.login(laptop.token)
  await up
  await call(laptop, '/hub/hello', { features: ['delivery'] })
  const from = { kind: 'agent', name: 'CLI', thread: shop, machine: 'desk.local' }
  await call(laptop, `/hub/queues/${at}`, { seq: 1, items: [{ id: 'a', text: 'next', queuedAt: Date.now(), from }, { id: 'b', text: 'mine', queuedAt: Date.now(), from: { kind: 'agent', name: 'CLI', thread: at } }] }, 'PUT')
  const list = async (device: TestDevice) => (await device.json(`/client/threads/${at}/queue`)).items.map((i: { from: object }) => i.from)
  expect(await list(owner)).toEqual([{ kind: 'agent', name: 'CLI', writer: { machine: 'desk', thread: shop } }, { kind: 'agent', name: 'CLI' }])
  // Who may read there and not what the desk has.
  expect((await t.hub.queues.readFor('1300000000000000009', at)).items[0]!.from).toEqual({ kind: 'agent', name: 'CLI', writer: {} })
  await online.destroy()
})

test('a post without any mark, also in the project itself: the computer whose credential it is', async () => {
  const at = await thread(desk, 'Rolls')
  expect((await post(desk, at, { content: 'Printed.' })).author.writer).toBeUndefined()
  for (const channel of [at, desk.project]) {
    const { id } = await post(laptop, channel, { content: 'How many rolls are left?' })
    expect(await writer(owner, channel, id)).toEqual({ machine: 'laptop' })
  }
})

test('in a channel of nobody, the thread stays with the computer that works in it, whoever writes there', async () => {
  const feed = t.hub.sessions.activity, seq = { desk: 0, laptop: 0 }, epochs = { desk: feed.hello('desk'), laptop: feed.hello('laptop') }
  const runs = (machine: 'desk' | 'laptop', ...ids: string[]) => feed.report(machine, { epoch: epochs[machine], seq: ++seq[machine], threads: ids.map((id) => ({ id, running: true, workers: false, waiting: false })) })
  runs('desk')
  runs('laptop')
  const { id: lobby } = await call(desk, `/api/v10/guilds/${roomId}/channels`, { name: 'lobby', type: 0 })
  // The laptop's agent begins it with a question; the desk's takes it and answers.
  const { id: at } = await call(laptop, `/api/v10/channels/${lobby}/threads`, { name: 'Till roll', type: 11 })
  await post(laptop, at, { content: 'How many are left?' })
  runs('desk', at)
  const answer = await post(desk, at, { content: 'Four.' })
  runs('desk')
  const asked = [await post(laptop, at, { content: 'And at the back?' }), await post(laptop, at, { content: 'Hello?' })]
  expect((await t.hub.inbox.machineIn(at)).machine).toBe('desk')
  expect(await writer(owner, at, answer.id)).toBeUndefined()
  for (const message of asked) expect(await writer(owner, at, message.id)).toEqual({ machine: 'laptop' })
})

// One rule for all places that name an author: what a reader may not know of the writer is left out there too.
test('every list says who wrote it: the thread\'s last line, pins, bookmarks, reminders, Search, the Inbox', async () => {
  const at = await thread(desk, 'Shelf'), by = { machine: 'laptop', thread: login }
  await post(desk, at, { content: 'The shelf is up.' })
  const { id } = await post(laptop, at, { content: `<@${t.config.ownerUserId}> the walnut boards fit`, ...envelope({ threadId: at, sourceThreadId: login }) })
  const remind = { kind: 'reminder', channel_id: at, message_id: id, at: Date.now() + 3_600_000 }
  const everywhere = async (device: TestDevice) => {
    await device.json(`/client/bookmarks/${at}/${id}`, { method: 'PUT' })
    await device.json('/client/schedules', { method: 'POST', json: remind })
    return {
      pins: (await device.json(`/client/channels/${at}/pins`)).messages[0].author.writer,
      bookmarks: (await device.json('/client/bookmarks')).bookmarks[0].message.author.writer,
      reminders: (await device.json('/client/schedules')).schedules.find((x: { message_id: string }) => x.message_id === id).message.author.writer,
      search: (await device.json('/client/search?q=walnut')).results[0].message.author.writer,
    }
  }
  const last = async (device: TestDevice) => (await device.json('/client/state')).threads.find((c: { id: string }) => c.id === at).last_message
  expect(await last(owner)).toMatchObject({ id, writer: by })
  expect((await last(friend)).writer).toEqual({})
  await owner.json(`/client/channels/${at}/pins/${id}`, { method: 'PUT' })
  expect(await everywhere(owner)).toEqual({ pins: by, bookmarks: by, reminders: by, search: by })
  expect(await everywhere(friend)).toEqual({ pins: {}, bookmarks: {}, reminders: {}, search: {} })
  expect((await owner.json('/client/inbox')).mentions.find((m: { message: { id: string } }) => m.message.id === id).message.author.writer).toEqual(by)
})

test('who may not know where words come from is not told by their envelope or the line under them either', async () => {
  const at = await thread(desk, 'Shelf'), hidden = login
  const seen = async (device: TestDevice, id: string) => (await device.json(`/client/channels/${at}/messages`)).messages.find((m: { id: string }) => m.id === id)
  const asked = await post(laptop, at, { content: 'Is it dry?', ...envelope({ question: 'q-1', asker: { thread: hidden, name: 'The surprise', computer: 'laptop' } }) })
  const told = await post(laptop, at, { content: 'Yes.', ...envelope({ answers: { id: 'q-2', thread: hidden, state: 'answered' } }) })
  const sent = await post(laptop, at, { content: 'By the way', ...envelope({ sourceThreadId: hidden, sourceMachine: 'laptop', sourceSessionId: 'ses_abc' }) })
  const line = `-# from laptop · thread ${hidden} · session ses_abc`
  const written = await post(desk, at, { content: `-# » **CLI:** and this\n${line}` })
  const forward = (id: string) => owner.json(`/client/channels/${at}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: at, message_id: id } } })
  const carried = [await forward(asked.id), await forward(written.id)]
  const options = (m: any) => JSON.parse(m.embeds[0].footer.text.replace('kimaki-send-v2:', '')).options
  expect(options(await seen(friend, asked.id))).toEqual({ question: 'q-1' })
  expect(options(await seen(friend, told.id))).toEqual({ answers: { id: 'q-2', state: 'answered' } })
  expect(options(await seen(friend, sent.id))).toEqual({})
  expect((await seen(friend, written.id)).content).toBe('-# » **CLI:** and this')
  const all = JSON.stringify([(await friend.json(`/client/channels/${at}/messages`)), (await friend.json('/client/state')).threads.find((c: { id: string }) => c.id === at)])
  for (const word of ['The surprise', hidden, 'ses_abc']) expect(all).not.toContain(word)
  const inside = async (device: TestDevice, i: number) => (await seen(device, carried[i]!.id)).message_snapshots[0].message
  expect(options(await inside(friend, 0))).toEqual({ question: 'q-1' })
  expect((await inside(friend, 1)).content).toBe('-# » **CLI:** and this')
  // The hub's owner has it whole.
  expect((await inside(owner, 1)).content).toContain(line)
  expect(options(await seen(owner, asked.id)).asker.name).toBe('The surprise')
  expect((await seen(owner, written.id)).content).toContain(line)
})

test('nor by queued prompts taken together, the cut last line of a long one, or the answer to a forward of his own', async () => {
  const at = await thread(desk, 'Loft'), line = `-# from laptop · thread ${login} · session ses_abc`
  const list = async (device: TestDevice) => (await device.json(`/client/channels/${at}/messages`)).messages as any[]
  const last = async (device: TestDevice) => (await device.json('/client/state')).threads.find((c: { id: string }) => c.id === at).last_message.content as string
  const merged = await post(desk, at, { content: `-# » Merged 2 queued messages\n-# **CLI** 10:31: is it dry?\n${line} (with a.png)\n-# **Sam** 10:32: and warm?` })
  expect((await list(friend)).find((m) => m.id === merged.id).content).not.toMatch(/laptop|ses_abc/)
  expect((await list(friend)).find((m) => m.id === merged.id).content).toContain('and warm?')
  expect(await last(friend)).not.toContain('laptop')
  const sent = await friend.json(`/client/channels/${at}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: at, message_id: merged.id } } })
  expect(JSON.stringify(sent)).not.toMatch(/laptop|ses_abc/)
  const edited = await friend.json(`/client/channels/${at}/messages/${sent.id}`, { method: 'PATCH', json: { content: 'look' } })
  expect(edited.content).toBe('look')
  expect(JSON.stringify(edited)).not.toMatch(/laptop|ses_abc/)
  // The cut falls in the middle of the line.
  await post(desk, at, { content: `-# » **CLI:** ${'word '.repeat(33)}\n${line}` })
  expect(await last(friend)).toMatch(/word$/)
})

test('a footer that is no text stops no list', async () => {
  const at = await thread(desk, 'Attic')
  await t.hub.twin.prisma.message.update({ where: { id: (await post(desk, at, { content: 'hi', embeds: [{ footer: { text: 'x' } }] })).id }, data: { embeds: JSON.stringify([{ footer: { text: 5 } }]) } })
  for (const device of [owner, friend]) expect((await device.json(`/client/channels/${at}/messages`)).messages.map((m: { content: string }) => m.content)).toContain('hi')
})

test('when a thread\'s last message goes, the one before it comes with its writer, to whoever may know', async () => {
  const at = await thread(desk, 'Bench')
  await post(laptop, at, { content: 'Is it level?', ...envelope({ threadId: at, sourceThreadId: login }) })
  const { id } = await post(desk, at, { content: 'It is.' })
  const gone = async (device: TestDevice, user: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': user } })
    await once(socket, 'open')
    const heard = new Promise<any>((resolve) => socket.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'MESSAGE_DELETE' && m.d.id === id) { socket.close(); resolve(m.d.last_message) } }))
    return { heard }
  }
  const [his, theirs] = [await gone(owner, LOGIN), await gone(friend, 'friend@example.test')]
  await new Promise((r) => setTimeout(r, 500))
  await call(desk, `/api/v10/channels/${at}/messages/${id}`, undefined, 'DELETE')
  expect(await his.heard).toMatchObject({ content: 'Is it level?', writer: { machine: 'laptop', thread: login } })
  expect(await theirs.heard).toMatchObject({ content: 'Is it level?', writer: {} })
}, 20_000)

test('a longer list does not ask more often which computers its reader may know', async () => {
  const lines = async () => {
    const asked = vi.spyOn(t.hub, 'visibleMachines')
    try {
      const { threads } = await friend.json('/client/state')
      return { lines: threads.filter((c: { last_message?: { writer?: object } }) => c.last_message?.writer).length, asked: asked.mock.calls.length }
    } finally { asked.mockRestore() }
  }
  const more = async (...names: string[]) => {
    for (const name of names) await post(laptop, await thread(desk, name), { content: 'Seasoned.', ...envelope({ threadId: login, sourceThreadId: login }) })
    return lines()
  }
  const few = await more('Oak'), many = await more('Ash', 'Elm', 'Fir', 'Yew')
  expect(many.lines).toBe(few.lines + 4)
  expect(many.asked).toBe(few.asked)
})

test('the marks themselves', () => {
  expect(envelopeSource('[]')).toBeNull()
  expect(envelopeSource(JSON.stringify([{ footer: { text: 'about kimaki-send-v2:' } }]))).toBeNull()
  expect(envelopeSource(JSON.stringify([{ footer: { text: 'kimaki-send-v2:{"cut' } }]))).toEqual({})
  expect(sourceLines('-# from the garden')).toEqual([])
})

test('a bot with a user of its own is told at once that no other computer takes what it sends', async () => {
  const own = await computer('shed', [t.config.guildId, roomId])
  await t.hub.store.setBotUser('shed', 'Shed', () => '1300000000000000001')
  await t.hub.reload()
  const refusal = await post(own, login, { content: 'is it done?', ...envelope({ threadId: login }) }).then(() => '', String)
  expect(refusal).toMatch(/403 .*The agents of .{0,2}shed.{0,2} cannot write to the agent of this chat.*Nothing was sent/)
  expect(refusal).not.toContain('laptop')
  expect(JSON.stringify(await owner.json(`/client/channels/${login}/messages`))).not.toContain('shed')
  // To its own, and as an ordinary message, as ever.
  await post(own, own.project, { content: 'to mine', ...envelope({ channelId: own.project }) })
  await post(own, login, { content: 'hello' })
}, 30_000)

test('a thread has as many contacts for a person as he may see', async () => {
  const at = await thread(desk, 'Shed'), beside = await thread(desk, 'Fence')
  const counted = async (device: TestDevice) => (await device.json('/client/state')).links[at] ?? 0
  await post(desk, at, { content: `see <#${beside}>` })
  await post(desk, at, { content: `see <#${login}>` })
  await expect.poll(() => counted(owner)).toBe(2)
  expect(await counted(friend)).toBe(1)
  expect((await friend.json(`/client/channels/${at}/links`)).links).toHaveLength(1)
})
