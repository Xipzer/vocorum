// A bot's answers to an interaction say who triggered it, like Discord's
// "Owner used /model" line: interaction_metadata (and the older interaction
// field) on the reply, the deferred reply and follow-ups.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits, MessageFlags, type Interaction, type TextChannel } from 'discord.js'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, waitFor, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel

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
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isButton() && interaction.customId === 'confirm-receipt') return void (await interaction.update({ content: 'Selection saved', components: [] }))
    if (interaction.isUserSelectMenu()) return void (await interaction.reply(`picked user ${interaction.users.first()?.username}`))
    if (interaction.isChannelSelectMenu()) return void (await interaction.reply(`picked channel ${interaction.channels.first()?.id}`))
    if (!interaction.isChatInputCommand()) return
    if (interaction.commandName === 'receipt') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      await interaction.editReply({ content: 'Account summary', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Confirm', custom_id: 'confirm-receipt' }] }] })
      await interaction.followUp({ flags: MessageFlags.Ephemeral, content: 'Receipt details' })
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
