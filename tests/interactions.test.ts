// A bot's answers to an interaction say who triggered it, like Discord's
// "Owner used /model" line: interaction_metadata (and the older interaction
// field) on the reply, the deferred reply and follow-ups.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Client, GatewayIntentBits, MessageFlags, type ChatInputCommandInteraction, type Interaction, type TextChannel } from 'discord.js'
import { P } from '../src/access.ts'
import { loadConfig } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { PrivateReplies } from '../vendor/discord-digital-twin/src/private-replies.ts'
import { pairedDevice, startTestHub, waitFor, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel
let counting: ChatInputCommandInteraction | undefined
const checkLogin = [{ type: 1, components: [{ type: 2, style: 3, label: 'Check login', custom_id: 'check-login' }] }] as const
const signIn = { type: 2, style: 3, label: 'Sign in', custom_id: 'login_start:anthropic' } as const

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
  await bot.application!.commands.create({ name: 'model', description: 'pick a model' }, t.config.guildId)
  await bot.application!.commands.create({ name: 'slow', description: 'deferred' }, t.config.guildId)
  await bot.application!.commands.create({ name: 'receipt', description: 'private result' }, t.config.guildId)
  await bot.application!.commands.create({ name: 'count', description: 'a private result that takes long' }, t.config.guildId)
  await bot.application!.commands.create({ name: 'login', description: 'a link that lets in' }, t.config.guildId)
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isButton() && interaction.customId === 'confirm-receipt') return void (await interaction.update({ content: 'Selection saved', components: [] }))
    if (interaction.isButton() && interaction.customId === 'login_start:anthropic') { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); return void (await interaction.editReply({ content: 'https://example.com/device\nCode: WXYZ-9876', components: checkLogin })) }
    if (interaction.isButton() && interaction.customId === 'check-login') return void (await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'Not yet. Type ABCD-1234 there.', components: checkLogin }))
    if (interaction.isUserSelectMenu()) return void (await interaction.reply(`picked user ${interaction.users.first()?.username}`))
    if (interaction.isChannelSelectMenu()) return void (await interaction.reply(`picked channel ${interaction.channels.first()?.id}`))
    if (!interaction.isChatInputCommand()) return
    if (interaction.commandName === 'receipt') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      await interaction.editReply({ content: 'Account summary', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Confirm', custom_id: 'confirm-receipt' }, signIn] }] })
      await interaction.followUp({ flags: MessageFlags.Ephemeral, content: 'Receipt details' })
    } else if (interaction.commandName === 'count') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      counting = interaction
    } else if (interaction.commandName === 'login') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      await interaction.editReply({ content: 'https://example.com/device\nCode: ABCD-1234', components: checkLogin })
    } else if (interaction.commandName === 'model') await interaction.reply('Current model: opus')
    else {
      await interaction.deferReply()
      await interaction.editReply('done after a while')
      await interaction.followUp('and one more thing')
    }
  })
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

test('a command reply says who used which command', async () => {
  await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'model' } })
  const reply = await waitFor(async () => (await phone.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === 'Current model: opus'))
  expect(reply.interaction_metadata).toMatchObject({ type: 2, name: 'model', user: { id: t.config.ownerUserId } })
  expect(reply.interaction).toMatchObject({ name: 'model', user: { id: t.config.ownerUserId } })
  // Bots see it too.
  const fetched = await general.messages.fetch(reply.id)
  expect(fetched.interactionMetadata?.user.id).toBe(t.config.ownerUserId)
})

test('deferred replies and follow-ups carry it as well', async () => {
  await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'slow' } })
  const messages = await waitFor(async () => {
    const list = (await phone.json(`/client/channels/${general.id}/messages`)).messages
    return list.some((m: { content: string }) => m.content === 'and one more thing') ? list : null
  })
  for (const content of ['done after a while', 'and one more thing']) {
    expect(messages.find((m: { content: string }) => m.content === content).interaction_metadata).toMatchObject({ name: 'slow', user: { id: t.config.ownerUserId } })
  }
})

test('user and channel menus reach the bot as their own types, with resolved objects', async () => {
  const sent = await general.send({
    content: 'who and where?',
    components: [
      { type: 1, components: [{ type: 5, custom_id: 'who' }] },
      { type: 1, components: [{ type: 8, custom_id: 'where' }] },
    ],
  })
  await phone.json('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general.id, messageId: sent.id, customId: 'who', values: [t.config.ownerUserId] } })
  const owner = (await phone.json('/client/state')).users.find((u: { id: string }) => u.id === t.config.ownerUserId)
  await waitFor(async () => (await phone.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === `picked user ${owner.username}`))
  await phone.json('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general.id, messageId: sent.id, customId: 'where', values: [general.id, '999999999999999999'] } })
  await waitFor(async () => (await phone.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === `picked channel ${general.id}`))
})

test('private command replies, deferred edits and follow-ups belong only to the caller', async () => {
  const { hub, config } = t
  const id = await hub.twin.createUser({ username: 'reader' })
  await hub.twin.addGuildMember({ userId: id, guildId: config.guildId })
  await hub.store.setProfile(id, { tailscaleLogin: 'reader@example.org' })
  await hub.refreshLogins()
  const reader = new TestDevice(hub, { 'tailscale-user-login': 'reader@example.org' })
  await reader.pair(await hub.store.createPairing('reader', { userId: id }))
  const history = `/client/channels/${general.id}/messages`
  const last = () => hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: general.id }, select: { lastMessageId: true, messageCount: true } })
  const before = await last()
  await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'receipt' } })
  const mine = await waitFor(async () => {
    const { privateReplies } = await phone.json<{ privateReplies: Array<{ id: string; flags: number; content: string }> }>(history)
    return privateReplies.length === 2 ? privateReplies : null
  })
  const original = mine.find((m) => m.content === 'Account summary')!
  expect(original).toMatchObject({ flags: 64, interaction_metadata: { name: 'receipt', user: { id: config.ownerUserId } } })
  expect((await reader.json(history)).privateReplies).toEqual([])
  const shared = await general.messages.fetch({ limit: 20 })
  for (const m of mine) expect(shared.has(m.id)).toBe(false)
  await phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general.id, messageId: original.id, customId: 'confirm-receipt' } })
  const updated = await phone.json(history)
  expect(updated.privateReplies.find((m: { id: string }) => m.id === original.id)).toMatchObject({ content: 'Selection saved', flags: 64 })
  expect(await last()).toEqual(before)
  await phone.json(`/client/channels/${general.id}/private-replies/${original.id}`, { method: 'DELETE' })
  expect((await phone.json(history)).privateReplies).toHaveLength(1)
})

test('role and mentionable options carry ids, with the role and the user in resolved; a file from elsewhere is refused', async () => {
  await bot.application!.commands.create({ name: 'grant', description: 'grant a role', options: [{ type: 8, name: 'role', description: 'role' }, { type: 9, name: 'to', description: 'who' }, { type: 11, name: 'file', description: 'file' }] }, t.config.guildId)
  const seen = new Promise<{ options: unknown[]; resolved: Record<string, Record<string, unknown>> }>((resolve) => {
    const listen = (packet: { t: string; d: { data?: { name?: string; options: unknown[]; resolved: Record<string, Record<string, unknown>> } } }) => {
      if (packet.t === 'INTERACTION_CREATE' && packet.d.data?.name === 'grant') { bot.off('raw', listen); resolve(packet.d.data) }
    }
    bot.on('raw', listen)
  })
  const options = [{ name: 'role', type: 8, value: t.config.guildId }, { name: 'to', type: 9, value: t.config.ownerUserId }]
  await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'grant', options } })
  const data = await seen
  expect(data.options).toEqual(options)
  expect(Object.keys(data.resolved['roles']!)).toEqual([t.config.guildId])
  expect(Object.keys(data.resolved['users']!)).toEqual([t.config.ownerUserId])
  expect(Object.keys(data.resolved['members']!)).toEqual([t.config.ownerUserId])
  const refused = await phone.fetch('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'grant', options: [{ name: 'file', type: 11, value: '123456789012345678' }] } })
  expect(refused.status).toBe(400)
})

test('a channel option names only channels the caller can see, in commands and autocomplete', async () => {
  const secret = (await phone.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'owners-only', permission_overwrites: [{ id: t.config.guildId, type: 0, allow: '0', deny: String(1n << 10n) }] } })).id
  const invite = await phone.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'robin@example.test' })
  await t.hub.reload()
  const member = new TestDevice(t.hub, { 'tailscale-user-login': 'robin@example.test' })
  await member.pair(invite.code)
  await bot.application!.commands.create({ name: 'goto', description: 'go to a channel', options: [{ type: 7, name: 'where', description: 'where' }, { type: 3, name: 'note', description: 'note', autocomplete: true }] }, t.config.guildId)
  const packets: Array<{ type: number; data: { name?: string; options?: unknown[]; resolved?: Record<string, Record<string, unknown>> } }> = []
  const listen = (packet: { t: string; d: (typeof packets)[number] }) => {
    if (packet.t === 'INTERACTION_CREATE' && packet.d.data?.name === 'goto') packets.push(packet.d)
  }
  bot.on('raw', listen)
  // The command itself is answered by the file's handler; autocomplete here.
  const answer = async (i: unknown) => {
    const command = i as { isAutocomplete(): boolean; commandName: string; respond(c: unknown[]): Promise<void> }
    if (command.isAutocomplete() && command.commandName === 'goto') await command.respond([{ name: 'ok', value: 'ok' }])
  }
  bot.on('interactionCreate', answer)
  try {
    const options = (where: string) => [{ name: 'where', type: 7, value: where }, { name: 'note', type: 3, value: 'hi' }]
    await member.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'goto', options: options(secret) } })
    await member.json('/client/autocomplete', { method: 'POST', json: { channelId: general.id, name: 'goto', focused: 'note', options: options(secret) } })
    await member.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'goto', options: options(general.id) } })
    await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'goto', options: options(secret) } })
    await waitFor(() => packets.length === 4)
    const [hidden, auto, shown, owner] = packets
    expect(hidden!.data.options).toEqual([{ name: 'note', type: 3, value: 'hi' }])
    expect(hidden!.data.resolved?.['channels']).toBeUndefined()
    expect(auto!.type).toBe(4)
    expect((auto!.data.options as Array<{ name: string }>).map((o) => o.name)).toEqual(['note'])
    expect(shown!.data.options).toEqual(options(general.id))
    expect(Object.keys(shown!.data.resolved!['channels']!)).toEqual([general.id])
    expect(owner!.data.options).toEqual(options(secret))
  } finally {
    bot.off('raw', listen)
    bot.off('interactionCreate', answer)
  }
})

test('delayed autocomplete withholds suggestions when the reader loses permission', async () => {
  const guild = `/client/guilds/${t.config.guildId}`
  const channel = await phone.json(`${guild}/channels`, { method: 'POST', json: { name: 'suggestions' } })
  const invite = await phone.json(`${guild}/invites`, { method: 'POST', json: { username: 'suggestions_reader' } })
  const login = 'suggestions_reader@example.test'
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
  await bot.application!.commands.create({ name: 'suggest', description: 'choose', options: [{ type: 3, name: 'word', description: 'word', autocomplete: true }] }, t.config.guildId)
  const request = (value: string) => member.fetch('/client/autocomplete', { method: 'POST', json: {
    channelId: channel.id, name: 'suggest', focused: 'word', options: [{ name: 'word', type: 3, value }],
  } })
  const deny = (bit: bigint) => phone.json(`/client/channels/${channel.id}/permissions/${invite.user.id}`, {
    method: 'PUT', json: { type: 1, allow: '0', deny: String(bit) },
  })
  const choice = { name: 'Orchard', value: 'orchard' }
  const release = Promise.withResolvers<void>()
  const seen: string[] = []
  const answer = async (i: Interaction) => {
    if (!i.isAutocomplete() || i.commandName !== 'suggest') return
    const query = i.options.getFocused()
    seen.push(query)
    if (query === 'held') await release.promise
    await i.respond(query === 'empty' ? [] : [choice])
  }
  bot.on('interactionCreate', answer)
  try {
    expect(await (await request('empty')).json()).toEqual({ choices: [] })
    expect(await (await request('allowed')).json()).toEqual({ choices: [choice] })
    const pending = request('held')
    await waitFor(() => seen.includes('held'))
    await deny(P.USE_APPLICATION_COMMANDS)
    release.resolve()
    const response = await pending
    expect.soft(response.status).toBe(403)
    expect.soft(await response.text()).not.toContain(choice.value)
    expect((await request('blocked')).status).toBe(403)
    await deny(0n)
    expect(await (await request('restored')).json()).toEqual({ choices: [choice] })
    expect(seen).toEqual(['empty', 'allowed', 'held', 'restored'])
  } finally { release.resolve(); bot.off('interactionCreate', answer) }
})

test('command options keep Discord\'s limits, and a user or role option names a member or role of this server', async () => {
  const send = (options: unknown) => phone.fetch('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'grant', options } })
  const nested = (levels: number): unknown[] => [levels > 1 ? { name: 'level', type: levels > 2 ? 2 : 1, options: nested(levels - 1) } : { name: 'leaf', type: 3, value: 'x' }]
  expect((await send(Array.from({ length: 26 }, (_, i) => ({ name: `o${i}`, type: 3, value: 'x' })))).status).toBe(400)
  expect((await send(nested(4))).status).toBe(400)
  expect((await send(nested(3))).status).toBe(200)

  const elsewhere = (await t.hub.store.addGuild('Elsewhere')).id
  await t.hub.reload()
  const stranger = await t.hub.twin.createUser({ username: 'stranger' })
  await t.hub.twin.addGuildMember({ userId: stranger, guildId: elsewhere })
  for (const option of [{ name: 'to', type: 6, value: stranger }, { name: 'to', type: 9, value: stranger }, { name: 'role', type: 8, value: elsewhere }, { name: 'to', type: 9, value: elsewhere }]) {
    expect((await send([option])).status).toBe(400)
  }
  expect((await phone.fetch('/client/autocomplete', { method: 'POST', json: { channelId: general.id, name: 'grant', focused: 'to', options: [{ name: 'to', type: 6, value: stranger }] } })).status).toBe(400)
  // A user menu resolves members of this server only.
  const sent = await general.send({ content: 'who?', components: [{ type: 1, components: [{ type: 5, custom_id: 'who' }] }] })
  await phone.json('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general.id, messageId: sent.id, customId: 'who', values: [stranger] } })
  await waitFor(async () => (await phone.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === 'picked user undefined'))
})

test('a reply only the caller sees is there for a quarter of an hour, whichever hub has it by then', () => {
  vi.useFakeTimers()
  try {
    const gone: string[] = [], replies = () => new PrivateReplies((_, m, removed) => void (removed && gone.push(m.id)))
    const user = { id: '7', username: 'reader' } as never, first = replies(), next = replies()
    const said = first.create({ id: '5', type: 2, name: 'receipt', user }, user, '9', '3', { content: 'Account summary' })
    vi.advanceTimersByTime(10 * 60_000)
    next.hold(JSON.parse(JSON.stringify(first.leave())) as ReturnType<PrivateReplies['leave']>)
    first.clear()
    vi.advanceTimersByTime(4 * 60_000)
    expect(next.list('7', '9')).toEqual([said])
    expect(next.list('8', '9'), 'for nobody else').toEqual([])
    const rows = next.leave()
    vi.advanceTimersByTime(61_000)
    expect(next.list('7', '9')).toEqual([])
    expect(gone).toEqual([said.id])
    const late = replies()
    late.hold(rows)
    expect(late.list('7', '9'), 'older than that when it is taken').toEqual([])
  } finally { vi.useRealTimers() }
})

// Every update restarts the hub, with the bot running on.
test('replies only the caller sees outlast a restart of the hub: the bot answers one after it, he dismisses another; a login goes', async () => {
  const mine = async () => (await phone.json<{ privateReplies: Array<{ id: string; flags: number; content: string }> }>(`/client/channels/${general.id}/messages`)).privateReplies
  const run = (name: string) => phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name } })
  const had = (await mine()).length
  await run('receipt')
  await waitFor(async () => (await mine()).length === had + 2)
  await run('login')
  await waitFor(async () => (await mine()).some((m) => m.content.includes('ABCD-1234')))
  // "Sign in" under a message for everybody, and in what another command brought.
  const notice = await general.send({ content: 'A sign-in ends', components: [{ type: 1, components: [signIn] }] })
  for (const [n, messageId] of [notice.id, (await mine()).findLast((m) => m.content === 'Account summary')!.id].entries()) {
    await phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general.id, messageId, customId: signIn.custom_id } })
    await waitFor(async () => (await mine()).filter((m) => m.content.includes('WXYZ-9876')).length === n + 1)
  }
  // A press in it, and one in what that brought.
  for (const presses of [1, 2]) {
    await phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general.id, messageId: (await mine()).findLast((m) => m.content.includes('ABCD-1234'))!.id, customId: 'check-login' } })
    await waitFor(async () => (await mine()).filter((m) => m.content.startsWith('Not yet')).length === presses)
  }
  const counts = async () => { counting = undefined; await run('count'); await waitFor(() => counting); return (await mine()).at(-1)! }
  const last = await counts(), waits = await counts()
  expect(last.flags & waits.flags & MessageFlags.Loading).not.toBe(0)

  // The bot's answer to one is among the last requests, which are answered as the doors close.
  const { port, options: { webDir }, twin } = t.hub, { cookie } = phone, close = twin.closeDoors.bind(twin), replies = twin.privateReplies!
  twin.closeDoors = async (how) => {
    if (how?.drainMs) replies.edit(replies.forUser(t.config.ownerUserId, general.id, last.id)!, { content: 'Forty' })
    await close(how)
  }
  const before = (await mine()).filter((m) => !/ABCD-1234|WXYZ-9876/.test(m.content)), summary = before.findLast((m) => m.content === 'Account summary')!
  expect(before).toHaveLength(had + 4)
  await t.hub.stop()
  const left = fs.readFileSync(path.join(t.paths.root, 'carried.json'), 'utf8')
  expect(left).toContain('Account summary')
  expect(left, 'a login on the disk').not.toContain('ABCD-1234')
  expect(left, 'a sign-in from its button on the disk').not.toContain('WXYZ-9876')
  t.hub = new Hub({ paths: t.paths, config: loadConfig(t.paths)!, port, webDir })
  await t.hub.start()
  phone = new TestDevice(t.hub)
  phone.cookie = cookie
  expect(await mine()).toEqual(before.map((m) => (m.id === last.id ? { ...m, content: 'Forty', flags: MessageFlags.Ephemeral, edited_timestamp: null } : m)))

  await counting!.editReply('Forty-one')
  expect((await mine()).find((m) => m.id === waits.id)).toMatchObject({ content: 'Forty-one', flags: MessageFlags.Ephemeral })
  expect((await phone.fetch(`/client/channels/${general.id}/private-replies/${summary.id}`, { method: 'DELETE' })).ok).toBe(true)
  expect((await mine()).map((m) => m.id)).toEqual(before.map((m) => m.id).filter((id) => id !== summary.id))
}, 30_000)
