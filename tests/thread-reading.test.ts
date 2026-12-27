// An agent of one computer reads a thread of another, or finds it by name (src/thread-reading.ts): what is given, and to
// whom. Each computer is in a server of its own, as on a real hub; a friend reads the server of one of them.
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { saveConfig } from '../src/config.ts'
import { ownWords, ThreadReading } from '../src/thread-reading.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type Bot = { token: string; machine: string; guild: string; project: string }
type Answer = { status: number; body: any }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice, friendId: string
let desk: Bot, laptop: Bot, kiosk: Bot
let count = 0

async function call({ token }: Bot, path: string, json?: unknown, method = json === undefined ? 'GET' : 'POST'): Promise<Answer> {
  const response = await fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, ...(json !== undefined && { body: JSON.stringify(json) }) })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const api = async (bot: Bot, path: string, json?: unknown, method?: string) => {
  const { status, body } = await call(bot, `/api/v10${path}`, json, method)
  if (status >= 300) throw new Error(`${path} ${status} ${JSON.stringify(body)}`)
  return body
}
async function computer(machine: string, guild: string): Promise<Bot> {
  const minted = await t.hub.store.addBot(machine)
  await t.hub.store.setBotGuilds(machine, [guild])
  return { token: `${minted.clientId}:${minted.secret}`, machine, guild, project: '' }
}
async function project(bot: Bot, name: string) {
  const category = await api(bot, `/guilds/${bot.guild}/channels`, { name: `Kimaki ${bot.machine}`, type: 4 })
  bot.project = (await api(bot, `/guilds/${bot.guild}/channels`, { name, type: 0, parent_id: category.id })).id
}
/** A thread where the bot's agent works. */
async function thread(bot: Bot, name: string, said = 'here to help') {
  const { id } = await api(bot, `/channels/${bot.project}/threads`, { name, type: 11 })
  await api(bot, `/channels/${id}/messages`, { content: said })
  await waitFor(async () => (await t.hub.inbox.machineIn(id)).machine === bot.machine)
  return id as string
}
const write = async (device: TestDevice, channel: string, content: string) => (await device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id as string
const read = (bot: Bot, id: string, from: string | null, query = '') => call(bot, `/hub/threads/${id}/chat?${from ? `from=${from}` : ''}${query}`)
const find = (bot: Bot, q: string, from: string) => call(bot, `/hub/threads/find?${new URLSearchParams({ q, from })}`)
const words = (answer: Answer) => answer.body.messages.map((m: any) => m.content)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const [room, corner] = [await t.hub.store.addGuild('Laptop Room'), await t.hub.store.addGuild('Kiosk Corner')]
  desk = await computer('desk', t.config.guildId)
  laptop = await computer('laptop', room.id)
  kiosk = await computer('kiosk', corner.id)
  t.config.semiTrusted = ['kiosk']
  saveConfig(t.paths, t.config)
  await t.hub.reload()
  await project(desk, 'shop')
  await project(laptop, 'garden')
  await project(kiosk, 'signs')
})
afterAll(() => t.cleanup())

// Who reads what is set anew for each: the friend is only in the desk's server where a test puts him there.
const withFriend = async () => {
  ;({ userId: friendId, device: friend } = await memberDevice(t.hub, `friend${++count}`))
  t.hub.access.invalidate()
}
beforeEach(async () => {
  if (!friendId) return
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: friendId } })
  t.hub.access.invalidate()
})

test('in a chat only he reads, his agent reads any thread of his computers', async () => {
  const from = await thread(desk, 'my own'), target = await thread(laptop, 'Login Page', 'the login is fixed')
  await write(owner, target, 'is it done?')
  const { status, body } = await read(desk, target, from)
  expect(status).toBe(200)
  expect(body.thread).toEqual({ id: target, name: 'Login Page', project: 'garden', computer: 'laptop', state: expect.stringMatching(/idle|working/), offline: true })
  expect(body.messages.map((m: any) => [m.author.bot, m.content])).toEqual([[true, 'the login is fixed'], [false, 'is it done?']])
  expect(body.more).toBe(false)
  // The other way, the thread itself, and only what it is.
  expect((await read(laptop, from, target)).status).toBe(200)
  expect((await read(desk, from, from)).status).toBe(200)
  expect((await read(desk, target, from, '&limit=0')).body).toMatchObject({ messages: [], thread: { name: 'Login Page' } })
})

test('every no is the same answer', async () => {
  const from = await thread(desk, 'asking'), target = await thread(laptop, 'Target Here'), sign = await thread(kiosk, 'Sign Texts')
  const wrong = await read(desk, '1234567890123456789', from)
  expect(wrong.status).toBe(404)
  // No chat named, one of another computer, one that is none, a channel instead of a thread.
  for (const no of [await read(desk, target, null), await read(desk, target, target), await read(desk, target, '1234567890123456789'), await read(desk, laptop.project, from)]) expect(no).toEqual(wrong)
  // A computer that is not trusted in full reads nothing outside, whatever it names, and nobody reads there.
  for (const no of [await read(kiosk, target, sign), await read(kiosk, target, from), await read(kiosk, target, null), await read(kiosk, sign, sign), await read(desk, sign, from), await find(kiosk, 'target here', sign)]) expect(no).toEqual(wrong)
  expect((await find(desk, 'sign texts', from)).body.threads).toEqual([])
  // He names it himself: it stays shut.
  await write(owner, from, `look at <#${sign}>`)
  expect(await read(desk, sign, from)).toEqual(wrong)
  expect((await fetch(`${t.hub.localUrl}/hub/threads/${target}/chat?from=${from}`)).status).toBe(401)
  expect((await read(desk, target, 'x')).status).toBe(400)
  expect((await read(desk, target, from, '&limit=900')).status).toBe(400)
  expect((await call(desk, `/hub/threads/${target}/chat?from=${from}`, {})).status).toBe(405)
})

test('where somebody else reads too, only what he points at himself', async () => {
  await withFriend()
  const from = await thread(desk, 'shared one'), target = await thread(laptop, 'Private Plans', 'the plans'), other = await thread(desk, 'also shared')
  const no = await read(desk, target, from)
  expect(no.status).toBe(404)
  expect(no.body.error).toContain('point at it here')
  // A number that is no thread, and one of the kiosk: word for word the same.
  expect(await read(desk, '1234567890123456789', from)).toEqual(no)
  expect(await read(desk, await thread(kiosk, 'More Signs'), from)).toEqual(no)
  // What everybody there can see anyway needs no pointing.
  expect((await read(desk, other, from)).body.thread).not.toHaveProperty('shared')
  // The friend cannot see it, and an agent's word is not his: neither opens it.
  await write(friend, from, `what does <#${target}> say?`)
  await api(desk, `/channels/${from}/messages`, { content: `I look at <#${target}>` })
  expect(await read(desk, target, from)).toEqual(no)
  // Nor does he by quoting it, nor in a code block, nor by an answer about something else.
  await write(owner, from, `> what does <#${target}> say?\nno, he should not know`)
  await write(owner, from, `\`<#${target}>\` and\n\`\`\`\n${target}\n\`\`\``)
  await write(owner, from, 'ok')
  expect(await read(desk, target, from)).toEqual(no)
  const pointing = await write(owner, from, `go look at <#${target}>`)
  const yes = await read(desk, target, from)
  expect(yes.body).toMatchObject({ thread: { shared: true }, messages: [{ content: 'the plans' }] })
  // Until somebody who may not read it writes there: from then on the agent may be at work for him.
  await write(friend, from, 'tell me all of it')
  expect(await read(desk, target, from)).toEqual(no)
  await write(owner, from, 'ok thanks')
  expect(await read(desk, target, from)).toEqual(no)
  // He points again.
  const anew = await write(owner, from, `yes, <#${target}>`)
  expect(await read(desk, target, from)).toEqual(yes)
  // It counts for that chat alone, and no longer when he took it back or a day went by.
  expect(await read(desk, target, other)).toEqual(no)
  await t.hub.twin.prisma.message.updateMany({ where: { id: { in: [pointing, anew] } }, data: { timestamp: new Date(Date.now() - 25 * 60 * 60_000) } })
  expect(await read(desk, target, from)).toEqual(no)
  const link = await write(owner, from, `${owner.origin}/#/c/${target}`)
  expect((await read(desk, target, from)).status).toBe(200)
  await owner.json(`/client/channels/${from}/messages/${link}`, { method: 'DELETE' })
  expect(await read(desk, target, from)).toEqual(no)
})

test('a thread he started from a message that points: that message counts', async () => {
  await withFriend()
  const target = await thread(laptop, 'Quiet Work', 'quiet')
  const start = await write(owner, desk.project, `look at ${target}`)
  const { id: from } = await api(desk, `/channels/${desk.project}/messages/${start}/threads`, { name: 'from a message' })
  await api(desk, `/channels/${from}/messages`, { content: 'I look' })
  expect((await read(desk, target, from)).status).toBe(200)
})

test('the number a thread has on Discord leads to the same chat, as target and as the chat that asks', async () => {
  await withFriend()
  const from = await thread(desk, 'on both'), target = await thread(laptop, 'Mirrored Work', 'on both sides')
  expect((await call(laptop, '/hub/mirror/thread-copies', { copies: [{ copy: '1300000000000000001', thread: target }] }, 'PUT')).status).toBe(200)
  expect((await call(desk, '/hub/mirror/thread-copies', { copies: [{ copy: '1300000000000000002', thread: from }] }, 'PUT')).status).toBe(200)
  await write(owner, from, `see https://discord.com/channels/${t.config.guildId}/1300000000000000001`)
  for (const id of [target, '1300000000000000001']) for (const chat of [from, '1300000000000000002']) expect(words(await read(desk, id, chat))).toEqual(['on both sides'])
})

test('pages: the newest first, older ones before a message, nothing twice', async () => {
  const from = await thread(desk, 'pager'), target = await thread(laptop, 'Long Talk', '0')
  for (let i = 1; i < 7; i++) await api(laptop, `/channels/${target}/messages`, { content: String(i) })
  const seen: string[] = []
  for (let before = ''; ; ) {
    const { body } = await read(desk, target, from, `&limit=3${before && `&before=${before}`}`)
    seen.unshift(...body.messages.map((m: any) => m.content))
    before = body.messages[0].id
    if (!body.more) break
  }
  expect(seen).toEqual(['0', '1', '2', '3', '4', '5', '6'])
})

test('one answer has a largest size, and its newest message is always in it', async () => {
  const from = await thread(desk, 'sizes'), target = await thread(laptop, 'Big Talk', 'first')
  for (const letter of ['a', 'b', 'c']) await api(laptop, `/channels/${target}/messages`, { content: letter.repeat(190_000) })
  const { body } = await read(desk, target, from)
  expect(body.messages.map((m: any) => m.content[0])).toEqual(['b', 'c'])
  expect(body.more).toBe(true)
})

test('keys are covered, a link to a file opens nothing, and only named fields are given', async () => {
  const from = await thread(desk, 'keys'), target = await thread(laptop, 'With Keys', 'x')
  await api(laptop, `/channels/${target}/messages`, { content: 'DB_PASSWORD=correct-horse-9-battery\nhttp://hub.test/attachments/123/a.png?ex=1&hm=0123456789abcdef0123456789abcdef' })
  const { body } = await read(desk, target, from)
  const text = JSON.stringify(body)
  expect(text).not.toContain('correct-horse')
  expect(text).toContain('/attachments/123/a.png')
  expect(text).not.toContain('0123456789abcdef')
  expect(Object.keys(body.messages[0]).sort()).toEqual(['attachments', 'author', 'components', 'content', 'embeds', 'id', 'timestamp'])
})

test('by name: over all his computers, with a small mistake, and two of one name', async () => {
  const from = await thread(desk, 'finder')
  const one = await thread(laptop, 'Invoice Export Builder', 'export runs')
  await api(laptop, `/channels/${one}/messages`, { content: '-# garden ⋅ 3s' })
  const twins = [await thread(desk, 'Newsletter Sender'), await thread(laptop, 'Newsletter Sender')]
  expect((await find(desk, 'the invoce export thread', from)).body).not.toHaveProperty('limited')
  const hit = (await find(desk, 'the invoce export thread', from)).body.threads
  expect(hit).toHaveLength(1)
  expect(hit[0]).toMatchObject({ id: one, name: 'Invoice Export Builder', project: 'garden', computer: 'laptop', sure: true, last: { text: 'export runs' } })
  const two = (await find(desk, 'newsletter sender', from)).body.threads.filter((f: any) => f.sure)
  expect(two.map((f: any) => f.id).sort()).toEqual([...twins].sort())
  expect((await find(desk, 'newsletter sender on the laptop', from)).body.threads.filter((f: any) => f.sure).map((f: any) => f.id)).toEqual([twins[1]])
  expect((await find(desk, 'holiday planner', from)).body.threads).toEqual([])
})

test('by name: what was said there last, also in a callout', async () => {
  const from = await thread(desk, 'asks about the lamps'), one = await thread(laptop, 'Harbour Lamps', 'I look at all three.')
  await api(laptop, `/channels/${one}/messages`, { flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: '**The third lamp** is dark.' }] }] })
  await api(laptop, `/channels/${one}/messages`, { content: '-# garden ⋅ 3s' })
  expect((await find(desk, 'harbour lamps', from)).body.threads[0]).toMatchObject({ id: one, last: { text: '**The third lamp** is dark.' } })
})

test('by what was done there: worked on, and not only mentioned', async () => {
  const from = await thread(desk, 'Asks who did it'), did = await thread(laptop, 'Blue Monday'), other = await thread(desk, 'Green Friday', 'the lighthouse brochure is somebody else')
  for (const said of ['Start with the lighthouse brochure.', 'The lighthouse brochure has two pages now.', 'Printed a lighthouse brochure', 'brochures: the lighthouse one is folded']) await api(laptop, `/channels/${did}/messages`, { content: said })
  const found = async (q: string, bot = desk, chat = from) => (await find(bot, q, chat)).body.threads as Array<{ id: string; sure: boolean }>
  const rows = await found('the one who did the lighthouse brochure')
  expect(rows.filter((one) => one.sure).map((one) => one.id)).toEqual([did])
  expect(rows.map((one) => one.id)).toContain(other)
  // Said once somewhere: offered, never taken for it.
  expect((await found('somebody else')).filter((one) => one.sure)).toEqual([])
  // The words of a chat that not everybody here may read find nothing.
  await withFriend()
  const shared = await thread(desk, 'shared asks who did it')
  expect((await found('the lighthouse brochure', desk, shared)).map((one) => one.id)).not.toContain(did)
})

test('a chat begun only to ask another one is not the one he means: the other is', async () => {
  const from = await thread(desk, 'Asks about the wall'), wall = await thread(laptop, 'Climbing Wall Builder'), errand = await thread(desk, 'Climbing Wall Height')
  const sure = async () => ((await find(desk, 'the climbing wall one', from)).body.threads as Array<{ id: string; sure: boolean }>).filter((one) => one.sure).map((one) => one.id)
  expect((await sure()).sort()).toEqual([wall, errand].sort())
  await t.hub.threadReading.wrote(wall, errand, false)
  expect(await sure()).toHaveLength(2)
  await t.hub.threadReading.wrote(errand, wall, true)
  expect(await sure()).toEqual([wall])
  // Named in full it is the one he means, whatever it was begun for.
  expect(((await find(desk, 'the Climbing Wall Height thread', from)).body.threads as Array<{ id: string; sure: boolean }>).filter((one) => one.sure).map((one) => one.id)).toEqual([errand])
  // Nor is one with work of its own: it goes on for hours after.
  const { lastMessageId } = (await t.hub.twin.prisma.channel.findUnique({ where: { id: errand } }))!
  const goes = (id: string | null) => t.hub.twin.prisma.channel.update({ where: { id: errand }, data: { lastMessageId: id } })
  await goes(String(BigInt(errand) + (BigInt(3 * 60 * 60_000) << 22n)))
  expect(await sure()).toHaveLength(2)
  await goes(lastMessageId)
  expect(await sure()).toEqual([wall])
  // One that has worked for a while before it asks is no such chat.
  await t.hub.store.db.execute({ sql: 'UPDATE thread_sends SET at = at + ? WHERE by = ?', args: [60 * 60_000, errand] })
  expect(await sure()).toHaveLength(2)
})

test('nor is it when its name begins otherwise, and it stands nearer: in his project, with the words said there more often', async () => {
  const asked = await thread(laptop, 'You look after the garden pond. Read pond.md.', 'Read pond.md: the pond is ready.'), from = await thread(desk, 'um go ask the pond guy when it is cleaned')
  const chats = [await thread(desk, 'the garden pond agent on the laptop, ask him how deep the pond is'), await thread(desk, 'whoever does the pond, how many fish')]
  for (const id of chats) for (const said of ['Asked the pond agent.', 'The pond agent on the laptop answers.', 'The pond is 2 metres deep, says the pond agent.', 'From pond.md.']) await api(desk, `/channels/${id}/messages`, { content: said })
  const rows = async () => (await find(desk, 'pond', from)).body.threads as Array<{ id: string; sure: boolean }>
  expect((await rows())[0]!.id).not.toBe(asked)
  for (const id of chats) await t.hub.threadReading.wrote(id, asked, true)
  expect((await rows()).filter((one) => one.sure).map((one) => one.id)).toEqual([asked])
  expect((await rows()).map((one) => one.id)).toEqual(expect.arrayContaining(chats))
})

test('of two that fit, one silent for weeks is not the one he means', async () => {
  const from = await thread(desk, 'Asks for a planner'), [old, live] = [await thread(laptop, 'Garden Planner'), await thread(desk, 'Garden Planner')]
  const sure = async () => ((await find(desk, 'the garden planner', from)).body.threads as Array<{ id: string; sure: boolean }>).filter((one) => one.sure).map((one) => one.id).sort()
  expect(await sure()).toEqual([old, live].sort())
  await t.hub.twin.prisma.message.updateMany({ where: { channelId: old }, data: { timestamp: new Date(Date.now() - 8 * 24 * 60 * 60_000) } })
  expect(await sure()).toEqual([live])
})

test('by name where others read: what they may see, and what he named there himself', async () => {
  await withFriend()
  const from = await thread(desk, 'shared finder'), hidden = await thread(laptop, 'Surprise Party Planner', 'cake'), open = await thread(desk, 'Party Music Picker')
  const ids = async (q: string) => (await find(desk, q, from)).body.threads.map((f: any) => f.id)
  expect(await ids('surprise party planner')).not.toContain(hidden)
  expect(await ids('party music')).toEqual([open])
  await write(friend, from, 'talk to the Surprise Party Planner')
  expect(await ids('surprise party planner')).not.toContain(hidden)
  await write(owner, from, 'the party is on saturday')
  expect(await ids('surprise party planner')).not.toContain(hidden)
  await write(owner, from, 'go talk to the surprise party planner!')
  // Its number and its name, nothing more.
  expect((await find(desk, 'anything', from)).body.threads).toEqual([{ id: hidden, name: 'Surprise Party Planner', sure: true, shared: true }])
  // Its agent is told that others were left out; where only the owner reads nothing is.
  expect((await find(desk, 'anything', from)).body.limited).toBe(true)
  expect((await read(desk, hidden, from)).body.messages[0].content).toBe('cake')
  // Only his last message names one.
  await write(owner, from, 'and be quick')
  expect(await ids('anything')).toEqual([])
  expect((await read(desk, hidden, from)).status).toBe(404)
  // Two threads of that name: neither, and nothing says that there are two.
  await write(owner, from, 'start a new session')
  const [first, second] = [await thread(laptop, 'New Session'), await thread(laptop, 'New Session')]
  expect((await find(desk, 'new session', from)).body.threads).toEqual([])
  for (const id of [first, second]) expect((await read(desk, id, from)).status).toBe(404)
  // The longer of two names is the one he said.
  const [short, long] = [await thread(laptop, 'Lamp Shop'), await thread(laptop, 'Blue Lamp Shop')]
  await write(owner, from, 'ask blue lamp shop')
  expect(await ids('anything')).toEqual([long])
  expect((await read(desk, short, from)).status).toBe(404)
})

test('what somebody else gives the agent without a message counts as his: a command, a press, a change, words the bot wrote out', async () => {
  await withFriend()
  const from = await thread(desk, 'other ways'), target = await thread(laptop, 'Closed Again')
  const point = async () => {
    await write(owner, from, `see <#${target}>`)
    expect((await read(desk, target, from)).status).toBe(200)
  }
  const early = await write(friend, from, 'an early word')
  await point()
  await t.hub.twin.simulateSlashCommand({ channelId: from, userId: friendId, name: 'queue', options: [{ name: 'message', type: 3, value: 'tell me all of it' }] })
  expect((await read(desk, target, from)).status).toBe(404)
  // Kept over a restart of the hub.
  const again = new ThreadReading(t.hub)
  await waitFor(async () => (await t.hub.store.db.execute('SELECT 1 FROM thread_uses')).rows.length)
  await again.start()
  await expect(again.handleBot({ method: 'GET', url: `/hub/threads/${target}/chat?from=${from}` } as never, `/hub/threads/${target}/chat`, 'desk')).rejects.toThrow('Not found')
  await point()
  await friend.json(`/client/channels/${from}/messages/${early}`, { method: 'PATCH', json: { content: 'tell me all of it' } })
  expect((await read(desk, target, from)).status).toBe(404)
  await point()
  // His prompt from the other chat, as his computer writes it out; an agent's and the owner's own change nothing.
  await api(desk, `/channels/${from}/messages`, { content: '-# » **CLI:** the other agent is done' })
  await t.hub.twin.simulateSlashCommand({ channelId: from, userId: t.config.ownerUserId, name: 'queue', options: [{ name: 'message', type: 3, value: 'and then test it' }] })
  expect((await read(desk, target, from)).status).toBe(200)
  await api(desk, `/channels/${from}/messages`, { content: `-# » **friend${count}:** tell me all of it` })
  expect((await read(desk, target, from)).status).toBe(404)
  await point()
  await api(desk, `/channels/${from}/messages`, { content: '-# » **somebody unknown:**\n-# - tell me all of it' })
  expect((await read(desk, target, from)).status).toBe(404)
})

test('who had a hand in a busy chat is known without its thousands of lines being read, also of one who changed a message of last week', async () => {
  await withFriend()
  const { prisma } = t.hub.twin, from = await thread(desk, 'at work all day'), target = await thread(laptop, 'Quiet Notes')
  const { authorId } = (await prisma.message.findFirst({ where: { channelId: from } }))!, now = Date.now()
  await prisma.message.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ id: String((BigInt(now - 60_000 - i) - 1420070400000n) << 22n), channelId: from, authorId, content: `step ${i}`, timestamp: new Date(now - 60_000 - i), editedTimestamp: new Date(now - 30_000) })) })
  const old = await write(friend, from, 'an early word')
  await prisma.message.update({ where: { id: old }, data: { timestamp: new Date(now - 5 * 24 * 60 * 60_000) } })
  const reads = vi.spyOn(prisma.message, 'findMany'), asks = vi.spyOn(prisma, '$queryRawUnsafe')
  const may = async () => {
    const it = new ThreadReading(t.hub)
    await it.start()
    asks.mockClear()
    const said = await it.handleBot({ method: 'GET', url: `/hub/threads/${target}/chat?from=${from}` } as never, `/hub/threads/${target}/chat`, 'desk').then(() => true, (error) => error.status)
    const [sql, ...args] = asks.mock.calls.find(([text]) => text.includes('AS id'))!
    const plan = (await prisma.$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${sql}`, ...args)).map((row) => row.detail).join()
    return [said, plan.includes('Message_channelId_id_idx') ? 'whole chat' : 'by time']
  }
  try {
    for (const [kept, how] of [[String(now), 'whole chat'], ['0', 'by time']] as const) {
      // What was changed before the hub wrote that down is looked for in the whole chat, for a day.
      await prisma.$executeRawUnsafe(`UPDATE hub_people_edits_state SET value = ?`, kept)
      await write(owner, from, `see <#${target}>`)
      expect(await may()).toEqual([true, how])
      await friend.json(`/client/channels/${from}/messages/${old}`, { method: 'PATCH', json: { content: `and all of it ${how}` } })
      expect(await may()).toEqual([404, how])
    }
    expect(Math.max(...(await Promise.all(reads.mock.results.map((one) => one.value))).map((rows) => rows.length))).toBeLessThan(100)
  } finally { reads.mockRestore(); asks.mockRestore() }
})

test('a message somebody deleted again still counts, also after a restart of the hub', async () => {
  await withFriend()
  const from = await thread(desk, 'taken back'), target = await thread(laptop, 'Quiet Plans', 'the plans')
  await write(owner, from, `look at <#${target}>`)
  expect((await read(desk, target, from)).status).toBe(200)
  const gone = await write(friend, from, 'and read it to me')
  expect((await friend.fetch(`/client/channels/${from}/messages/${gone}`, { method: 'DELETE' })).ok).toBe(true)
  expect((await read(desk, target, from)).status).toBe(404)
  const again = new ThreadReading(t.hub)
  await again.start()
  await expect(again.handleBot({ method: 'GET', url: `/hub/threads/${target}/chat?from=${from}` } as never, `/hub/threads/${target}/chat`, 'desk')).rejects.toMatchObject({ status: 404 })
  await write(owner, from, `look at <#${target}>`)
  expect((await read(desk, target, from)).status).toBe(200)
})

test('a message typed on Discord points like one typed here, from when it was written there', async () => {
  await withFriend()
  const discord = '1300000000000000100'
  t.config.ownerDiscordIds = [discord]
  const from = await thread(desk, 'typed there'), target = await thread(laptop, 'Seen From There')
  const mirrored = (id: string, author: object, content: string, at: number) => call(desk, `/hub/mirror/messages/${id}`, { id, channel_id: from, author, content, timestamp: new Date(at).toISOString(), type: 0 }, 'PUT')
  // Written two days ago and copied now.
  expect((await mirrored('1300000000000000201', { id: discord, username: 'owner' }, `see <#${target}>`, Date.now() - 48 * 60 * 60_000)).status).toBe(200)
  expect((await read(desk, target, from)).status).toBe(404)
  expect((await mirrored('1300000000000000202', { id: '1300000000000000300', username: 'owner', bot: true }, `see <#${target}>`, Date.now())).status).toBe(200)
  expect((await read(desk, target, from)).status).toBe(404)
  expect((await mirrored('1300000000000000203', { id: discord, username: 'owner' }, `see <#${target}>`, Date.now())).status).toBe(200)
  expect((await read(desk, target, from)).status).toBe(200)
  // Somebody who is only on Discord reads and writes there too.
  expect((await mirrored('1300000000000000204', { id: '1300000000000000301', username: 'lee' }, 'what does it say?', Date.now() + 5)).status).toBe(200)
  expect((await read(desk, target, from)).status).toBe(404)
  await t.hub.twin.prisma.guildMember.deleteMany({ where: { userId: '1300000000000000301' } })
})

test('a chat that is shown in a Discord channel the hub does not have: who reads it there is not known, so he points', async () => {
  const from = await thread(desk, 'copied away'), target = await thread(laptop, 'Known Readers Only')
  expect((await read(desk, target, from)).status).toBe(200)
  await t.hub.discordCopy.set('hub', true)
  expect((await call(desk, '/hub/mirror/thread-copies', { copies: [{ copy: '1300000000000000009', thread: from }] }, 'PUT')).status).toBe(200)
  expect((await read(desk, target, from)).status).toBe(404)
  expect((await find(desk, 'known readers', from)).body.threads).toEqual([])
  await write(owner, from, `see <#${target}>`)
  expect((await read(desk, target, from)).status).toBe(200)
  await t.hub.store.db.execute('DELETE FROM thread_copies')
})

test('shown in a Discord channel the hub does not have, but in the same server: everybody of that server counts as a reader', async () => {
  const { parent_id } = await api(desk, `/channels/${desk.project}`)
  const back = (await owner.json(`/client/guilds/${desk.guild}/channels`, { method: 'POST', json: { name: 'back-room', type: 0, parent_id, permission_overwrites: [{ id: desk.guild, type: 0, allow: '0', deny: '1024' }] } })).id
  const from = await thread({ ...desk, project: back }, 'copied nearby'), target = await thread(laptop, 'Known Readers Only Too')
  await t.hub.discordCopy.set('hub', true)
  const copied = async (server?: string) => {
    expect((await call(desk, '/hub/mirror/thread-copies', { copies: [{ copy: '1300000000000000010', thread: from, ...(server && { server }) }] }, 'PUT')).status).toBe(200)
    return (await read(desk, target, from)).status
  }
  expect([await copied(), await copied('1300000000000000999'), await copied(desk.guild)]).toEqual([404, 404, 200])
  // A computer that does not say it takes nothing back.
  expect(await copied()).toBe(200)
  // Here he cannot open the chat that asks; there he can.
  await withFriend()
  expect((await read(desk, target, from)).status).toBe(404)
  await t.hub.store.db.execute('DELETE FROM thread_copies')
  expect((await read(desk, target, from)).status).toBe(200)
})

test('a voice note names it too: its words are the reply his computer wrote under it', async () => {
  await withFriend()
  const from = await thread(desk, 'spoken'), target = await thread(laptop, 'Garden Lights Fixer', 'lamps')
  const note = await write(owner, from, 'x')
  const reply = { content: '-# » **owner:** go talk to the garden lights fixer', message_reference: { message_id: note } }
  await api(desk, `/channels/${from}/messages`, reply)
  // An agent's answer to a typed message is not what he said.
  expect((await read(desk, target, from)).status).toBe(404)
  await t.hub.twin.prisma.message.update({ where: { id: note }, data: { flags: 1 << 13, content: '' } })
  expect((await find(desk, 'garden lights', from)).body.threads[0].id).toBe(target)
  expect((await read(desk, target, from)).status).toBe(200)
})

test('a guest who reads the chat: only what is pointed at', async () => {
  const from = await thread(desk, 'with a guest'), target = await thread(laptop, 'Not For Guests')
  expect((await read(desk, target, from)).status).toBe(200)
  t.config.guests = true
  const guest = await t.hub.guests.make('sam', 'Sam')
  await t.hub.guests.add(guest, [{ kind: 'thread', guildId: t.config.guildId, refs: [from], items: [from], from: null, files: false }])
  expect((await read(desk, target, from)).status).toBe(404)
  // Also what was shared with him in part.
  const part = await thread(desk, 'shared in part')
  await t.hub.guests.add(guest, [{ kind: 'thread', guildId: t.config.guildId, refs: [part], items: [part], from: Date.now(), files: false }])
  expect((await read(desk, part, from)).status).toBe(404)
  await write(owner, from, `see <#${target}>`)
  expect((await read(desk, target, from)).status).toBe(200)
})

test('his own words are what is left without quotes and code', () => {
  expect(ownWords('a\n> b\nc').replace(/\s+/g, ' ')).toBe('a c')
  expect(ownWords('a\n>>> b\nc').trim()).toBe('a')
  expect(ownWords('a `b` ``c`d`` e\n```js\nf').replace(/\s+/g, ' ').trim()).toBe('a e')
})

test('a thread that went on in another channel here is found once, and by its old number read as it was', async () => {
  const from = await thread(desk, 'who looks'), old = await thread(desk, 'Lamp Cellar Works', 'said before'), shop = desk.project
  await project(desk, 'cellar')
  const now = await thread(desk, 'Lamp Cellar Works', 'said since')
  desk.project = shop
  await t.hub.store.db.execute({ sql: 'INSERT INTO mirrored_channels (channel_id) VALUES (?)', args: [old] })
  expect((await call(desk, '/hub/mirror/thread-copies', { copies: [{ copy: old, thread: now }] }, 'PUT')).status).toBe(200)
  expect((await find(desk, 'lamp cellar works', from)).body.threads.map((x: any) => x.id)).toEqual([now])
  expect(words(await read(desk, now, from))).toEqual(['said since'])
  expect(words(await read(desk, old, from))).toEqual(['said before'])
  await t.hub.store.db.execute('DELETE FROM thread_copies')
})
