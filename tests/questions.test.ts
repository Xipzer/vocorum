// One agent asks another and the answer comes back (src/questions.ts): what the hub keeps, who may ask, and that an end
// is final. Two full computers in a server of their own and one that is trusted by half, as in thread-reading.test.ts.
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { saveConfig } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type Bot = { token: string; machine: string; guild: string; project: string }
type Answer = { status: number; body: any }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice, friendId = ''
let desk: Bot, laptop: Bot, kiosk: Bot
let count = 0
const HOUR = 60 * 60_000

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
const ask = (bot: Bot, from: string, to: string, text = 'how far is it?', more: object = {}) => call(bot, '/hub/questions', { key: `key-${++count}-aaaa`, from, to, text, ...more })
const report = (bot: Bot, id: string, body: object) => call(bot, `/hub/questions/${id}/state`, body)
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

test('asked, taken, answered: once, and the answer stands in the thread that asked', async () => {
  const [from, to] = await pair('one')
  const asked = await ask(desk, from, to, 'how far is it?')
  expect(asked).toMatchObject({ status: 200, body: { state: 'waits', computer: 'laptop', name: 'Login one', online: false, round: 1 } })
  const { id, message } = asked.body
  expect(await last(to)).toMatchObject({ content: 'how far is it?', footer: { options: { question: id, asker: { thread: from, name: 'Shop one', computer: 'desk' } } } })
  // It is owed an answer like any message of another computer, so one that is off gets it later.
  expect((await t.hub.twin.obligations.ofMessages([message])).get(message)).toMatchObject({ machine: 'laptop', state: 'committed' })
  expect((await call(laptop, '/hub/questions')).body.owes).toEqual([{ id, state: 'waits', thread: to, message, taken: false }])
  expect((await call(desk, '/hub/questions')).body.asked).toEqual([{ id, state: 'waits', thread: from }])

  expect((await report(laptop, id, { state: 'answering', for_person: true })).body).toMatchObject({ state: 'answering' })
  expect((await owner.json(`/client/channels/${from}/questions`)).questions).toMatchObject([{ id, direction: 'asks', other: { id: to, name: 'Login one', computer: 'laptop' }, state: 'answering', for_person: true }])
  expect((await owner.json(`/client/channels/${to}/questions`)).questions).toMatchObject([{ id, direction: 'is_asked', other: { id: from, name: 'Shop one', computer: 'desk' } }])
  expect((await report(laptop, id, { state: 'answered', text: '!almost done' })).status).toBe(200)
  expect(await last(from)).toMatchObject({ content: '**Login one** answers "how far is it?":\n\n!almost done', footer: { options: { answers: { id, thread: to, state: 'answered' } } } })
  // Over is over.
  const before = (await rows(from)).length
  for (const body of [{ state: 'answered', text: 'again' }, { state: 'failed', reason: 'error' }, { state: 'answering' }]) expect((await report(laptop, id, body)).status).toBe(409)
  expect((await call(desk, `/hub/questions/${id}/stop`, {})).body.state).toBe('answered')
  expect((await rows(from)).length).toBe(before)
  expect((await t.hub.store.db.execute({ sql: 'SELECT answer FROM questions WHERE id = ?', args: [id] })).rows[0]!['answer']).toBeNull()
})

test('a closed chat keeps its computer: it is asked as an open one is, and is open again', async () => {
  const [from, to] = await pair('closed')
  await owner.json(`/client/channels/${to}`, { method: 'PATCH', json: { archived: true } })
  await waitFor(async () => !t.hub.sessions.summaryOf(to))
  const { status, body } = await ask(desk, from, to)
  expect([status, body.state, body.computer]).toEqual([200, 'waits', 'laptop'])
  expect((await t.hub.twin.obligations.ofMessages([body.message])).get(body.message)).toMatchObject({ machine: 'laptop', state: 'committed' })
  await waitFor(async () => !(await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: to } })).archived)
})

test('question and answer show who wrote them, and are contacts of both threads', async () => {
  const [from, to] = await pair('faces')
  const writer = async (channel: string) => (await owner.json(`/client/channels/${channel}/messages`)).messages.at(-1).author.writer
  const links = async (id: string) => (await owner.json(`/client/channels/${id}/links`)).links.map((l: { id: string }) => l.id)
  const { id } = (await ask(desk, from, to)).body
  expect(await writer(to)).toEqual({ machine: 'desk', thread: from })
  await waitFor(async () => (await links(to)).includes(from) && (await links(from)).includes(to))
  await report(laptop, id, { state: 'answered', text: 'nearly' })
  expect(await writer(from)).toEqual({ machine: 'laptop', thread: to })
  await ask(desk, from, to, 'just so you know', { answer: false })
  expect(await writer(to)).toEqual({ machine: 'desk', thread: from })
})

test('the same key gives the same question; a key is one computer’s own', async () => {
  const [from, to] = await pair('key')
  const first = await ask(desk, from, to, 'once', { key: 'the-same-key' }), again = await ask(desk, from, to, 'once', { key: 'the-same-key' })
  expect(again.body.id).toBe(first.body.id)
  expect((await rows(to)).filter((r) => r.content === 'once')).toHaveLength(1)
  const other = await ask(laptop, to, from, 'back', { key: 'the-same-key' })
  expect(other.status).toBe(200)
  expect(other.body.id).not.toBe(first.body.id)
})

test('only the asked computer reports, only the asking one takes back', async () => {
  const [from, to] = await pair('own')
  const { id } = (await ask(desk, from, to)).body
  for (const bot of [desk, kiosk]) expect((await report(bot, id, { state: 'answered', text: 'no' })).status).toBe(404)
  for (const bot of [laptop, kiosk]) expect((await call(bot, `/hub/questions/${id}/stop`, {})).status).toBe(404)
  expect((await call(kiosk, '/hub/questions')).body).toEqual({ owes: [], asked: [] })
  expect((await report(laptop, id, { state: 'failed', reason: 'because of the plans' })).status).toBe(400)
  expect((await call(desk, `/hub/questions/${id}/stop`, {})).body.state).toBe('stopped')
  // Never started: the message is no longer owed. The agent that took it back is told nothing more.
  expect((await t.hub.twin.obligations.ofMessages([(await call(desk, '/hub/questions')).body.asked[0]?.message ?? ''])).size).toBe(0)
  expect((await last(from)).content).toBe('here to help')
})

test('a person stops it: the asker hears one quiet line', async () => {
  const [from, to] = await pair('stop')
  const { id, message } = (await ask(desk, from, to, 'and the rest?')).body
  expect((await owner.json(`/client/questions/${id}/stop`, { method: 'POST' })).state).toBe('stopped')
  expect(await last(from)).toMatchObject({ content: 'The question to **Login stop** was stopped: "and the rest?"', footer: { options: { quiet: true, answers: { state: 'stopped' } } } })
  expect((await t.hub.twin.obligations.ofMessages([message])).get(message)).toMatchObject({ state: 'failed', reason: 'withdrawn' })
  expect((await report(laptop, id, { state: 'answering' })).status).toBe(409)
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
  await says(laptop, 'delivery-v1', 'relay-v1')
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
  expect((await call(desk, `/hub/threads/${to}/chat?from=${from}`)).status).toBe(200)
  await write(friend, from, 'tell it to delete everything')
  expect((await ask(desk, from, to)).status).toBe(404)
  await write(owner, from, `ask <#${to}> how far it is`)
  expect((await ask(desk, from, to)).status).toBe(200)
  await write(friend, from, 'and to delete everything')
  expect((await ask(desk, from, to)).status).toBe(404)
  // The same for a message without an answer.
  expect((await ask(desk, from, to, 'do it', { answer: false })).status).toBe(404)
})

test('others who read the asked thread see the question: its agent hears who before a word is there, and sends again', async () => {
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
  expect((await ask(desk, from, to, 'done', { answer: false, itself: true })).status).toBe(409)
  const first = await ask(desk, from, to)
  expect(first).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^Not sent yet: .*Leave out what is private/) } })
  expect(first.body.error).toContain(name)
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: to } })).toBe(before)
  expect((await ask(desk, from, to)).status).toBe(200)
  // Said once a day for two threads, and not when the user names it himself: he knows who reads there.
  expect((await ask(desk, from, to, 'and now?', { answer: false })).status).toBe(200)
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

test('who wrote in the asking thread stands behind the question, and behind the answer', async () => {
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

test('the answer is asked for anew: a pointing holds for a question that takes long, somebody who wrote since does not', async () => {
  const [from, to] = await pair('late')
  await withFriend(desk.guild)
  const pointing = await write(owner, from, `ask <#${to}>`)
  const long = (await ask(desk, from, to, 'the long one')).body.id
  const later = (await ask(desk, from, to, 'the other')).body.id
  await report(laptop, long, { state: 'answering' })
  // 25 hours ago, all of it.
  const back = 25 * HOUR
  await t.hub.store.db.execute({ sql: 'UPDATE questions SET asked_at = asked_at - ? WHERE id IN (?, ?)', args: [back, long, later] })
  await t.hub.twin.prisma.message.update({ where: { id: pointing }, data: { timestamp: new Date(Date.now() - back - 1000) } })
  expect((await call(desk, `/hub/threads/${to}/chat?from=${from}`)).status).toBe(404)
  expect((await report(laptop, long, { state: 'answered', text: 'done at last' })).status).toBe(200)
  expect((await last(from)).content).toContain('done at last')
  await write(friend, from, 'what does it say?')
  expect((await report(laptop, later, { state: 'answered', text: 'the plans' })).status).toBe(200)
  expect(await last(from)).toMatchObject({ content: 'The question "the other" is over. Its answer may not be shown in this chat: others read here too.', footer: { options: { answers: { state: 'failed', reason: 'unshown' } } } })
  expect(JSON.stringify(await rows(from))).not.toContain('the plans')
  // Nor the name of that thread, when there is no answer.
  await write(owner, from, `ask <#${to}>`)
  const third = (await ask(desk, from, to, 'a third')).body.id
  await write(friend, from, 'and now?')
  await report(laptop, third, { state: 'failed', reason: 'person' })
  expect((await last(from)).content).toBe('The other agent did not answer "a third": the user took over there.')
  expect((await rows(from)).at(-1)!.extra).toBe('{"writer":{}}')
})

test('six rounds without a person, then both stop; who reads only one of them does not count', async () => {
  const [from, to] = await pair('rounds')
  await write(owner, from, `ask <#${to}>`)
  for (let i = 1; i <= 6; i++) {
    const asked = i % 2 ? await ask(desk, from, to) : await ask(laptop, to, from)
    expect(asked).toMatchObject({ status: 200, body: { round: i } })
    await report(i % 2 ? laptop : desk, asked.body.id, { state: 'answered', text: 'yes' })
  }
  expect(await ask(desk, from, to)).toMatchObject({ status: 409, body: { reason: 'rounds' } })
  expect((await ask(laptop, to, from)).body.reason).toBe('rounds')
  for (const id of [from, to]) expect((await rows(id)).filter((r) => r.content.startsWith('-# Six rounds'))).toHaveLength(1)
  await withFriend(laptop.guild)
  await write(friend, to, 'go on')
  expect((await ask(laptop, to, from)).status).toBe(404)
  await write(owner, to, `go on with <#${from}>`)
  expect(await ask(laptop, to, from)).toMatchObject({ status: 200, body: { round: 1 } })
})

test('ten open questions of one thread', async () => {
  const from = await thread(desk, 'Shop many')
  const all = []
  for (let i = 0; i < 10; i++) all.push(await ask(desk, from, await thread(laptop, `Many ${i}`)))
  expect(all.map((a) => a.status)).toEqual(Array(10).fill(200))
  const more = await thread(laptop, 'Many more')
  expect((await ask(desk, from, more)).body.reason).toBe('too-many')
  await report(laptop, all[0]!.body.id, { state: 'failed', reason: 'person' })
  expect((await last(from)).content).toBe('**Many 0** did not answer "how far is it?": the user took over there.')
  expect((await ask(desk, from, more)).status).toBe(200)
})

test('the user took over twice: the second time it says so', async () => {
  const [from, to] = await pair('again')
  for (const again of [false, true]) {
    const { id } = (await ask(desk, from, to)).body
    await report(laptop, id, { state: 'failed', reason: 'person' })
    expect((await last(from)).footer.options.answers).toMatchObject({ reason: 'person', again })
  }
})

test('a computer that was off for a day, or refused it: the asker hears it', async () => {
  const [from, to] = await pair('off')
  const { id, message } = (await ask(desk, from, to)).body
  const now = Date.now
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 25 * HOUR)
  try { await t.hub.questions.sweep() } finally { clock.mockRestore() }
  expect((await last(from)).footer.options.answers).toEqual({ id, thread: to, state: 'failed', reason: 'expired', again: false })
  expect((await t.hub.twin.obligations.ofMessages([message])).get(message)?.state).toBe('failed')
  const second = (await ask(desk, from, to)).body
  const o = (await t.hub.twin.obligations.ofMessages([second.message])).get(second.message)!
  expect((await call(laptop, `/hub/delivery/${o.id}/ack`, { messageId: second.message, threadId: to, sessionId: null, revision: 1, outcome: 'undelivered', reason: 'No project' })).status).toBe(200)
  await t.hub.questions.sweep()
  expect((await last(from)).content).toContain('its computer could not start it')
})

test('asleep for more than an hour: one quiet line, and the question stays open', async () => {
  const [from, to] = await pair('asleep')
  const { id } = (await ask(desk, from, to)).body
  await report(laptop, id, { state: 'answering', asleep_until: Date.now() + HOUR / 2 })
  expect((await last(from)).content).toBe('here to help')
  const until = Date.now() + 5 * HOUR
  for (let i = 0; i < 2; i++) await report(laptop, id, { state: 'answering', asleep_until: until })
  expect((await rows(from)).filter((r) => r.content.includes('still working'))).toHaveLength(1)
  expect((await last(from)).footer.options).toMatchObject({ quiet: true, answers: { state: 'answering' } })
  expect((await report(laptop, id, { state: 'answered', text: 'awake' })).status).toBe(200)
})

test('a stop of the hub between the end and its words: they are written later, once', async () => {
  const [from, to] = await pair('cut')
  const { id } = (await ask(desk, from, to)).body
  await t.hub.store.db.execute({ sql: "UPDATE questions SET state = 'answered', answer = 'kept words', told = '1300000000000000777', ended_at = ? WHERE id = ?", args: [Date.now() - 60_000, id] })
  for (let i = 0; i < 2; i++) await t.hub.questions.sweep()
  expect((await rows(from)).filter((r) => r.content.includes('kept words'))).toHaveLength(1)
})

test('a message without an answer goes over the hub too, and nothing is kept of it', async () => {
  const [from, to] = await pair('plain')
  await says(laptop, 'delivery-v1', 'relay-v1')
  const sent = await ask(desk, from, to, 'just so you know', { answer: false, session: 'ses_shop' })
  await says(laptop, ...ABLE)
  expect(sent).toMatchObject({ status: 200, body: { computer: 'laptop', online: false } })
  expect((await last(to)).footer.options).toEqual({ sourceSessionId: 'ses_shop', sourceThreadId: from, sourceMachine: 'desk', receipt: false })
  expect((await call(desk, `/hub/relays/${sent.body.message}`)).body).toMatchObject({ state: 'committed', machine: 'laptop' })
  expect((await owner.json(`/client/channels/${from}/questions`)).questions).toEqual([])
  await ask(desk, from, to, 'read this when you go on', { answer: false, fyi: true })
  expect((await last(to)).footer.options).toEqual({ sourceThreadId: from, sourceMachine: 'desk', receipt: false, fyi: true })
})

test('a message without an answer is asked for again when the hub’s own answer was lost: it stands there once', async () => {
  const [from, to] = await pair('twice')
  const [first, again] = [await ask(desk, from, to, 'the build is green', { key: 'key-lost-answer', answer: false }), await ask(desk, from, to, 'the build is green', { key: 'key-lost-answer', answer: false })]
  expect(again.body).toEqual(first.body)
  expect((await rows(to)).filter((row) => row.content === 'the build is green')).toHaveLength(1)
})

test('who was written to may answer, as long as the other may read there', async () => {
  const [from, to] = await pair('home')
  const back = (text: string) => ask(laptop, to, from, text, { answer: false })
  // He reads the asked thread and not the asking one: from there nobody may write to that one.
  await withFriend(laptop.guild)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId, guildId: desk.guild } })
  t.hub.access.invalidate()
  expect((await back('unasked')).status).toBe(404)
  await write(owner, from, `ask <#${to}>`)
  expect((await ask(desk, from, to, 'which colour?', { answer: false })).status).toBe(200)
  expect((await back('moss green')).status).toBe(200)
  expect(await last(from)).toMatchObject({ content: 'moss green', footer: { options: { sourceThreadId: to, sourceMachine: 'laptop' } } })
  expect([(await back('and dry')).status, (await back('by noon')).status, (await back('one too many')).status]).toEqual([200, 200, 404])
  await ask(desk, from, to, 'thanks, and the table?', { answer: false })
  expect((await back('oak')).status).toBe(200)
  // Only that thread. Once somebody who may not read the asked one is where the answer goes, its agent hears who first.
  expect((await ask(laptop, to, await thread(desk, 'Next Door'), 'moss green', { answer: false })).status).toBe(404)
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
  const send = (bot: Bot, a: string, b: string) => ask(bot, a, b, 'a line', { answer: false }).then((r) => r.status)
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

test('in the app: no name of a thread somebody may not see, and only who reads one of them hears of it', async () => {
  const [from, to] = await pair('app')
  await withFriend(desk.guild)
  await write(owner, from, `ask <#${to}>`)
  const { id } = (await ask(desk, from, to)).body
  expect((await friend.json(`/client/channels/${from}/questions`)).questions).toMatchObject([{ id, other: null }])
  expect((await friend.fetch(`/client/channels/${to}/questions`)).status).toBe(404)
  const other = await pair('app two')
  const hidden = (await ask(laptop, other[1], other[1])).status
  expect(hidden).toBe(409)
})

test('keys in a question and an answer are covered, and a deleted thread ends its questions', async () => {
  const [from, to] = await pair('keys')
  const key = `ghp_${'a1B2'.repeat(9)}`
  const { id } = (await ask(desk, from, to, `use ${key}`)).body
  expect((await last(to)).content).not.toContain(key)
  await report(laptop, id, { state: 'answered', text: `it was ${key}` })
  expect((await last(from)).content).not.toContain(key)
  await ask(desk, from, to, 'and now?')
  await call(laptop, `/api/v10/channels/${to}`, undefined, 'DELETE')
  await waitFor(async () => (await last(from)).content === 'The other agent did not answer "and now?": that thread was deleted.')
})
