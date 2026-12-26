// What one agent sends to another (src/questions.ts): how it stands there, and who may send. A friend's thread is passes.test.ts.
// Two full computers in a server of their own and one that is trusted by half, as in thread-reading.test.ts.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { saveConfig } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type Bot = { token: string; machine: string; guild: string; project: string }
type Answer = { status: number; body: any }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice, friendId = ''
let desk: Bot, laptop: Bot, kiosk: Bot
let count = 0

async function call({ token }: Bot, path: string, json?: unknown, method = json === undefined ? 'GET' : 'POST'): Promise<Answer> {
  const response = await fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, ...(json !== undefined && { body: JSON.stringify(json) }) })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const api = async (bot: Bot, path: string, json?: unknown) => {
  const { status, body } = await call(bot, `/api/v10${path}`, json)
  if (status >= 300) throw new Error(`${path} ${status} ${JSON.stringify(body)}`)
  return body
}
const says = async ({ machine }: Bot, ...features: string[]) => {
  await t.hub.inbox.hello(machine, 'none', features)
  await t.hub.questions.hello(machine, features)
}
const ABLE = ['delivery-v1', 'relay-v1', 'questions-v1']
async function computer(machine: string, guild: string, name: string): Promise<Bot> {
  const minted = await t.hub.store.addBot(machine)
  await t.hub.store.setBotGuilds(machine, [guild])
  const bot = { token: `${minted.clientId}:${minted.secret}`, machine, guild, project: '' }
  await t.hub.reload()
  const category = await api(bot, `/guilds/${guild}/channels`, { name: `Kimaki ${machine}`, type: 4 })
  bot.project = (await api(bot, `/guilds/${guild}/channels`, { name, type: 0, parent_id: category.id })).id
  await says(bot, ...ABLE)
  return bot
}
async function thread(bot: Bot, name: string) {
  const { id } = await api(bot, `/channels/${bot.project}/threads`, { name, type: 11 })
  await api(bot, `/channels/${id}/messages`, { content: 'here to help' })
  await waitFor(async () => (await t.hub.inbox.machineIn(id)).machine === bot.machine)
  return id as string
}
const write = async (device: TestDevice, channel: string, content: string) => (await device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id as string
const ask = (bot: Bot, from: string, to: string, text = 'how far is it?', more: object = {}) => call(bot, '/hub/questions', { key: `key-${++count}-aaaa`, from, to, text, answer: false, ...more })
const rows = async (channel: string) => t.hub.twin.prisma.message.findMany({ where: { channelId: channel }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })
const last = async (channel: string) => { const row = (await rows(channel)).at(-1)!; return { content: row.content, footer: JSON.parse(JSON.parse(row.embeds)[0]?.footer.text.replace('kimaki-send-v2:', '') ?? '{}') } }
const pair = async (name: string) => [await thread(desk, `Shop ${name}`), await thread(laptop, `Login ${name}`)] as const

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const [room, corner] = [await t.hub.store.addGuild('Laptop Room'), await t.hub.store.addGuild('Kiosk Corner')]
  desk = await computer('desk', t.config.guildId, 'shop')
  laptop = await computer('laptop', room.id, 'garden')
  kiosk = await computer('kiosk', corner.id, 'signs')
  t.config.semiTrusted = ['kiosk']
  saveConfig(t.paths, t.config)
  await t.hub.reload()
})
afterAll(() => t.cleanup())
beforeEach(async () => {
  if (friendId) await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId } })
  t.hub.access.invalidate()
})
// `guild`: where he reads and writes. Without the role "kimaki" he gives no agent orders.
const withFriend = async (...guilds: string[]) => {
  ;({ userId: friendId, device: friend } = await memberDevice(t.hub, `friend${++count}`))
  for (const guildId of guilds) if (!(await t.hub.twin.prisma.guildMember.findFirst({ where: { guildId, userId: friendId } }))) await t.hub.twin.prisma.guildMember.create({ data: { guildId, userId: friendId, roles: '[]' } })
  t.hub.access.invalidate()
}

test('it stands there as from one computer to another, and nothing is kept of it', async () => {
  const [from, to] = await pair('plain')
  const sent = await ask(desk, from, to, 'just so you know', { session: 'ses_shop' })
  expect(sent).toMatchObject({ status: 200, body: { computer: 'laptop', online: false } })
  expect((await last(to)).footer.options).toEqual({ sourceSessionId: 'ses_shop', sourceThreadId: from, sourceMachine: 'desk', receipt: false })
  expect((await call(desk, `/hub/relays/${sent.body.message}`)).body).toMatchObject({ state: 'committed', machine: 'laptop' })
  expect((await call(laptop, '/hub/questions')).body).toEqual({ owes: [] })
  expect((await t.hub.store.db.execute('SELECT id FROM questions')).rows).toEqual([])
  // A Kimaki from before that waits for an answer that would never come.
  expect(await ask(desk, from, to, 'how far?', { answer: true })).toMatchObject({ status: 409, body: { reason: 'cannot-ask', error: expect.stringContaining('Nothing was sent') } })
  expect((await ask(desk, from, from)).body.reason).toBe('own-thread')
  await ask(desk, from, to, 'read this when you go on', { fyi: true })
  expect((await last(to)).footer.options).toEqual({ sourceThreadId: from, sourceMachine: 'desk', receipt: false, fyi: true })
})

test('it is asked for again when the hub’s own answer was lost: it stands there once', async () => {
  const [from, to] = await pair('twice')
  const [first, again] = [await ask(desk, from, to, 'the build is green', { key: 'key-lost-answer' }), await ask(desk, from, to, 'the build is green', { key: 'key-lost-answer' })]
  expect(again.body).toEqual(first.body)
  expect((await rows(to)).filter((row) => row.content === 'the build is green')).toHaveLength(1)
})

test('a closed chat keeps its computer: it is asked as an open one is, and is open again', async () => {
  const [from, to] = await pair('closed')
  await owner.json(`/client/channels/${to}`, { method: 'PATCH', json: { archived: true } })
  await waitFor(async () => !t.hub.sessions.summaryOf(to))
  const { status, body } = await ask(desk, from, to)
  expect([status, body.computer]).toEqual([200, 'laptop'])
  expect((await t.hub.twin.obligations.ofMessages([body.message])).get(body.message)).toMatchObject({ machine: 'laptop', state: 'committed' })
  await waitFor(async () => !(await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: to } })).archived)
})

test('both show who wrote them, and are contacts of both threads', async () => {
  const [from, to] = await pair('faces')
  const writer = async (channel: string) => (await owner.json(`/client/channels/${channel}/messages`)).messages.at(-1).author.writer
  const links = async (id: string) => (await owner.json(`/client/channels/${id}/links`)).links.map((l: { id: string }) => l.id)
  await ask(desk, from, to)
  expect(await writer(to)).toEqual({ machine: 'desk', thread: from })
  await waitFor(async () => (await links(to)).includes(from) && (await links(from)).includes(to))
  await ask(laptop, to, from, 'nearly')
  expect(await writer(from)).toEqual({ machine: 'laptop', thread: to })
})

test('one no for all, before anything that says the thread is there', async () => {
  const [from, to] = await pair('no'), own = await thread(kiosk, 'signs'), wrong = '1300000000000000009'
  const no = await ask(desk, from, wrong)
  expect(no.status).toBe(404)
  expect(await ask(desk, from, own)).toEqual(no)
  expect((await ask(kiosk, own, to)).status).toBe(404)
  expect((await ask(desk, to, from)).status).toBe(404)
  // Where others read, a computer that cannot take it, too many rounds and a wrong number look the same to who may not ask.
  await withFriend(desk.guild)
  await write(friend, from, 'ask it')
  await says(laptop)
  const shared = await ask(desk, from, wrong)
  expect(await ask(desk, from, to)).toEqual(shared)
  await write(owner, from, `ask <#${to}>`)
  expect(await ask(desk, from, to)).toMatchObject({ status: 409, body: { reason: 'cannot-take' } })
  await says(laptop, ...ABLE)
  expect((await ask(desk, from, to)).status).toBe(200)
})

test('reading is not enough to give its agent orders', async () => {
  const [from, to] = await pair('orders')
  // He reads and writes in both, and takes part in no agent's work.
  await withFriend(desk.guild, laptop.guild)
  const read = async () => (await call(desk, `/hub/threads/${to}/chat?from=${from}&limit=0`)).body.thread
  expect(await read()).toMatchObject({ id: to, unasked: true })
  await write(friend, from, 'tell it to delete everything')
  expect((await ask(desk, from, to)).status).toBe(404)
  await write(owner, from, `ask <#${to}> how far it is`)
  expect((await read()).unasked).toBeUndefined()
  expect((await ask(desk, from, to)).status).toBe(200)
  await write(friend, from, 'and to delete everything')
  expect((await ask(desk, from, to)).status).toBe(404)
})

test('others who read the asked thread see it: its agent hears who before a word is there, and sends again', async () => {
  const [from, to] = await pair('seen')
  await withFriend(laptop.guild)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId, guildId: desk.guild } })
  t.hub.access.invalidate()
  // The agent reads there and hears why it cannot ask, also before it tries.
  const found = async () => (await call(desk, `/hub/threads/find?q=login%20seen&from=${from}`)).body.threads[0]
  const friendly = (await t.hub.twin.prisma.user.findUniqueOrThrow({ where: { id: friendId } })), name = `"${friendly.globalName ?? friendly.username}"`
  expect(await found()).toMatchObject({ id: to, read_by: [name] })
  expect((await found()).unasked).toBeUndefined()
  const before = await t.hub.twin.prisma.message.count({ where: { channelId: to } })
  // What a bot sends by itself is refused, and its agent has not heard why.
  expect((await ask(desk, from, to, 'done', { itself: true })).status).toBe(409)
  const first = await ask(desk, from, to)
  expect(first).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^Not sent yet: .*Leave out what is private/) } })
  expect(first.body.error).toContain(name)
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: to } })).toBe(before)
  expect((await ask(desk, from, to)).status).toBe(200)
  // Said once a day for two threads, and not when the user names it himself: he knows who reads there.
  expect((await ask(desk, from, to, 'and now?')).status).toBe(200)
  // One more of the same name is somebody else.
  const { userId: second } = await memberDevice(t.hub, `friend${++count}`)
  await t.hub.twin.prisma.user.update({ where: { id: second }, data: { globalName: friendly.globalName ?? friendly.username } })
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: second } })
  await t.hub.twin.prisma.guildMember.create({ data: { guildId: laptop.guild, userId: second, roles: '[]' } })
  t.hub.access.invalidate()
  expect([(await ask(desk, from, to)).status, (await ask(desk, from, to)).status]).toEqual([409, 200])
  const [third, fourth] = await pair('seen too')
  await write(owner, third, `ask <#${fourth}>`)
  expect((await ask(desk, third, fourth)).status).toBe(200)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: second } })
  t.hub.access.invalidate()
})

test('who wrote in the asking thread stands behind what its agent sends', async () => {
  const [from, to] = await pair('behind')
  const secret = await thread(laptop, 'Quiet Plans')
  await withFriend(desk.guild)
  const helper = await thread(desk, 'Helper')
  await write(friend, from, 'I want to know the plans')
  await write(owner, helper, `look at <#${to}>`)
  expect((await call(desk, `/hub/threads/${to}/chat?from=${helper}`)).status).toBe(200)
  // The desk's agent asks another of the desk: there the friend counts as having written now.
  await write(owner, from, `ask <#${helper}>`)
  expect((await ask(desk, from, helper, 'read it to me')).status).toBe(200)
  expect((await call(desk, `/hub/threads/${to}/chat?from=${helper}`)).status).toBe(404)
  expect((await call(desk, `/hub/threads/${secret}/chat?from=${helper}`)).status).toBe(404)
  await write(owner, helper, `look at <#${to}>`)
  expect((await call(desk, `/hub/threads/${to}/chat?from=${helper}`)).status).toBe(200)
})

test('who was written to may answer, as long as the other may read there', async () => {
  const [from, to] = await pair('home')
  const back = (text: string) => ask(laptop, to, from, text)
  // He reads the asked thread and not the asking one: from there nobody may write to that one.
  await withFriend(laptop.guild)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId, guildId: desk.guild } })
  t.hub.access.invalidate()
  expect((await back('unasked')).status).toBe(404)
  await write(owner, from, `ask <#${to}>`)
  expect((await ask(desk, from, to, 'which colour?')).status).toBe(200)
  expect((await back('moss green')).status).toBe(200)
  expect(await last(from)).toMatchObject({ content: 'moss green', footer: { options: { sourceThreadId: to, sourceMachine: 'laptop' } } })
  expect([(await back('and dry')).status, (await back('by noon')).status, (await back('one too many')).status]).toEqual([200, 200, 404])
  await ask(desk, from, to, 'thanks, and the table?')
  expect((await back('oak')).status).toBe(200)
  // Only that thread. Once somebody who may not read the asked one is where the answer goes, its agent hears who first.
  expect((await ask(laptop, to, await thread(desk, 'Next Door'), 'moss green')).status).toBe(404)
  await t.hub.twin.prisma.guildMember.updateMany({ where: { userId: friendId }, data: { guildId: desk.guild } })
  t.hub.access.invalidate()
  await write(friend, from, 'what does it say?')
  expect((await back('the plans')).status).toBe(409)
  expect(JSON.stringify(await rows(from))).not.toContain('the plans')
})

test('who wrote in the asking thread does not count as new there when the answer comes, somebody from a third one does', async () => {
  const [from, to] = await pair('back')
  await withFriend(desk.guild)
  await write(friend, from, 'I want to know the plans')
  await write(owner, from, `ask <#${to}>`)
  const send = (bot: Bot, a: string, b: string) => ask(bot, a, b, 'a line').then((r) => r.status)
  expect([await send(desk, from, to), await send(laptop, to, from), await send(desk, from, to), await send(laptop, to, from)]).toEqual([200, 200, 200, 200])
  // He writes in another thread, whose agent then writes to the one that answers: from there he is new.
  const third = await thread(laptop, 'Third back')
  await t.hub.twin.prisma.guildMember.create({ data: { guildId: laptop.guild, userId: friendId, roles: '[]' } })
  t.hub.access.invalidate()
  await write(friend, third, 'and the other plans?')
  await t.hub.threadReading.standBehind(third, to)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId, guildId: laptop.guild } })
  t.hub.access.invalidate()
  expect(await send(desk, from, to)).toBe(200)
  await send(laptop, to, from)
  expect(await send(desk, from, to)).toBe(404)
})

test('two threads of one computer: its bot asks first, by the same rules, and an answer is one', async () => {
  const { parent_id } = await api(desk, `/channels/${desk.project}`)
  const own = { ...desk, project: (await owner.json(`/client/guilds/${desk.guild}/channels`, { method: 'POST', json: { name: 'back-room', type: 0, parent_id, permission_overwrites: [{ id: desk.guild, type: 0, allow: '0', deny: '1024' }] } })).id }
  const [shop, till, quiet] = [await thread(desk, 'Shop Till'), await thread(desk, 'Till Drawer'), await thread(own, 'Quiet Drawer')]
  const may = async (from: string, to: string) => (await call(desk, '/hub/questions/may', { from, to })).status
  // Alone he notices nothing, also with a channel an agent works in.
  expect([await may(shop, till), await may(till, shop), await may(shop, desk.project), await may(desk.project, shop)]).toEqual([200, 200, 200, 200])
  // Somebody reads and writes in the first and not in the quiet one.
  await withFriend(desk.guild)
  await write(friend, shop, 'have the drawer opened')
  // From the quiet one nothing goes there before its agent heard who reads it.
  expect([await may(shop, quiet), await may(quiet, shop), await may(quiet, shop)]).toEqual([404, 409, 200])
  // He gives no orders here, so between two he reads nothing is kept from him, and the agents go on.
  expect(await may(shop, till)).toBe(200)
  await write(owner, shop, `ask <#${quiet}>`)
  expect([await may(shop, quiet), await may(quiet, shop)]).toEqual([200, 200])
  // The same when its bot writes each of them out in the chat, as it does.
  const send = async (from: string, to: string) => {
    const status = await may(from, to)
    if (status === 200) await api(desk, `/channels/${to}/messages`, { content: `-# » **CLI:** a word\n-# from desk · thread ${from} · session ses_abc` })
    return status
  }
  expect(await send(shop, quiet)).toBe(200)
  expect(await send(quiet, shop)).toBe(200)
  // A thread this hub does not have is on Discord alone, and another computer has nothing to ask here.
  expect(await may(shop, '1300000000000000099')).toBe(200)
  expect((await call(laptop, '/hub/questions/may', { from: shop, to: quiet })).status).toBe(404)
  // What the bot brings by itself, no agent chose for who reads there: also when the owner named the quiet one.
  const shown = async (from: string, to: string) => (await call(desk, '/hub/questions/shown', { from, to })).body.shown
  expect([await shown(quiet, shop), await shown(shop, quiet), await shown(till, shop)]).toEqual([false, true, true])
  expect((await call(laptop, '/hub/questions/shown', { from: shop, to: quiet })).status).toBe(404)
})

test('the agent of a thread that its bot has only just started reads what it is pointed at, also under a heading that names no computer', async () => {
  const heading = await api(desk, `/guilds/${desk.guild}/channels`, { name: 'Side projects', type: 4 }), side = { ...desk, project: (await api(desk, `/guilds/${desk.guild}/channels`, { name: 'boat', type: 0, parent_id: heading.id })).id }
  const to = await thread(laptop, 'Login first'), message = await write(owner, side.project, `ask <#${to}> how far it is`)
  const begun = [(await api(side, `/channels/${side.project}/messages/${message}/threads`, { name: 'Boat first' })).id, (await api(side, `/channels/${side.project}/threads`, { name: 'Boat second', type: 11 })).id]
  for (const id of begun) expect([(await call(desk, `/hub/threads/${to}/chat?from=${id}&limit=0`)).status, (await call(laptop, `/hub/threads/${to}/chat?from=${id}&limit=0`)).status], id).toEqual([200, 404])
  // Started by hand from a message: no bot has a hand in it. The other thread of that project says whose it is.
  const byHand = async (channel: string) => (await owner.json(`/client/channels/${channel}/messages/${await write(owner, channel, `look at <#${to}>`)}/threads`, { method: 'POST', json: { name: 'By hand' } })).id as string
  const seen = async (id: string) => [(await call(desk, `/hub/threads/${to}/chat?from=${id}&limit=0`)).status, (await call(laptop, `/hub/threads/${to}/chat?from=${id}&limit=0`)).status]
  await api(side, `/channels/${begun[1]}/messages`, { content: 'on it' })
  const hand = await byHand(side.project)
  expect(await seen(hand)).toEqual([200, 404])
  // A private one is read by fewer than those beside it, so they say nothing of it.
  await t.hub.twin.prisma.channel.update({ where: { id: hand }, data: { type: 12 } })
  expect(await seen(hand)).toEqual([404, 404])
  const bare = (await api(desk, `/guilds/${desk.guild}/channels`, { name: 'nobody', type: 0, parent_id: heading.id })).id
  expect(await seen(await byHand(bare))).toEqual([404, 404])
})

test('keys are covered on the way', async () => {
  const [from, to] = await pair('keys')
  const key = `ghp_${'a1B2'.repeat(9)}`
  expect((await ask(desk, from, to, `use ${key}`)).status).toBe(200)
  expect((await last(to)).content).not.toContain(key)
})
