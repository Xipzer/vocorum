// Nothing a guest says, presses or does reaches an agent (src/guests.ts): his short list has no such address, his right
// (View alone) refuses what is behind it, and the gateway tells no bot of him. Each is tried here with the ones before it
// taken away.

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice, gateway: WebSocket
let id = '', thread = '', mine = '', buttons = '', poll = '', token = ''
const told: Array<{ t: string; d: any }> = []
const bot = async (path: string, json: unknown, method = 'POST') => (await fetch(`${t.hub.localUrl}/api/v10${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(json) })).json() as Promise<any>

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  const added = await t.hub.store.addBot('test-worker')
  token = `${added.clientId}:${added.secret}`
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'kimaki', type: 0 } })).id
  const starter = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'starts' } })
  thread = (await owner.json(`/client/channels/${channel}/messages/${starter.id}/threads`, { method: 'POST', json: { name: 'work' } })).id
  mine = (await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'an order' } })).id
  const row = (...components: object[]) => ({ type: 1, components })
  buttons = (await bot(`/channels/${thread}/messages`, { content: 'choose', components: [row({ type: 2, style: 1, label: 'Yes', custom_id: 'yes' }), row({ type: 3, custom_id: 'pick', options: [{ label: 'a', value: 'a' }] })] })).id
  poll = (await bot(`/channels/${thread}/messages`, { poll: { question: { text: 'which' }, answers: [{ poll_media: { text: 'a' } }, { poll_media: { text: 'b' } }], duration: 24 } })).id
  id = await t.hub.guests.make('sam', 'Sam')
  await t.hub.store.setProfile(id, { tailscaleLogin: 'sam@example.org' })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' })
  await sam.pair(await t.hub.store.createPairing('sam', { userId: id }))
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: null, files: true }])
  gateway = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  gateway.on('message', (raw) => {
    const p = JSON.parse(String(raw))
    if (p.op === 10) gateway.send(JSON.stringify({ op: 2, d: { token, intents: 0xffffff, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (p.op === 0) told.push(p)
  })
  await waitFor(() => told.some((p) => p.t === 'GUILD_CREATE'))
}, 60_000)

afterAll(async () => {
  gateway?.terminate()
  await t?.cleanup()
})

// Something of the owner's comes after it: what was sent before that has arrived.
async function heard(act: () => Promise<unknown>) {
  told.length = 0
  await act()
  const last = await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'afterwards' } })
  await waitFor(() => told.some((p) => p.t === 'MESSAGE_CREATE' && p.d.id === last.id))
  return told.filter((p) => p.d.id !== last.id && p.d.message_id !== last.id && !(p.t === 'THREAD_UPDATE' && p.d.last_message_id === last.id)).map((p) => p.t)
}
const doors = (): Array<[string, string, unknown]> => [
  ['POST', `/client/channels/${thread}/messages`, { content: 'do this' }],
  ['POST', `/client/channels/${thread}/messages`, { content: 'and this', reply_to: buttons }],
  ['PATCH', `/client/channels/${thread}/messages/${mine}`, { content: 'do that' }],
  ['DELETE', `/client/channels/${thread}/messages/${mine}`, undefined],
  ['PUT', `/client/channels/${thread}/messages/${buttons}/reactions/${encodeURIComponent('✅')}`, undefined],
  ['PUT', `/client/channels/${thread}/messages/${buttons}/pin`, undefined],
  ['PUT', `/client/channels/${thread}/pins/${buttons}`, undefined],
  ['PUT', `/client/channels/${thread}/messages/${poll}/poll`, { answers: [1] }],
  ['POST', `/client/channels/${thread}/typing`, {}],
  ['POST', `/client/channels/${thread}/messages/${mine}/threads`, { name: 'more' }],
  ['PATCH', `/client/channels/${thread}`, { name: 'other', archived: true }],
  ['PUT', `/client/threads/${thread}/member`, undefined],
  ['POST', '/client/interactions', { type: 'button', channelId: thread, channel_id: thread, messageId: buttons, customId: 'yes' }],
  ['POST', '/client/interactions', { type: 'select', channelId: thread, channel_id: thread, messageId: buttons, customId: 'pick', values: ['a'] }],
  ['POST', '/client/interactions', { type: 'command', channelId: thread, channel_id: thread, name: 'abort', options: [] }],
  ['POST', '/client/interactions', { type: 'modal', channelId: thread, channel_id: thread, customId: 'form', components: [] }],
  ['POST', '/client/autocomplete', { channelId: thread, channel_id: thread, name: 'model', options: [], focused: 'x' }],
  ['POST', `/client/threads/${thread}/abort`, {}],
  ['POST', `/client/sessions/${thread}/stop`, {}],
  // What goes on beside the agent (thread-background.ts): neither what it prints nor its Stop.
  ['GET', `/client/threads/${thread}/background?open=sh_1`, undefined],
  ['POST', `/client/threads/${thread}/background/sh_1/stop`, {}],
]

test('by his own device: each is not found, and no bot hears of it', async () => {
  expect(await heard(async () => {
    for (const [method, path, json] of doors()) expect([method, path, (await sam.fetch(path, { method, ...(json !== undefined && { json }) })).status]).toEqual([method, path, 404])
  })).toEqual([])
})

test('with the door gone, his right alone: what asks more than to look is refused, and no bot hears of the rest', async () => {
  const is = t.hub.guests.is.bind(t.hub.guests)
  const door = vi.spyOn(t.hub.guests, 'is').mockImplementation((who) => (/ClientApi\.handle \(/.test(new Error().stack!.split('\n').slice(0, 5).join('\n')) ? false : is(who)))
  const statuses: number[] = []
  const got = await heard(async () => {
    for (const [method, path, json] of doors()) statuses.push((await sam.fetch(path, { method, ...(json !== undefined && { json }) })).status)
  })
  // The door was really gone: the same addresses are refused for other reasons now.
  expect((await sam.fetch(`/client/channels/${thread}/pins`)).status).not.toBe(404)
  door.mockRestore()
  expect(got).toEqual([])
  expect(statuses.filter((s) => s === 403).length).toBeGreaterThan(5)
  expect(statuses[0]).toBe(403)
})

test('with the right gone as well, whatever is done in his name: the gateway tells no bot', async () => {
  const { twin } = t.hub
  const base = { channelId: thread, userId: id }
  const acts: Record<string, () => Promise<unknown>> = {
    word: () => twin.simulateUserMessage({ ...base, content: `<@${t.config.botUserId}> do this` }),
    edit: async () => { const m = await twin.simulateUserMessage({ ...base, content: 'x' }); return twin.simulateUserMessageEdit({ ...base, messageId: m.id, content: 'do this' }) },
    reaction: () => twin.simulateUserReaction({ ...base, messageId: buttons, emoji: '✅' }),
    'reaction taken back': () => twin.simulateUserReaction({ ...base, messageId: buttons, emoji: '✅', remove: true }),
    button: () => twin.simulateButtonClick({ ...base, messageId: buttons, customId: 'yes' }),
    choice: () => twin.simulateSelectMenu({ ...base, messageId: buttons, customId: 'pick', values: ['a'] }),
    form: () => twin.simulateModalSubmit({ ...base, customId: 'form', components: [] }),
    command: () => twin.simulateSlashCommand({ ...base, name: 'abort', options: [] }),
    'half a command': () => twin.simulateAutocomplete({ ...base, name: 'model', options: [], focused: 'x', timeout: 200 }).catch(() => {}),
  }
  for (const [what, act] of Object.entries(acts)) expect([what, (await heard(act)).filter((e) => e !== 'THREAD_UPDATE')]).toEqual([what, []])
  // One for somebody else gets through, so this test hears what there is.
  expect(await heard(() => twin.simulateButtonClick({ ...base, userId: t.config.ownerUserId, messageId: buttons, customId: 'yes' }))).toContain('INTERACTION_CREATE')
})

test('should he ever stand in a server as its Administrator, his state is still a guest\'s, to the letter', async () => {
  const guildId = t.config.guildId
  const plain = ({ history: _h, read: _r, ...state }: any) => state
  const before = plain(await sam.json('/client/state'))
  expect(before).toMatchObject({ guest: true, features: ['guests-v1'], channels: [], threads: [{ id: thread }] })
  const role = await t.hub.twin.createRole({ guildId, name: 'Kimaki', permissions: '8' })
  await t.hub.twin.addGuildMember({ guildId, userId: id })
  await t.hub.twin.prisma.guildMember.update({ where: { guildId_userId: { guildId, userId: id } }, data: { roles: JSON.stringify([role.id]) } })
  t.hub.access.invalidate()
  expect(plain(await sam.json('/client/state'))).toEqual(before)
  for (const [method, path, json] of doors()) expect([path, (await sam.fetch(path, { method, ...(json !== undefined && { json }) })).status]).toEqual([path, 404])
})
