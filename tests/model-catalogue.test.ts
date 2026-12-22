// The last /model catalogue a person was given in a project (model-catalogue.ts): a device that
// never asked the bot opens the Model sheet on it at once.

import fs from 'node:fs'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let project: TextChannel
let thread: string
const opus = { name: 'Anthropic · Claude Opus', value: 'anthropic/claude-opus' }
const gpt = { name: 'OpenAI · GPT', value: 'openai/gpt' }
const levels = [{ name: 'None (default)', value: 'none' }, { name: 'High', value: 'high' }]

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  const guildId = t.config.guildId
  const category = await t.hub.twin.simulateChannelCreate({ guildId, name: 'desktop', type: 4 })
  const made = await t.hub.twin.simulateChannelCreate({ guildId, name: 'garden-app', parentId: category.id })
  project = (await bot.channels.fetch(made.id)) as TextChannel
  thread = (await project.threads.create({ name: 'a session' })).id
  await bot.application!.commands.create({ name: 'model', description: 'pick a model', options: [
    { name: 'model', description: 'model', type: 3, autocomplete: true },
    { name: 'variant', description: 'thinking', type: 3, autocomplete: true },
  ] }, guildId)
  bot.on('interactionCreate', async (interaction) => {
    if (!interaction.isAutocomplete()) return
    const focused = interaction.options.getFocused(true)
    if (focused.name === 'variant') return void (await interaction.respond(levels))
    if (focused.value === ':current:') return void (await interaction.respond([{ name: 'current', value: opus.value }]))
    if (focused.value === 'anthropic/') return void (await interaction.respond([opus]))
    await interaction.respond(focused.value ? [] : [opus, gpt])
  })
  phone = await pairedDevice(t.hub)
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

const ask = (device: TestDevice, channelId: string, focused: string, options: unknown[]) =>
  device.json('/client/autocomplete', { method: 'POST', json: { channelId, name: 'model', focused, options } })

test('the lists a person was given in a project come back on another device, without the bot', async () => {
  expect((await phone.fetch(`/client/model-catalogue?channelId=${thread}`)).status).toBe(204)

  await ask(phone, thread, 'model', [{ name: 'model', type: 3, value: '' }])
  await ask(phone, thread, 'model', [{ name: 'model', type: 3, value: 'anthropic/' }])
  await ask(phone, thread, 'model', [{ name: 'model', type: 3, value: ':current:' }])
  await ask(phone, thread, 'variant', [{ name: 'model', type: 3, value: opus.value }, { name: 'variant', type: 3, value: '' }])

  // A new device of the same person, in the thread and in its project channel.
  const tablet = await pairedDevice(t.hub)
  const kept = await tablet.json(`/client/model-catalogue?channelId=${thread}`)
  expect(kept).toEqual({
    project: project.id, machine: 'desktop', bot: 'desktop', at: expect.any(String),
    models: [opus, gpt], pages: { anthropic: [opus] }, levels: { [opus.value]: levels },
  })
  expect(await tablet.json(`/client/model-catalogue?channelId=${project.id}`)).toEqual(kept)

  // A later answer replaces its slot.
  bot.removeAllListeners('interactionCreate')
  bot.on('interactionCreate', async (interaction) => { if (interaction.isAutocomplete()) await interaction.respond([gpt]) })
  await ask(tablet, project.id, 'model', [{ name: 'model', type: 3, value: '' }])
  expect((await phone.json(`/client/model-catalogue?channelId=${thread}`)).models).toEqual([gpt])

  // Another person was given nothing here: theirs is empty, never his.
  const { device: guest } = await memberDevice(t.hub, 'guest')
  expect((await guest.fetch(`/client/model-catalogue?channelId=${thread}`)).status).toBe(204)
  expect(fs.statSync(`${t.paths.root}/model-catalogues.json`).mode & 0o077).toBe(0)
})

test('a project outside a machine\'s category is kept too, with no machine', async () => {
  const guildId = t.config.guildId
  const category = await t.hub.twin.simulateChannelCreate({ guildId, name: 'workbench', type: 4 })
  const made = await t.hub.twin.simulateChannelCreate({ guildId, name: 'notes-app', parentId: category.id })
  bot.removeAllListeners('interactionCreate')
  bot.on('interactionCreate', async (interaction) => { if (interaction.isAutocomplete()) await interaction.respond([opus]) })
  await ask(phone, made.id, 'model', [{ name: 'model', type: 3, value: '' }])
  const tablet = await pairedDevice(t.hub)
  expect(await tablet.json(`/client/model-catalogue?channelId=${made.id}`)).toMatchObject({ project: made.id, machine: null, bot: null, models: [opus] })
})
