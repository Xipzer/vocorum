// Talk to a thread (src/talk-post.ts): the Talk bot posts what the person said in a thread's talk room
// to that thread as him, marked talk: true. Only the Talk bot, only while he is in that room, only into
// that thread; each post is recorded, and a typed message can never carry the mark.
import { afterAll, beforeAll, expect, test } from 'vitest'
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
  return { leave: async () => { ws.close(); await closed } }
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

test('a typed message cannot mark itself as spoken', async () => {
  const typed = await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'typed', talk: true, extra: { talk: true } } })
  expect(typed.talk).toBeUndefined()
})
