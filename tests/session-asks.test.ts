// A thread waits on the hub's owner only while its agent asks him something. What another agent
// sent the agent is shown in the same thread by the same bot: it marks nothing, alerts nobody, and
// a hub that starts on such a thread does not mark it either.

import { once } from 'node:events'
import { Client, GatewayIntentBits, MessageFlags, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client<true>

beforeAll(async () => {
  t = await startTestHub()
  hub = t.hub
  const minted = await hub.store.addBot('desktop')
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
})

afterAll(async () => {
  await bot?.destroy()
  await hub?.stop()
  await t?.cleanup()
})

const RELAYED = (owner: string) => [
  '-# » **CLI:** for your check before anything is wired.\n-# - **Question:** is the session check enough?',
  `-# » Merged 2 queued messages\n-# **CLI** 21:55: Answer each of them:\n-# **Question:** may that be the shared record?\n-# Tell <@${owner}> in your answer.`,
]

test('relayed prompts mark no thread and alert nobody, before and after a restart of the hub; a real question does', async () => {
  const owner = t.config.ownerUserId
  const phone = await pairedDevice(hub, 'phone')
  const state = await phone.json('/client/state')
  const general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
  const alerts = vi.spyOn(hub.notifications as unknown as { deliver(...args: unknown[]): Promise<void> }, 'deliver')
  const told = (kind: string) => alerts.mock.calls.filter((call) => (call[2] as { kind: string }).kind === kind).length
  const relayed = (await general.threads.create({ name: 'Second reader' })) as ThreadChannel
  const asked = (await general.threads.create({ name: 'Pick a colour' })) as ThreadChannel
  for (const content of RELAYED(owner)) await relayed.send({ content, flags: MessageFlags.SuppressNotifications })
  await relayed.send('Yes, the session check is enough.')
  const question = await asked.send({ content: 'Blue or green?', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Blue', custom_id: 'blue' }, { type: 2, style: 2, label: 'Green', custom_id: 'green' }] }] })
  await waitFor(() => hub.sessions.summaryOf(asked.id)?.state === 'waiting' && hub.sessions.summaryOf(relayed.id)?.lastMessageId)
  await hub.notifications.flush()
  expect(hub.sessions.summaryOf(relayed.id)?.state).toBe('idle')
  expect(told('needs_you')).toBe(1)
  expect(told('mention')).toBe(0)

  await bot.destroy()
  await hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0 })
  await hub.start()
  await waitFor(() => hub.sessions.summaryOf(asked.id))
  expect(hub.sessions.summaryOf(asked.id)).toMatchObject({ state: 'waiting', ask: { messageId: question.id } })
  await waitFor(() => hub.sessions.summaryOf(relayed.id))
  expect(hub.sessions.summaryOf(relayed.id)?.state).toBe('idle')
})
