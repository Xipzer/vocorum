// "From now on" (src/guests.ts): a guest never learns a word, a file, a count or a sign of what was there before his start,
// by whichever way it could come up again. Each kind is asked for by itself.

import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice, ws: WebSocket
let id = '', channel = '', thread = ''
const heard: any[] = []
// All that was there before carries this word.
const OLD = 'quillfern'
const old: Record<string, string> = {}
const login = 'sam@example.org'
const post = (where: string, content: string, more: object = {}) => owner.json(`/client/channels/${where}/messages`, { method: 'POST', json: { content, ...more } })
const read = async (query = '') => (await sam.json(`/client/channels/${thread}/messages${query}`)) as { messages: any[]; hasMore: boolean }
const settled = async () => {
  const last = await post(thread, 'a mark')
  await waitFor(() => heard.some((e) => e.t === 'MESSAGE_CREATE' && e.d.id === last.id))
  await t.hub.events.flush()
}
const nothingOld = () => expect(heard.filter((e) => JSON.stringify(e).includes(OLD) || Object.entries(old).some(([k, x]) => k !== 'first' && JSON.stringify(e).includes(`"${x}"`)))).toEqual([])
const upload = async (name: string, text: string) => {
  const form = new FormData()
  form.append('file', new Blob([text], { type: 'text/plain' }), name)
  return (await owner.json('/client/uploads', { method: 'POST', body: form })).id as string
}

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub)
  channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'kimaki', type: 0 } })).id
  old.first = (await post(channel, `the first message ${OLD}`)).id
  thread = (await owner.json(`/client/channels/${channel}/messages/${old.first}/threads`, { method: 'POST', json: { name: `before ${OLD}` } })).id
  old.file = await upload(`${OLD}.txt`, OLD)
  old.message = (await post(thread, `said before ${OLD}`, { attachmentIds: [old.file] })).id
  old.last = (await post(thread, `the last before ${OLD}`)).id
  await owner.json(`/client/channels/${thread}`, { method: 'PATCH', json: { name: 'For Sam' } })
  id = await t.hub.guests.make('sam', 'Sam')
  await t.hub.store.setProfile(id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await sam.pair(await t.hub.store.createPairing('sam', { userId: id }))
  await new Promise((r) => setTimeout(r, 5))
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: Date.now(), files: true }])
  ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: sam.origin, cookie: sam.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (data) => heard.push(JSON.parse(String(data))))
  await new Promise((r) => ws.once('open', r))
}, 60_000)

afterAll(async () => {
  ws?.terminate()
  await t?.cleanup()
})

test('count and state: a thread with nothing in it yet, under its present name', async () => {
  const text = await (await sam.fetch('/client/state')).text(), [row] = JSON.parse(text).threads
  expect(row).toMatchObject({ id: thread, name: 'For Sam', message_count: 0, last_message_id: null })
  expect(text).not.toContain(OLD)
  for (const [, x] of Object.entries(old).filter(([k]) => k !== 'first')) expect(text).not.toContain(x)
})

test('history: neither the messages before nor the first one, by page, by id or from an older cursor', async () => {
  expect(await read()).toEqual({ messages: [], hasMore: false })
  for (const query of [`?before=${old.last}`, `?after=${old.first}`, `?after=1`, `?limit=1`, `?before=${old.message}&limit=1`]) expect([query, (await read(query)).messages]).toEqual([query, []])
  for (const x of [old.first, old.message, old.last]) expect((await sam.fetch(`/client/channels/${thread}/messages/${x}`)).status).toBe(404)
  const now = await post(thread, 'said now')
  expect((await read()).messages.map((m) => m.id)).toEqual([now.id])
  expect((await read('?thread_card=1') as any).thread_card).toMatchObject({ message_count: 1, last_message_id: now.id })
  expect((await sam.json(`/client/channels/${thread}/messages/${now.id}`)).content).toBe('said now')
})

test('live: what is said now arrives; an edit, a reaction, a pin, a preview or an end of what was there before does not', async () => {
  heard.length = 0
  await owner.json(`/client/channels/${thread}/messages/${old.message}`, { method: 'PATCH', json: { content: `edited ${OLD}` } })
  await owner.json(`/client/channels/${channel}/messages/${old.first}`, { method: 'PATCH', json: { content: `the first, edited ${OLD}` } })
  for (const method of ['PUT', 'DELETE']) await owner.fetch(`/client/channels/${thread}/messages/${old.message}/reactions/%F0%9F%91%8D`, { method })
  for (const method of ['PUT', 'DELETE']) await owner.fetch(`/client/channels/${thread}/pins/${old.message}`, { method })
  await t.hub.events.messageChanged(old.message!)
  const gone = old.last!
  await owner.fetch(`/client/channels/${thread}/messages/${gone}`, { method: 'DELETE' })
  await settled()
  nothingOld()
  expect(new Set(heard.map((e) => e.t))).toEqual(new Set(['MESSAGE_CREATE']))
  // The same of what is his: each comes.
  heard.length = 0
  const now = await post(thread, 'and now')
  await owner.json(`/client/channels/${thread}/messages/${now.id}`, { method: 'PATCH', json: { content: 'and now, edited' } })
  await owner.fetch(`/client/channels/${thread}/messages/${now.id}/reactions/%F0%9F%91%8D`, { method: 'PUT' })
  await owner.fetch(`/client/channels/${thread}/messages/${now.id}`, { method: 'DELETE' })
  await settled()
  expect(heard.filter((e) => [e.d.id, e.d.message_id].includes(now.id)).map((e) => e.t)).toEqual(['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_REACTION_ADD', 'MESSAGE_DELETE'])
})

test('an answer to an older message, a notice of a pin and a forward of older words carry nothing of it', async () => {
  heard.length = 0
  const answer = await post(thread, 'an answer', { reply_to: old.message, message_reference: { message_id: old.message, channel_id: thread } })
  const at = new Date(Date.now() - 86_400_000).toISOString()
  const forward = await post(thread, '')
    .catch(() => post(thread, 'carries'))
  // As a bot or the mirror writes them: an answer with what it answers in it, and a forward with the words of before.
  await t.hub.twin.prisma.message.update({ where: { id: answer.id }, data: { type: 19, messageReference: JSON.stringify({ type: 0, message_id: old.message, channel_id: thread }), extra: JSON.stringify({ referenced_message: { id: old.message, content: OLD } }) } })
  await t.hub.twin.prisma.message.update({ where: { id: forward.id }, data: { messageReference: JSON.stringify({ type: 1, message_id: old.message, channel_id: thread }), extra: JSON.stringify({ message_snapshots: [{ message: { content: OLD, timestamp: at, attachments: [{ id: old.file, filename: `${OLD}.txt`, url: 'x' }], embeds: [], type: 0 } }] }) } })
  for (const m of [answer, forward]) await t.hub.events.messageChanged(m.id)
  await settled()
  nothingOld()
  const { messages } = await read()
  expect(JSON.stringify(messages)).not.toContain(OLD)
  expect(messages.find((m) => m.id === answer.id)).toMatchObject({ type: 0, content: 'an answer' })
  expect(messages.find((m) => m.id === answer.id)).not.toHaveProperty('message_reference')
  expect(messages.find((m) => m.id === forward.id)).toMatchObject({ not_shared: ['forward'] })
  // An answer to something he has names it.
  const again = await post(thread, 'and again')
  await t.hub.twin.prisma.message.update({ where: { id: again.id }, data: { type: 19, messageReference: JSON.stringify({ type: 0, message_id: answer.id, channel_id: thread }) } })
  expect(await sam.json(`/client/channels/${thread}/messages/${again.id}`)).toMatchObject({ type: 19, message_reference: { message_id: answer.id } })
})

test('a file of before opens by no address, also when it is forwarded now; one sent now does', async () => {
  const link = (await owner.json(`/client/channels/${thread}/messages/${old.message}`)).attachments[0].url as string
  for (const address of [link, link.split('?')[0]!, `/attachments/${old.file}`]) expect([address, (await sam.fetch(address)).status]).toEqual([address, 404])
  const file = await upload('now.txt', 'sent now')
  await post(thread, 'with a file', { attachmentIds: [file] })
  const m = (await read()).messages.at(-1)
  expect(await (await sam.fetch(m.attachments[0].url)).text()).toBe('sent now')
})

test('what was written before and comes in later by an import stays out: its own time counts, not its arrival', async () => {
  heard.length = 0
  const late = await post(thread, `imported ${OLD}`)
  heard.length = 0
  await t.hub.twin.prisma.message.update({ where: { id: late.id }, data: { timestamp: new Date(Date.now() - 86_400_000) } })
  await t.hub.events.messageChanged(late.id)
  await settled()
  nothingOld()
  expect(JSON.stringify(await read())).not.toContain(OLD)
  await owner.fetch(`/client/channels/${thread}/messages/${late.id}`, { method: 'DELETE' })
})

test('the title: a new one arrives, earlier ones are in nothing he is told', async () => {
  heard.length = 0
  await owner.json(`/client/channels/${thread}`, { method: 'PATCH', json: { name: 'A new name' } })
  await settled()
  nothingOld()
  expect(heard.find((e) => e.t === 'THREAD_UPDATE')?.d).toMatchObject({ id: thread, name: 'A new name' })
  expect(await (await sam.fetch('/client/state')).text()).not.toContain(OLD)
})

test('shared again from now on, his app is told to read anew, and the words of between are gone', async () => {
  const was = (await sam.json('/client/state')).history.instance
  await post(thread, 'between the two')
  heard.length = 0
  await new Promise((r) => setTimeout(r, 5))
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: Date.now(), files: true }])
  await waitFor(() => heard.some((e) => e.t === 'ACCESS_CHANGED'))
  expect((await sam.json('/client/state')).history.instance).not.toBe(was)
  expect((await read()).messages).toEqual([])
  // Everything so far: then all of it, with the first message at its head.
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: null, files: true }])
  expect((await read()).messages.map((m) => m.content).slice(0, 2)).toEqual([`the first, edited ${OLD}`, `edited ${OLD}`])
})

test('an alert says that there is something new: no word, no name, no place, and none of what was there before', async () => {
  const push = t.hub.notifications
  const got: any[] = []
  const pushOne = (push as any).pushOne.bind(push)
  ;(push as any).pushOne = async (target: any, payload: any) => { got.push((push as any).asGiven(target, payload)); return 'sent' }
  const allow = push.allowEndpoint
  push.allowEndpoint = () => true
  const key = (await import('node:crypto')).createECDH('prime256v1')
  key.generateKeys()
  await sam.json('/client/push', { method: 'PUT', json: { endpoint: 'https://push.example/sam', keys: { p256dh: key.getPublicKey().toString('base64url'), auth: 'AAAAAAAAAAAAAAAAAAAAAA' } } })
  push.allowEndpoint = allow
  await sam.json(`/client/notifications/${thread}`, { method: 'PUT', json: { level: 'all' } })
  // A level of the owner's on the channel above is not his, and no question of an agent's is told him.
  expect((await sam.fetch(`/client/notifications/${channel}`, { method: 'PUT', json: { level: 'nothing' } })).status).toBe(404)
  const m = await post(thread, `alert ${OLD} <@${id}>`)
  await push.flush()
  expect(got).toHaveLength(1)
  expect(got[0]).toEqual({ kind: 'mention', title: 'New message', body: '', tag: thread, url: `/?channel=${thread}&message=${m.id}`, channel_id: thread, guild_id: t.config.guildId, message_id: m.id })
  got.length = 0
  await post(channel, `beside it ${OLD} @everyone <@${id}>`)
  await push.flush()
  expect(got).toEqual([])
  expect(await sam.json('/client/notifications')).toMatchObject({ settings: { [thread]: { level: 'all' } }, push_subscribed: true })
  ;(push as any).pushOne = pushOne
})
