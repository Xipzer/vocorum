// The red number says the same whether the window is open or closed. Each case is walked once, in a chat of its own, and three
// are asked: the page (the real store, given the frames its window gets), the hub's count for a page that opens now, and what
// the hub tells an app whose window is closed. What makes a sound stands beside it: it is another question.

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { counts } from '../src/red-number.ts'
import { api } from '../web/src/api.ts'
import { mentionTotal, store } from '../web/src/store.ts'
import { appSocket, type AppSocket } from './app-socket.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

type Json = any
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice, app: AppSocket
let me = '', samId = '', guild = '', builders = ''
const frames: Array<{ t: string; d: Json }> = []

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  ;[me, guild] = [t.config.ownerUserId, t.config.guildId]
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'sam' } })
  samId = invite.user.id
  await t.hub.store.setProfile(samId, { tailscaleLogin: 'sam@example.test' })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.test' })
  await sam.pair(invite.code)
  builders = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Builders', mentionable: true } })).id
  await owner.json(`/client/guilds/${guild}/members/${me}/roles`, { method: 'PUT', json: { roles: [builders] } })
  const line = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  line.on('message', (data) => frames.push(JSON.parse(String(data))))
  await new Promise((open) => line.once('open', open))
  app = await appSocket(t.hub, (await t.hub.store.createDevice('desk', null, 'app')).id)
  app.say('alerts.hello', { v: 1, badge: 1 })
  app.focus(null, false, { id: 'first', beside: 0, threads: [] })
  class Kept {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  vi.stubGlobal('localStorage', new Kept())
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  for (const name of ['markUnread', 'schedules', 'routines', 'requests', 'markRead'] as const) vi.spyOn(api as Json, name).mockResolvedValue({})
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  vi.spyOn(api, 'state').mockImplementation(async () => owner.json('/client/state'))
  vi.spyOn(api, 'inbox').mockImplementation(async (scope) => owner.json(`/client/inbox?channel_id=${(scope as Json).channelId}`))
  store.setOnline(true)
}, 60_000)
afterAll(async () => {
  vi.restoreAllMocks()
  await t?.cleanup()
})

const say = (by: TestDevice, channel: string, content: string, more: object = {}) => by.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, ...more } })
const set = (scope: string, json: object) => owner.json(`/client/notifications/${scope}`, { method: 'PUT', json })
const channel = async (name: string) => (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name } })).id as string
const read = (chats: string[]) => owner.fetch('/client/read', { method: 'PUT', json: { read: Object.fromEntries(chats.map((id) => [id, store.lasts[id]])) } })
const hour = () => Date.now() + 3600_000
const settle = async () => {
  await t.hub.events.flush()
  await t.hub.search.flush()
  await t.hub.notifications.flush()
}

type Case = { name: string; before?: (chat: string) => Promise<unknown>; does: (chat: string) => Promise<unknown>; after?: (chat: string) => Promise<unknown>; direct?: true; counts: number; sounds: boolean }
const cases: Case[] = [
  { name: 'a mention', does: (chat) => say(sam, chat, `<@${me}> look`), counts: 1, sounds: true },
  { name: 'a mention in a chat set to Nothing', before: (chat) => set(chat, { level: 'nothing' }), does: (chat) => say(sam, chat, `<@${me}> look`), counts: 1, sounds: false },
  { name: 'a mention in a muted chat', before: (chat) => set(chat, { muted_until: hour() }), does: (chat) => say(sam, chat, `<@${me}> look`), counts: 1, sounds: true },
  { name: 'a mention in a muted server', before: () => set(guild, { muted_until: hour() }), does: (chat) => say(sam, chat, `<@${me}> look`), after: () => set(guild, { muted_until: null }), counts: 1, sounds: true },
  { name: 'a mention sent silent', does: (chat) => say(sam, chat, `<@${me}> look`, { flags: 1 << 12 }), counts: 1, sounds: false },
  { name: 'a mention during Do Not Disturb', before: () => t.hub.presence.choose(me, { status: 'dnd' }), does: (chat) => say(sam, chat, `<@${me}> look`), after: () => t.hub.presence.choose(me, { status: 'online' }), counts: 1, sounds: false },
  { name: 'everyone', does: (chat) => say(sam, chat, '@everyone look'), counts: 1, sounds: true },
  { name: 'a role of his', does: (chat) => say(sam, chat, `<@&${builders}> look`), counts: 1, sounds: true },
  { name: 'a reply that pings', does: async (chat) => say(sam, chat, 'Blue.', { message_reference: { message_id: (await say(owner, chat, 'Which colour?')).id } }), counts: 1, sounds: true },
  { name: 'a reply that does not ping', does: async (chat) => say(sam, chat, 'Blue.', { message_reference: { message_id: (await say(owner, chat, 'Which colour?')).id }, allowed_mentions: { replied_user: false } }), counts: 0, sounds: false },
  { name: 'a mention in a thread that is closed after it', does: async (chat) => {
    const thread = (await owner.json(`/client/channels/${chat}/messages/${(await say(owner, chat, 'plans')).id}/threads`, { method: 'POST', json: { name: 'plans' } })).id
    await say(sam, thread, `<@${me}> look`)
    await settle()
    await owner.fetch(`/client/channels/${thread}`, { method: 'PATCH', json: { archived: true } })
  }, counts: 1, sounds: true },
  { name: 'any other message', does: (chat) => say(sam, chat, 'look'), counts: 0, sounds: false },
  { name: 'any other message in a chat set to All messages', before: (chat) => set(chat, { level: 'all' }), does: (chat) => say(sam, chat, 'look'), counts: 0, sounds: true },
  { name: 'his own message', does: (chat) => say(owner, chat, `<@${me}> note to self`), counts: 0, sounds: false },
  { name: 'a direct message', direct: true, does: (chat) => say(sam, chat, 'look'), counts: 1, sounds: true },
  { name: 'a direct message in a muted chat', direct: true, before: (chat) => set(chat, { muted_until: hour() }), does: (chat) => say(sam, chat, 'look'), after: async (chat) => { await read([chat]); await set(chat, { muted_until: null }) }, counts: 0, sounds: false },
]

test.each(cases)('$name: $counts on the open page and on the closed app alike', async ({ before, does, after, direct, counts: more, sounds }) => {
  const chat = direct ? (await owner.json('/client/dms', { method: 'POST', json: { user_id: samId } })).id : await channel(`chat-${frames.length}`)
  await before?.(chat)
  await settle()
  await store.loadState()
  expect(mentionTotal(store.data.mentions)).toBe(0)
  const [heard, alerts] = [frames.length, app.alerts.length]
  await does(chat)
  await settle()
  // The open page.
  for (const { t: type, d } of frames.slice(heard)) if (type === 'MESSAGE_CREATE') (store as Json).applyEvent(type, d)
  expect(mentionTotal(store.data.mentions), 'the open page').toBe(more)
  // A page opened now.
  await store.loadState()
  expect(mentionTotal(store.data.mentions), 'a page opened now').toBe(more)
  // The app with its window closed. Nothing is said when nothing changed.
  if (more) await waitFor(() => app.numbers.at(-1) === more)
  else await new Promise((r) => setTimeout(r, 700))
  expect(app.numbers.at(-1) ?? 0, 'the closed app').toBe(more)
  expect(app.alerts.length > alerts, 'an alert').toBe(sounds)
  // Read on another device: nothing waits any more, there as here.
  await read(Object.keys(store.data.mentions))
  await after?.(chat)
  if (more) await waitFor(() => app.numbers.at(-1) === 0)
}, 20_000)

// Nothing in what is told says that he counted there before: the closed app cannot know, and its hub says the number.
test('a mention edited out, a chat deleted with its mention, or taken from him: the closed app counts it no more', async () => {
  const base = app.numbers.at(-1) ?? 0, now = (more: number) => waitFor(() => app.numbers.at(-1) === base + more)
  const chat = await channel('three-ways'), one = await say(sam, chat, `<@${me}> look`)
  await now(1)
  await sam.json(`/client/channels/${chat}/messages/${one.id}`, { method: 'PATCH', json: { content: 'Nothing.' } })
  await now(0)
  await say(sam, chat, `<@${me}> look again`)
  await now(1)
  const thread = (await owner.json(`/client/channels/${chat}/messages/${one.id}/threads`, { method: 'POST', json: { name: 'plans' } })).id
  await say(sam, thread, `<@${me}> look here`)
  await now(2)
  await owner.fetch(`/client/channels/${thread}`, { method: 'DELETE' })
  await now(1)
  await owner.fetch(`/client/channels/${chat}`, { method: 'DELETE' })
  await now(0)
}, 40_000)

test('words inside a card name him too, his own call does not wait for him, a board carrier is no message', () => {
  const card = { author: { id: '9' }, content: '', components: [{ type: 17, components: [{ type: 10, content: 'Ask <@31>' }] }] }
  expect(counts(card, '31', [], null)).toBe(true)
  expect(counts({ author: { id: '9' }, type: 3, call: { participants: ['9'] } }, '31', [], { muted: false })).toBe(true)
  expect(counts({ author: { id: '9' }, type: 3, call: { participants: ['9', '31'] } }, '31', [], { muted: false })).toBe(false)
  expect(counts({ ...card, board_carrier: true }, '31', [], null)).toBe(false)
})

test('a run that failed calls on the closed app until he has read its end, on any device', async () => {
  const chat = await channel('broken-errand')
  const end = (await say(sam, chat, 'It stopped')).id
  await settle()
  const things = vi.spyOn(t.hub.sessions, 'list').mockImplementation(() => [{ id: chat, state: 'failed', since: 'a', lastMessageId: end, ask: null }] as Json)
  const before = app.numbers.at(-1) ?? 0
  t.hub.events.send('SESSION_STATE', { id: chat, state: 'failed' }, { hubOwner: true })
  await waitFor(() => app.numbers.at(-1) === before + 1)
  await owner.fetch('/client/read', { method: 'PUT', json: { read: { [chat]: end } } })
  await waitFor(() => app.numbers.at(-1) === before)
  things.mockRestore()
})

test('beside his chats the closed app goes on with what its page counted', async () => {
  const asks: Json[] = [{ id: '501', state: 'waiting', since: 'a', ask: null }, { id: '502', state: 'waiting', since: 'a', ask: null }]
  const things = vi.spyOn(t.hub.sessions, 'list').mockImplementation(() => asks)
  const view = await t.hub.access.view(me)
  vi.spyOn(t.hub.access, 'view').mockResolvedValue({ ...view, listed: new Map([...view.listed, ['501', 0n], ['502', 0n], ['503', 0n]]) })
  const told = (state: string, id: string) => t.hub.events.send('SESSION_STATE', { id, state }, { hubOwner: true })
  // Two wait; he let one go on this device. Two more things are an edition's own.
  app.focus(null, false, { id: 'second', beside: 2, threads: ['501'] })
  await waitFor(() => (t.hub.iconNumbers as Json).devices.values().next().value.said.known.length === 2)
  asks.push({ id: '503', state: 'waiting', since: 'b', ask: null })
  told('waiting', '503')
  await waitFor(() => app.numbers.at(-1) === 4)
  // The app says the page's last word again when it connects: nothing new.
  app.focus(null, false, { id: 'second', beside: 2, threads: ['501'] })
  // Answered on another device.
  asks.splice(0, 1)
  told('idle', '501')
  told('waiting', '502')
  await waitFor(() => app.numbers.at(-1) === 3)
  things.mockRestore()
})
