// Messages that waited and went to an agent as one are written out once more in one message. The hub says which of them stand
// nowhere else in the chat (src/merged.ts): on every page, as it comes, and to each reader only what he may know.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { mergedParts } from '../src/source-line.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

type Bot = { token: string; machine: string; project: string }
type Sent = { id: string; content: string; unsaid?: Array<{ part: number; writer?: { machine?: string; thread?: string } }> }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice, desk: Bot, laptop: Bot, login = ''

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
  return bot
}
const thread = async (bot: Bot, name: string) => (await call(bot, `/api/v10/channels/${bot.project}/threads`, { name, type: 11 })).id as string
const post = (channel: string, content: string, more: object = {}): Promise<Sent> => call(desk, `/api/v10/channels/${channel}/messages`, { content, ...more })
/** What a person wrote there himself. */
const say = (channelId: string, content: string, more: object = {}) => t.hub.twin.simulateUserMessage({ channelId, userId: t.config.ownerUserId, content, ...more })
const page = async (channel: string, device = owner) => (await device.json(`/client/channels/${channel}/messages`)).messages as Sent[]
const unsaid = async (channel: string, id: string, device = owner) => (await page(channel, device)).find((m) => m.id === id)!.unsaid
const clock = (ago = 0) => new Date(Date.now() - ago * 60_000).toISOString().slice(11, 16)
/** As Kimaki writes them out (src/queue.ts hubEcho). */
const merged = (...parts: Array<[string, string?]>) => [`-# » Merged ${parts.length} queued messages`, ...parts.map(([words, who = 'CLI']) => `-# **${who}** ${clock()}: ${words}`)].join('\n')
const LONG = Array.from({ length: 200 }, (_, i) => `Shelf ${i + 1} is dry.`).join(' ')

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const room = await t.hub.store.addGuild('Laptop Room')
  desk = await computer('desk', [t.config.guildId])
  laptop = await computer('laptop', [room.id, t.config.guildId])
  login = await thread(laptop, 'Login')
  friend = (await memberDevice(t.hub, 'friend')).device
}, 120_000)
afterAll(() => t?.cleanup())

test('each of them, with whose it is and when; none where words look like the beginning of one', () => {
  expect(mergedParts('-# » Merged 2 queued messages\n-# **CLI** 10:31: is it dry?\n-# from laptop · thread 1500000000000000001 (with a.png)\n-# **Sam** 10:32: and warm?\n\n-# Merged into one queued message')).toEqual([
    { who: 'CLI', clock: '10:31', words: 'is it dry?\n-# from laptop · thread 1500000000000000001 (with a.png)' }, { who: 'Sam', clock: '10:32', words: 'and warm?\n\n-# Merged into one queued message' },
  ])
  expect(mergedParts('-# » Queued message\n-# **CLI** 9:05: is it dry?')).toEqual([{ who: 'CLI', clock: '9:05', words: 'is it dry?' }])
  for (const other of ['-# » Merged 1 queued messages\n-# **CLI** 10:31: a\n-# **CLI** 10:32: b', '-# » **CLI:** is it dry?', 'Merged 2 queued messages', '-# » Queued message sent', 'It is dry.']) expect(mergedParts(other), other).toBe(null)
})

test('nothing of it is new: a person wrote his here, and the bot wrote an agent\'s out as it came', async () => {
  const at = await thread(desk, 'Shop'), line = `-# from laptop · thread ${login} · session ses_example`
  // The marks of code, a heading set bold, empty lines and what Kimaki says under it are no words.
  await post(at, `-# » **CLI:** is \`it\` dry?\n${line}\n-# Merged into one queued message`)
  await post(at, `-# » **CLI:**\n-# **Two things**\n-# - the roof\n-# - the door\n-# Queued at position 2. Remove it with /clear-queue position:2`)
  await post(at, '', { embeds: [{ description: 'The key is *under* the mat.', footer: { text: 'kimaki-send-v2:{"requestId":"aa","options":{}}' } }] })
  await say(at, 'and warm?')
  await say(at, '', { attachments: [{ id: '901', filename: 'roof.png', size: 9, url: 'https://example.com/roof.png', proxy_url: 'https://example.com/roof.png' }] })
  const all = await post(at, `${merged([`is it dry?\n${line} (with a.png)`], ['# Two things\n\n- the roof\n- the door (with roof (2).png, door.png)'], ['The key is *under* the mat.'], ['and warm?', 'Sam'], [' (with roof.png)', 'Sam'])}\n-# Queued at position 1. Remove it with /clear-queue position:1`)
  expect(await unsaid(at, all.id)).toEqual([])
  const one = await post(at, `-# » Queued message\n-# **CLI** ${clock()}: is it dry?`)
  expect(await unsaid(at, one.id)).toEqual([])
  // Of every other message nothing is said.
  for (const m of await page(at)) if (m.id !== all.id && m.id !== one.id) expect(m).not.toHaveProperty('unsaid')
  // Words that look like the beginning of one: nobody can tell, so nothing is said.
  const odd = await post(at, `-# » Merged 1 queued messages\n-# **CLI** ${clock()}: is it dry?\n-# **CLI** ${clock()}: no`)
  expect((await page(at)).find((m) => m.id === odd.id)).not.toHaveProperty('unsaid')
})

test('what stands nowhere else, or was cut where it stands, is named, and by whom to those who may know', async () => {
  const at = await thread(desk, 'Loft')
  await post(at, 'is it dry? I look.')
  await post(await thread(desk, 'Attic'), '-# » **CLI:** is it dry?')
  const cut = `-# » **CLI:** ${LONG.slice(0, 1900)}…`
  await t.hub.twin.simulateUserMessage({ channelId: at, userId: t.config.botUserId, content: `${cut}\n-# Merged into one queued message`, extra: { writer: { machine: 'laptop', thread: login } } } as never)
  await say(at, 'and warm?')
  // A person's too: nobody is believed, all of it is looked for.
  const some = await post(at, merged(['is it dry?'], ['and warm?', 'Sam'], [LONG], ['count the plants', 'routine #3'], ['and windy?', 'Sam'], [' (with roof.png)', 'Sam']))
  expect(await unsaid(at, some.id)).toEqual([{ part: 0 }, { part: 2, writer: { machine: 'laptop', thread: login } }, { part: 3 }, { part: 4 }, { part: 5 }])
  expect(await unsaid(at, some.id, friend)).toEqual([{ part: 0 }, { part: 2, writer: {} }, { part: 3 }, { part: 4 }, { part: 5 }])
  expect(JSON.stringify(await page(at, friend))).not.toMatch(new RegExp(`laptop|${login}`))
  // A guest is told nothing of it: what he may read can begin after the others came.
  t.config.guests = true
  const { person } = await owner.json('/client/shares', { method: 'POST', json: { new_name: 'Sam', kind: 'thread', ids: [at], from: 'start', files: false } })
  await t.hub.store.setProfile(person.id, { tailscaleLogin: 'sam@example.org' })
  await t.hub.refreshLogins()
  const guest = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' })
  await guest.pair(person.code)
  const his = await page(at, guest)
  expect(his.find((m) => m.id === some.id)).not.toHaveProperty('unsaid')
  expect(JSON.stringify(his)).not.toMatch(new RegExp(`laptop|${login}`))
  // Its words are another's from now on: asked anew.
  await call(desk, `/api/v10/channels/${at}/messages/${some.id}`, { content: merged(['and warm?', 'Sam']) }, 'PATCH')
  expect(await unsaid(at, some.id)).toEqual([])
})

test('one that is changed or deleted afterwards is named from then on: its words stand nowhere else now', async () => {
  const at = await thread(desk, 'Shed'), edit = (id: string, content: string) => call(desk, `/api/v10/channels/${at}/messages/${id}`, { content }, 'PATCH')
  const [rake, hoe] = [await post(at, '-# » **CLI:** is the rake there?'), await post(at, '-# » **CLI:** is the hoe there?')]
  const { id } = await post(at, merged(['is the rake there?'], ['is the hoe there?']))
  expect(await unsaid(at, id)).toEqual([])
  // What Kimaki says under it later is no change of its words.
  await edit(rake.id, '-# » **CLI:** is the rake there?\n-# Merged into one queued message')
  await edit(hoe.id, '-# » **CLI:** is the spade there?')
  await expect.poll(() => unsaid(at, id)).toEqual([{ part: 1 }])
  await call(desk, `/api/v10/channels/${at}/messages/${rake.id}`, undefined, 'DELETE')
  await expect.poll(() => unsaid(at, id)).toEqual([{ part: 0 }, { part: 1 }])
  // A person's too, when he says it in other words.
  const own = await owner.json(`/client/channels/${at}/messages`, { method: 'POST', json: { content: 'and the gate?' } }), again = await post(at, merged(['and the gate?', 'Sam']))
  expect(await unsaid(at, again.id)).toEqual([])
  await owner.json(`/client/channels/${at}/messages/${own.id}`, { method: 'PATCH', json: { content: 'and the fence?' } })
  await expect.poll(() => unsaid(at, again.id)).toEqual([{ part: 0 }])
})

test('where it cannot be looked for, nothing is said, no page fails for it, and the next one asks again', async () => {
  const at = await thread(desk, 'Barn')
  await post(at, '-# » **CLI:** is the gate shut?')
  const { id } = await post(at, merged(['is the gate shut?']))
  t.hub.merged.forget(at)
  const failing = vi.spyOn(t.hub.merged as unknown as { look: () => Promise<never> }, 'look').mockImplementation(() => new Promise((_, no) => setTimeout(no, 200, new Error('busy')))), told = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const all of await Promise.all([page(at), page(at), page(at)])) expect(all.find((m) => m.id === id)).not.toHaveProperty('unsaid')
  } finally { failing.mockRestore(); told.mockRestore() }
  expect(await unsaid(at, id)).toEqual([])
})

test('words in a bracket at its end are its own, and no names of files', async () => {
  const at = await thread(desk, 'Porch')
  await say(at, 'paint it')
  const { id } = await post(at, merged(['paint it (with the door open)'], ['paint it (with door.png, porch 2.jpg)'], ['paint it (with version 1.2)']))
  expect(await unsaid(at, id)).toEqual([{ part: 0 }, { part: 2 }])
})

test('one that waited for hours is found where it came in, and the same words of yesterday are not it', async () => {
  const at = await thread(desk, 'Cellar'), write = async (hours: number, content: string) => {
    const { id } = await post(at, content), old = String((BigInt(Date.now() - hours * 3_600_000) - 1420070400000n) << 22n)
    await t.hub.twin.prisma.message.update({ where: { id }, data: { id: old, timestamp: new Date(Date.now() - hours * 3_600_000) } })
  }
  await write(30, '-# » **CLI:** is the wine cold?')
  await write(9, '-# » **CLI:** is the door shut?')
  const { id } = await post(at, `-# » Merged 2 queued messages\n-# **CLI** ${clock(9 * 60)}: is the door shut?\n-# **CLI** ${clock(6 * 60)}: is the wine cold?`)
  expect(await unsaid(at, id)).toEqual([{ part: 1 }])
})

test('it comes with it: to the owner whole, to another without what is not his to know', async () => {
  const at = await thread(desk, 'Yard'), heard = new Map<TestDevice, Array<{ t: string; d: Sent }>>()
  for (const device of [owner, friend]) {
    const all: Array<{ t: string; d: Sent }> = [], ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
    heard.set(device, all)
    ws.on('message', (data) => all.push(JSON.parse(String(data))))
    await new Promise((done) => ws.once('open', done))
  }
  await t.hub.twin.simulateUserMessage({ channelId: at, userId: t.config.botUserId, content: `-# » **CLI:** ${LONG.slice(0, 1900)}…`, extra: { writer: { machine: 'laptop', thread: login } } } as never)
  await say(at, 'and warm?')
  const { id } = await post(at, merged([LONG], ['and warm?', 'Sam']))
  const said = (device: TestDevice, event: string) => heard.get(device)!.filter((m) => m.t === event && m.d.id === id).at(-1)?.d.unsaid
  await waitFor(async () => said(owner, 'MESSAGE_CREATE') !== undefined && said(friend, 'MESSAGE_CREATE') !== undefined)
  expect(said(owner, 'MESSAGE_CREATE')).toEqual([{ part: 0, writer: { machine: 'laptop', thread: login } }])
  expect(said(friend, 'MESSAGE_CREATE')).toEqual([{ part: 0, writer: {} }])
  await call(desk, `/api/v10/channels/${at}/messages/${id}`, { content: `${merged([LONG], ['and warm?', 'Sam'])}\n-# Merged into one queued message` }, 'PATCH')
  await waitFor(async () => said(owner, 'MESSAGE_UPDATE') !== undefined)
  expect(said(owner, 'MESSAGE_UPDATE')).toEqual([{ part: 0, writer: { machine: 'laptop', thread: login } }])
  // So it does as the hub tells of it again: its link has a preview now, or it was taken up.
  const before = heard.get(friend)!.length
  await t.hub.events.messageChanged(id)
  await waitFor(async () => heard.get(friend)!.slice(before).some((m) => m.d.id === id))
  expect([said(owner, 'MESSAGE_UPDATE'), said(friend, 'MESSAGE_UPDATE')]).toEqual([[{ part: 0, writer: { machine: 'laptop', thread: login } }], [{ part: 0, writer: {} }]])
  // Its own bot hears nothing of it.
  expect(await call(desk, `/api/v10/channels/${at}/messages/${id}`)).not.toHaveProperty('unsaid')
})
