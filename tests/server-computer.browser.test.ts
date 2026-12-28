// The one computer of a server is whose agent it is in all its channels, also in #general outside the computer's own category:
// the slash commands there, the one that is picked and its answer have its name and picture, not the shared bot's.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits, MessageFlags } from 'discord.js'
import { agentIn, authorName, machineOf, store, writerMachine } from '../web/src/store.ts'
import type { Hub } from '../src/hub.ts'
import { behaviour, startEmptyFold, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice, type TestDevice } from './helpers.ts'

let f: Pick<Fold, 'hub' | 'page' | 'go' | 'stop'>, hub: Hub, owner: TestDevice, bot: Client
let room = '', general = '', garden = ''

const make = async (name: string, type: number, guildId: string, parentId: string | null = null) => {
  const id = String(BigInt(Date.now()) * 4194304n + BigInt(Math.floor(Math.random() * 4e6)))
  await hub.twin.prisma.channel.create({ data: { id, guildId, name, type, parentId } })
  return id
}
const said = async (device = owner) => (await device.json('/client/state')).guild_machines as Record<string, string>

beforeAll(async () => {
  if (!behaviour) return
  f = await startEmptyFold(); hub = f.hub
  owner = await pairedDevice(hub)
  room = (await hub.store.addGuild('Garden Room')).id
  const minted = await hub.store.addBot('garden-mac')
  await hub.store.setBotGuilds('garden-mac', [room])
  // Two that count for nothing: they have users of their own.
  for (const name of ['talk', 'iris']) {
    await hub.store.addBot(name)
    await hub.store.setBotUser(name, name, () => String(BigInt(Date.now()) * 4194304n + BigInt(Math.floor(Math.random() * 4e6))))
    await hub.store.setBotGuilds(name, [room])
  }
  await hub.reload()
  garden = await make('Kimaki garden-mac', 4, room)
  await make('Kimaki voice 192.0.2.7', 4, room)
  general = await make('general-talk', 0, room, await make('Text Channels', 4, room))
  await make('plants', 0, room, garden)
  hub.access.invalidate()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api`, version: '10' } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`); await up
  await bot.application!.commands.set([{ name: 'login', description: 'Connect a provider' }], room)
  bot.on('interactionCreate', (i) => { if (i.isChatInputCommand()) void i.reply({ content: 'Which provider?', flags: MessageFlags.Ephemeral }) })
}, 60_000)
afterAll(async () => { await bot?.destroy(); await f?.stop() })

test.skipIf(!behaviour)('the hub says which computer is the only one of a server', async () => {
  expect(await said()).toMatchObject({ [room]: 'garden-mac' })
  // Also where a category is another computer's, one that is no longer connected.
  const other = await make('Kimaki Attic Box', 4, room)
  await hub.twin.prisma.channel.update({ where: { id: garden }, data: { name: 'Plants' } })
  hub.access.invalidate()
  expect(await said()).toMatchObject({ [room]: 'garden-mac' })
  await hub.twin.prisma.channel.delete({ where: { id: other } })
  await hub.twin.prisma.channel.update({ where: { id: garden }, data: { name: 'Kimaki garden-mac' } })
  // Not with a second computer.
  await hub.store.addBot('attic'); await hub.store.setBotGuilds('attic', [room]); await hub.reload()
  hub.access.invalidate()
  expect(await said()).not.toHaveProperty(room)
  await hub.store.revokeBot('attic'); await hub.reload()
  hub.access.invalidate()
  expect(await said()).toMatchObject({ [room]: 'garden-mac' })
  // Somebody who sees none of its channels is not told its name.
  const { device, userId } = await memberDevice(hub, 'sam')
  await hub.twin.addGuildMember({ guildId: room, userId })
  await hub.store.db.execute({ sql: 'INSERT INTO channel_overwrites (channel_id, target_id, type, allow, deny) VALUES (?, ?, 0, ?, ?)', args: [garden, room, '0', String(1n << 10n)] })
  hub.access.invalidate()
  const theirs = await device.json('/client/state')
  expect(theirs.guilds.map((g: { id: string }) => g.id)).toContain(room)
  expect(JSON.stringify(theirs)).not.toContain('garden-mac')
})

test.skipIf(!behaviour)('its name goes to every channel there, but only what an agent answers in is offered for one', () => {
  const channel = (id: string, more = {}) => ({ id, type: 0, name: id, guild_id: '9', ...more })
  const channels = [channel('10', { type: 4, name: 'Kimaki desk' }), channel('11', { parent_id: '10' }), channel('12'), channel('13')]
  const threads = [channel('20', { type: 11, parent_id: '12' }), channel('21', { type: 11, parent_id: '12' }), channel('22', { type: 11, parent_id: '12' })]
  const state = { guild: { id: '1' }, machines: ['desk', 'attic', 'shed'], channels, threads, guild_machines: { 9: 'shed' } } as never
  store.data = { ...store.data, sessions: { 20: { machine: 'desk' }, 21: { machine: 'attic' } } as never }
  const [, project, busy, quiet] = channels as never[]
  expect([project, busy, quiet].map((c) => [machineOf(state, c), agentIn(state, c)])).toEqual([['desk', 'desk'], ['attic', 'attic'], ['shed', null]])
  // A thread of its own computer; one that says none is where the newest beside it is.
  expect(threads.map((c) => machineOf(state, c as never))).toEqual(['desk', 'attic', 'attic'])
  expect(machineOf(state, { id: '30', type: 1 } as never)).toBeNull()
})

test.skipIf(!behaviour)('a bot of a computer that is gone keeps its own name beside the only one there is', () => {
  const state = { guild: { id: '1' }, bot: { id: '500' }, machines: ['shed'], channels: [], threads: [], machine_bots: {}, guild_machines: { 9: 'shed' } }
  const old = { id: '700', bot: true, username: 'Old Laptop' }, own = { id: '600', bot: true, username: 'Shed PC' }, shared = { id: '500', bot: true, username: 'Kimaki' }
  const names = (bots = {}) => {
    store.data = { ...store.data, state: { ...state, machine_bots: bots } as never }
    return [old, own, shared].map((user) => [authorName(bots, user, 'shed'), writerMachine(user, 'shed')])
  }
  expect(names()).toEqual([['Old Laptop', null], ['Shed PC', null], ['Shed', 'shed']])
  // Its own bot on Discord, once it is known.
  expect(names({ shed: { discord_user_id: '600', name: 'Shed PC' } })).toEqual([['Old Laptop', null], ['Shed PC', 'shed'], ['Shed PC', 'shed']])
  // Which agent wrote it goes before all of it.
  expect(writerMachine({ ...old, writer: { machine: 'shed' } as never }, null)).toBe('shed')
  // For a computer that is the only one of no server a channel's own category decides.
  store.data = { ...store.data, state: { ...state, guild_machines: {} } as never }
  expect(writerMachine(old, 'shed')).toBe('shed')
})

test.skipIf(!behaviour)('the list, the picked command and its answer in #general outside its category', async () => {
  const p = await f.page()
  try {
    await f.go(p, `#/c/${general}`)
    const input = p.getByPlaceholder('Message #general-talk')
    await input.fill('/log')
    await p.locator('.slash-item').first().waitFor()
    expect(await p.locator('.palette.commands .commands-head').allTextContents()).toEqual(['Garden-mac'])
    expect(await p.locator('.command-app').allTextContents()).toEqual(['Garden-mac'])
    // No picture of its own yet: its own colour, not the shared bot's.
    expect(await p.locator('.slash-item .avatar').evaluateAll((all) => all.map((el) => el.classList.contains('plain')))).toEqual([true])
    await input.press('Enter')
    await p.locator('.palette.commands').waitFor({ state: 'detached' })
    await p.keyboard.press('Enter')
    const answer = p.locator('.message', { hasText: 'Which provider?' }).first()
    await answer.waitFor()
    expect(await answer.locator('.author').first().innerText()).toBe('Garden-mac')
  } finally { await p.context().close() }
}, 60_000)
