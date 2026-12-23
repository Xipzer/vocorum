// What a bot is handed with an interaction stays within the server it happened in: an option
// or a menu naming a person, role or channel of another server resolves to nothing, and a
// form reaches the bot only if the bot opened it for that person.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { MODAL_OPEN_MS } from '../src/store.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Packet = { t?: string; d?: Record<string, any> }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice
let samId = '', patId = '', general = '', hidden = '', elsewhere = '', otherGuild = '', otherRole = '', token = ''
const samLogin = 'sam@example.test'
const sockets: WebSocket[] = []
const botEvents: Packet[] = []
const api = (path: string, body: unknown) => fetch(`${t.hub.localUrl}/api/v10${path}`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  samId = invite.user.id
  await t.hub.store.setProfile(samId, { tailscaleLogin: samLogin })
  // Another server: the owner and Pat. Sam is not in it, and neither is the bot.
  otherGuild = (await t.hub.store.addGuild('Elsewhere')).id
  await t.hub.reload()
  patId = (await owner.json(`/client/guilds/${otherGuild}/invites`, { method: 'POST', json: { username: 'pat_elsewhere', global_name: 'Pat Elsewhere' } })).user.id
  elsewhere = (await owner.json(`/client/guilds/${otherGuild}/channels`, { method: 'POST', json: { name: 'elsewhere-plans' } })).id
  otherRole = (await owner.json(`/client/guilds/${otherGuild}/roles`, { method: 'POST', json: { name: 'elsewhere-role' } })).id
  const localBot = await t.hub.store.addBot('test-worker')
  token = `${localBot.clientId}:${localBot.secret}`
  await t.hub.reload()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': samLogin })
  await sam.pair(invite.code)
  general = (await owner.json('/client/state')).channels.find((c: { name: string; guild_id: string }) => c.name === 'general' && c.guild_id === t.config.guildId).id
  hidden = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'hidden-here' } })).id
  await owner.json(`/client/channels/${hidden}/permissions/${samId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(1n << 10n) } })
  const gateway = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  sockets.push(gateway)
  gateway.on('message', (raw) => {
    const p = JSON.parse(raw.toString())
    if (p.op === 10) gateway.send(JSON.stringify({ op: 2, d: { token, intents: 513 | 32768, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (p.op !== 0) return
    botEvents.push(p)
    if (p.t !== 'INTERACTION_CREATE') return
    // The bot answers a click on an "open-…" button with that form, and everything else with a line.
    const button = p.d.type === 3 && String(p.d.data?.custom_id).startsWith('open-') ? String(p.d.data.custom_id).slice(5) : null
    const form = { type: 9, data: { custom_id: button, title: 'Order', components: [{ type: 1, components: [{ type: 4, custom_id: 'note', label: 'Note', style: 1 }] }] } }
    void api(`/interactions/${p.d.id}/${p.d.token}/callback`, button ? form : { type: 4, data: { content: 'received' } })
  })
  await waitFor(() => botEvents.find((p) => p.t === 'GUILD_CREATE'))
})

afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await t?.cleanup()
})

// What the bot received for one request.
async function received(by: TestDevice, path: string, body: Record<string, unknown>) {
  const at = botEvents.length
  const response = await by.fetch(path, { method: 'POST', json: { channelId: general, ...body } })
  expect(response.status).toBe(200)
  return (await waitFor(() => botEvents.slice(at).find((p) => p.t === 'INTERACTION_CREATE'))).d!['data'] as Record<string, any>
}

test('the bot is in the first server only, and the two people share no server', async () => {
  expect(botEvents.filter((p) => p.t === 'GUILD_CREATE').map((p) => p.d!['id'])).toEqual([t.config.guildId])
  expect((await sam.json('/client/state')).users.some((u: { id: string }) => u.id === patId)).toBe(false)
})

test('command options name people, roles and channels of this server that the caller may see, and nothing else', async () => {
  const options = (who: string, where: string, role: string, any: string) => [{ name: 'who', type: 6, value: who }, { name: 'where', type: 7, value: where }, { name: 'role', type: 8, value: role }, { name: 'any', type: 9, value: any }, { name: 'note', type: 3, value: patId }]
  // Everything from here: all of it reaches the bot.
  const here = await received(sam, '/client/commands', { name: 'show', options: options(t.config.ownerUserId, general, t.config.guildId, samId) })
  expect(here['options'].map((o: { name: string }) => o.name)).toEqual(['who', 'where', 'role', 'any', 'note'])
  expect(Object.keys(here['resolved'].users)).toEqual(expect.arrayContaining([t.config.ownerUserId, samId]))
  expect(here['resolved'].channels[general]).toMatchObject({ id: general, name: 'general' })
  expect(here['resolved'].roles[t.config.guildId]).toMatchObject({ id: t.config.guildId })

  // A channel of the other server, or one here the caller cannot see: left out, with nothing
  // about it in resolved. Text is text.
  for (const [by, where] of [[sam, elsewhere], [sam, hidden], [owner, elsewhere]] as const) {
    const data = await received(by, '/client/commands', { name: 'show', options: options(samId, where, t.config.guildId, samId) })
    expect(data['options'].map((o: { name: string }) => o.name)).toEqual(['who', 'role', 'any', 'note'])
    expect(JSON.stringify(data)).not.toMatch(/elsewhere-plans|hidden-here/)
    expect(data['resolved'].channels).toBeUndefined()
  }
  // A person or a role of the other server: the command is refused and the bot hears nothing.
  const at = botEvents.length
  for (const [who, role, any] of [[patId, t.config.guildId, samId], [samId, otherRole, samId], [samId, t.config.guildId, patId], [samId, t.config.guildId, otherRole]]) {
    for (const by of [sam, owner]) expect((await by.fetch('/client/commands', { method: 'POST', json: { channelId: general, name: 'show', options: options(who!, general, role!, any!) } })).status).toBe(400)
  }
  expect((await owner.fetch('/client/commands', { method: 'POST', json: { channelId: general, name: 'show', options: [{ name: 'group', type: 2, options: [{ name: 'sub', type: 1, options: [{ name: 'any', type: 9, value: otherRole }] }] }] } })).status).toBe(400)
  expect(botEvents.slice(at).filter((p) => p.t === 'INTERACTION_CREATE')).toEqual([])
})

test('menus on a message and in a form pick only from this server', async () => {
  const menus = [5, 6, 7, 8].map((type) => ({ type: 1, components: [{ type, custom_id: `menu-${type}`, max_values: 10 }] }))
  const message: any = await (await api(`/channels/${general}/messages`, { content: 'pick', components: [...menus, { type: 1, components: [{ type: 2, style: 1, label: 'Open', custom_id: 'open-picks' }] }] })).json()
  const picks: Record<number, [string[], string[]]> = {
    5: [[patId, samId], [samId]],
    6: [[otherRole, t.config.guildId], [t.config.guildId]],
    7: [[patId, otherRole, samId, t.config.guildId], [samId, t.config.guildId]],
    8: [[elsewhere, hidden, general], [general]],
  }
  for (const [type, [sent, kept]] of Object.entries(picks)) {
    const data = await received(sam, '/client/interactions', { type: 'select', messageId: message.id, customId: `menu-${type}`, values: sent })
    expect(data['values']).toEqual(kept)
    expect(JSON.stringify(data)).not.toMatch(/pat_elsewhere|Pat Elsewhere|elsewhere-plans|elsewhere-role|hidden-here/)
  }
  // The same in a form the bot opened.
  await received(sam, '/client/interactions', { type: 'button', messageId: message.id, customId: 'open-picks' })
  const form = await received(sam, '/client/interactions', { type: 'modal', messageId: message.id, customId: 'picks', components: Object.entries(picks).map(([type, [sent]]) => ({ type: Number(type), customId: `pick-${type}`, values: sent })) })
  expect(form['components'].map((c: any) => c.component.values)).toEqual(Object.values(picks).map(([, kept]) => kept))
  expect(JSON.stringify(form)).not.toMatch(/pat_elsewhere|Pat Elsewhere|elsewhere-plans|elsewhere-role|hidden-here/)
  expect(Object.keys(form['resolved'].users)).toEqual([samId])
  expect(Object.keys(form['resolved'].channels)).toEqual([general])
})

test('a form reaches the bot only if the bot opened it for that person, in that channel, within a day', async () => {
  const message: any = await (await api(`/channels/${general}/messages`, { content: 'order here', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Open', custom_id: 'open-order' }] }] })).json()
  const submit = (by: TestDevice, customId: string, channelId = general) => by.fetch('/client/interactions', { method: 'POST', json: { type: 'modal', channelId, ...(channelId === general && { messageId: message.id }), customId, components: [{ type: 4, customId: 'note', value: 'two, please' }] } })
  const forms = () => botEvents.filter((p) => p.t === 'INTERACTION_CREATE' && p.d!['type'] === 5).length
  const before = forms()
  // Never shown to anyone, or shown to someone else.
  expect((await submit(sam, 'never-shown')).status).toBe(400)
  const opened = await owner.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId: message.id, customId: 'open-order' } })
  expect({ type: opened.type, form: opened.data.custom_id }).toEqual({ type: 9, form: 'order' })
  expect((await submit(sam, 'order')).status).toBe(400)
  expect((await submit(owner, 'other')).status).toBe(400)
  expect((await submit(owner, 'order', hidden)).status).toBe(400)
  expect(forms()).toBe(before)
  // The person it was opened for: delivered, and again if they send it again.
  for (let i = 1; i <= 2; i++) {
    const sent = await submit(owner, 'order')
    expect(sent.status).toBe(200)
    expect(((await sent.json()) as { data: { content: string } }).data.content).toBe('received')
    expect(forms()).toBe(before + i)
  }
  // Kept across a restart of the hub (it is stored), and for a day.
  expect(await t.hub.store.modalIsOpen(t.config.ownerUserId, general, 'order')).toBe(true)
  expect(await t.hub.store.modalIsOpen(t.config.ownerUserId, general, 'order', Date.now() + MODAL_OPEN_MS + 1000)).toBe(false)
})

test('a press keeps the colour of its button on the message, and reaches the bot also where that cannot be written', async () => {
  const send = async () => await (await api(`/channels/${general}/messages`, { content: 'Go on?', components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Stop', custom_id: 'stop' }] }] })).json() as { id: string }
  const extra = async (id: string) => JSON.parse((await t.hub.twin.prisma.message.findUnique({ where: { id }, select: { extra: true } }))!.extra ?? '{}')
  const first = await send(), second = await send()
  await received(sam, '/client/interactions', { type: 'button', messageId: first.id, customId: 'stop' })
  expect(await extra(first.id)).toEqual({ clicked_style: 4 })
  await t.hub.twin.prisma.$executeRawUnsafe(`CREATE TRIGGER no_extra BEFORE UPDATE OF "extra" ON "Message" BEGIN SELECT RAISE(ABORT, 'full'); END`)
  try {
    expect(await received(sam, '/client/interactions', { type: 'button', messageId: second.id, customId: 'stop' })).toMatchObject({ custom_id: 'stop' })
    expect(await extra(second.id)).toEqual({})
  } finally { await t.hub.twin.prisma.$executeRawUnsafe('DROP TRIGGER no_extra') }
})

test('a form sends on at most forty answers, and the format the app does not send is not read', async () => {
  const message: any = await (await api(`/channels/${general}/messages`, { content: 'bounds', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Open', custom_id: 'open-bounds' }] }] })).json()
  await received(owner, '/client/interactions', { type: 'button', messageId: message.id, customId: 'open-bounds' })
  const answers = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 4, customId: `a${i}`, value: 'x'.repeat(5000) }))
  const form = await received(owner, '/client/interactions', { type: 'modal', messageId: message.id, customId: 'bounds', fields: Array.from({ length: 5000 }, (_, i) => ({ customId: `f${i}`, value: 'x' })), files: Array.from({ length: 500 }, (_, i) => ({ customId: `u${i}`, attachmentIds: ['1'] })), components: answers(100) })
  expect(form['components']).toHaveLength(40)
  expect(form['components'][0].component).toEqual({ type: 4, custom_id: 'a0', value: 'x'.repeat(5000) })
})
