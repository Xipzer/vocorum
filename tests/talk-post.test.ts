// Talk to a thread (src/talk-post.ts): the Talk bot posts what the person said in a thread's talk room
// to that thread as him, marked talk: true. Only the Talk bot, only while he is in that room, only into
// that thread; each post is recorded, and a typed message can never carry the mark.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let talk = ''
let desk = ''
let thread = ''
let otherThread = ''

const say = (credential: string, body: Record<string, unknown>) =>
  fetch(`${t.hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function room(channel: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()))
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
  })
  const told: unknown[] = []
  ws.on('message', (data, binary) => { if (!binary && ['voice', 'open'].includes(JSON.parse(String(data)).op)) told.push(JSON.parse(String(data))) })
  return { told, send: (message: object) => ws.send(JSON.stringify(message)), leave: async () => { ws.close(); await closed } }
}

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  const a = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  const b = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  ;[talk, desk] = [a, b].map((m) => `${m.clientId}:${m.secret}`) as [string, string]
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const start = async (name: string) => {
    const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `Start ${name}` } })
    return (await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name } })).id as string
  }
  thread = await start('Plans')
  otherThread = await start('Other plans')
}, 60_000)

afterAll(() => t?.cleanup())

test('a name he says is posted as it is spelled here', async () => {
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Start' } })
  await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Marvenna notes' } })
  const r = await room(otherThread)
  try {
    expect((await (await say(talk, { channel_id: otherThread, user_id: t.config.ownerUserId, content: 'Ask Marvena about the plan' })).json() as { content: string }).content).toBe('Ask Marvenna about the plan')
  } finally { await r.leave() }
})

test('the Talk bot posts his turn as him, marked talk, while he is in that thread talk room', async () => {
  const me = t.config.ownerUserId
  // Not in the room yet.
  expect((await say(talk, { channel_id: thread, user_id: me, content: 'too early' })).status).toBe(409)
  const r = await room(thread)
  try {
    // Another machine's bot may not post as him.
    expect((await say(desk, { channel_id: thread, user_id: me, content: 'not the talk bot' })).status).toBe(403)
    // Only into the thread whose room he is in, and only as him.
    expect((await say(talk, { channel_id: otherThread, user_id: me, content: 'wrong thread' })).status).toBe(409)
    expect((await say(talk, { channel_id: thread, user_id: generateSnowflake(), content: 'someone else' })).status).toBe(409)
    expect((await say(talk, { channel_id: thread, user_id: me, content: '' })).status).toBe(400)

    const sent = await say(talk, { channel_id: thread, user_id: me, content: 'Make the plan shorter', nonce: 'turn-1' })
    expect(sent.status).toBe(200)
    const message = (await sent.json()) as { id: string; author: { id: string }; content: string; talk?: boolean }
    expect(message).toMatchObject({ author: { id: me }, content: 'Make the plan shorter', talk: true })
    // A retry after a lost answer is the same message.
    expect(((await (await say(talk, { channel_id: thread, user_id: me, content: 'Make the plan shorter', nonce: 'turn-1' })).json()) as { id: string }).id).toBe(message.id)
    const read = (await owner.json(`/client/channels/${thread}/messages`)).messages as Array<{ id: string; talk?: boolean }>
    expect(read.filter((m) => m.talk).map((m) => m.id)).toEqual([message.id])
    const audit = (await t.hub.store.db.execute({ sql: 'SELECT channel_id, user_id, machine FROM talk_posts WHERE message_id = ?', args: [message.id] })).rows
    expect(audit.map((row) => ({ ...row }))).toEqual([{ channel_id: thread, user_id: me, machine: 'talk' }])
  } finally {
    await r.leave()
  }
  // He left: a turn heard just before is not posted later.
  expect((await say(talk, { channel_id: thread, user_id: me, content: 'after he left' })).status).toBe(409)
})

test('he goes on after a pause: the hub makes his last turn longer in one step, and only that one, while nobody answered', async () => {
  const me = t.config.ownerUserId
  const r = await room(thread)
  const post = async (body: Record<string, unknown>) => {
    const answer = await say(talk, { channel_id: thread, user_id: me, ...body })
    return { status: answer.status, ...((await answer.json()) as { id: string; content: string }) }
  }
  const all = async () => (await owner.json(`/client/channels/${thread}/messages`)).messages as Array<{ id: string; content: string; talk?: boolean }>
  const there = async () => (await all()).map((m) => m.content)
  const bot = (content: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${thread}/messages`, { method: 'POST', headers: { authorization: `Bot ${desk}`, 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
  const events: string[] = []
  const off = t.hub.twin.observeDispatches((event, data) => {
    const m = data as { id: string; content?: string; replaces?: string }
    if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_DELETE') events.push(`${event} ${m.content ?? m.id}${m.replaces ? ` for ${m.replaces}` : ''}`)
  })
  const count = async () => (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread } })).messageCount
  try {
    const half = await post({ content: 'Make the plan.' })
    await bot('-# *using some/model ⋅ build*')
    const before = await count()
    events.length = 0
    const rest = { content: 'much shorter', nonce: 'rest-1', joins: half.id }
    // The same send twice at once, and again after a lost answer: one message.
    const [one, two] = await Promise.all([post(rest), post(rest)])
    expect(one).toMatchObject({ status: 200, content: 'Make the plan much shorter' })
    expect(two.id).toBe(one.id)
    expect((await post(rest)).id).toBe(one.id)
    expect(events).toEqual([`MESSAGE_CREATE Make the plan much shorter for ${half.id}`, `MESSAGE_DELETE ${half.id}`])
    expect(await there()).not.toContain('Make the plan.')
    expect((await all()).find((m) => m.id === one.id)?.talk).toBe(true)
    expect(await count()).toBe(before)
    // And once more.
    const more = await post({ content: 'And in blue.', joins: one.id })
    expect(more).toMatchObject({ status: 200, content: 'Make the plan much shorter And in blue.' })
    // The half that is gone joins nothing.
    expect((await post({ content: 'x', joins: half.id })).status).toBe(409)
    // No secret, also not in two halves.
    const secret = await post({ content: 'My key is sk-ant-api03-abcdefghijkl' })
    if (secret.status === 200) expect((await post({ content: 'x', joins: secret.id })).status).not.toBe(500)

    const refused = async (first: string, then: (id: string) => Promise<unknown>) => {
      const turn = await post({ content: first })
      expect(turn.status).toBe(200)
      await then(turn.id)
      expect((await post({ content: 'and the rest', joins: turn.id })).status).toBe(409)
      expect(await there()).toContain(first)
      expect(await there()).not.toContain(`${first} and the rest`)
    }
    await refused('The agent has begun', () => bot('-# ┣ shell _ls_'))
    await refused('He typed after it', () => owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: '-# *using his hands*' } }))
    await refused('It has a reaction', (id) => t.hub.twin.prisma.reaction.create({ data: { messageId: id, userId: me, emoji: '👍' } }))
    await refused('He edited it', async (id) => { await t.hub.twin.prisma.message.update({ where: { id }, data: { editedTimestamp: new Date() } }) })
    await refused('A minute ago', (id) => t.hub.store.db.execute({ sql: 'UPDATE talk_posts SET at = at - 61000 WHERE message_id = ?', args: [id] }))
    await refused('From another device', (id) => t.hub.store.db.execute({ sql: "UPDATE talk_posts SET device_id = 'other' WHERE message_id = ?", args: [id] }))
    const typed = await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'typed by hand' } })
    expect((await post({ content: 'x', joins: typed.id })).status).toBe(409)
    expect(await there()).toContain('typed by hand')
    // The write fails at its end: the first half is still there.
    const kept = await post({ content: 'Both or neither' })
    await t.hub.twin.prisma.$executeRawUnsafe(`CREATE TRIGGER no_more BEFORE INSERT ON "Message" BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    expect((await post({ content: 'at all', joins: kept.id })).status).toBeGreaterThanOrEqual(500)
    await t.hub.twin.prisma.$executeRawUnsafe('DROP TRIGGER no_more')
    expect(await there()).toContain('Both or neither')
  } finally {
    off()
    await r.leave()
  }
})

test('a typed message cannot mark itself as spoken', async () => {
  const typed = await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'typed', talk: true, extra: { talk: true } } })
  expect(typed.talk).toBeUndefined()
})

test('what the Talk bot says of its voice reaches the device he talks from, in that room only, and from no other bot', async () => {
  const tell = (credential: string, body: object) => fetch(`${t.hub.localUrl}/hub/talk/voice`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)
  const r = await room(thread)
  try {
    expect(await tell(desk, { channel_id: thread, voice: 'cut' })).toBe(403)
    expect(await tell(talk, { channel_id: thread, voice: 'louder' })).toBe(400)
    expect(await tell(talk, { channel_id: otherThread, voice: 'cut' })).toBe(200)
    for (const voice of ['low', 'full', 'cut']) expect(await tell(talk, { channel_id: thread, voice })).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(r.told).toEqual(['low', 'full', 'cut'].map((voice) => ({ op: 'voice', user_id: t.hub.voice.talkBot, voice })))
  } finally {
    await r.leave()
  }
})

test('a Talk that reads up to a line says so to the bot of the thread', async () => {
  const goes = vi.spyOn(t.hub.twin, 'simulateUserMessage')
  const r = await room(thread)
  try {
    const turn = async (more: object) => (await say(talk, { channel_id: thread, user_id: t.config.ownerUserId, content: 'How far is it?', ...more })).status
    for (const more of [{}, { line: true }, { line: false }]) expect(await turn(more)).toBe(200)
    expect(goes.mock.calls.map(([sent]) => sent.forItsBot)).toEqual([undefined, { line: true }, undefined])
    expect(await turn({ line: 'yes' })).toBe(400)
  } finally {
    goes.mockRestore()
    await r.leave()
  }
})

test('what he is saying reaches only the device he talks from, from the Talk bot alone', async () => {
  const tell = (credential: string, body: object) => fetch(`${t.hub.localUrl}/hub/talk/open`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)
  const r = await room(thread)
  try {
    expect(await tell(desk, { channel_id: thread, text: 'Move the' })).toBe(403)
    expect(await tell(talk, { channel_id: thread })).toBe(400)
    expect(await tell(talk, { channel_id: otherThread, text: 'Not here' })).toBe(200)
    expect(await tell(talk, { channel_id: thread, text: 'Move the' })).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(r.told).toEqual([{ op: 'open', text: 'Move the' }])
  } finally {
    await r.leave()
  }
})

test('what he has not heard goes with his turn, less what he has read, and no reader of the chat sees it', async () => {
  const told: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (told.push(how?.unheard), post(v, channel, body, how))
  const me = t.config.ownerUserId
  const read = (device: TestDevice, id: string) => device.json('/client/read', { method: 'PUT', json: { read: { [thread]: id } } })
  const other = await pairedDevice(t.hub, 'owner-tablet')
  const r = await room(thread)
  try {
    const at = BigInt(generateSnowflake())
    const unheard = [1n, 2n, 3n].map((n) => ({ id: String(at + n), from: `Answer ${n}` }))
    const turn = async (more: object = { unheard }) => (await say(talk, { channel_id: thread, user_id: me, content: 'Go on', ...more })).status
    expect(await turn({})).toBe(200)
    // The device he talks from marks the open thread as read by itself, also in his pocket.
    await read(owner, String(at + 3n))
    expect(await turn()).toBe(200)
    // It stood on the screen as he touched it; then he reads on another device.
    r.send({ op: 'seen', ids: [String(at + 2n), 'x', 7] })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await turn()).toBe(200)
    await read(other, String(at + 1n))
    expect(await turn()).toBe(200)
    expect(told).toEqual([[], ['Answer 1', 'Answer 2', 'Answer 3'], ['Answer 1', 'Answer 3'], ['Answer 3']])
    for (const wrong of ['x', [{ id: 'x', from: 'y' }], [{ id: '1', from: 'y'.repeat(101) }], [null]]) expect(await turn({ unheard: wrong })).toBe(400)
    expect(JSON.stringify(await owner.json(`/client/channels/${thread}/messages`))).not.toMatch(/unheard|Answer 1/)
  } finally {
    t.hub.api.postMessage = post
    await r.leave()
  }
})
