// An accepted send across a stop of the hub. The message, its place in the channel, the note that
// it was sent and what is still owed to the agent are written together, so wherever the hub stops:
// the same send again makes nothing new, and the agent is given the message once.
import { afterEach, expect, test, vi } from 'vitest'
import { Client, GatewayIntentBits, type Message } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await bot?.destroy()
  bot = undefined
  if (t) await t.cleanup()
})

// The machine's bot, connected to the hub as it runs now; what it is given goes into `into`.
async function agent(token: string, into: Message[]) {
  await bot?.destroy()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (message) => {
    if (!message.author.bot) into.push(message)
  })
  const ready = new Promise<void>((resolve) => bot!.once('clientReady', () => resolve()))
  await bot.login(token)
  await ready
}

async function restart() {
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
}

test('the hub stops after it took a message and before the agent was given it: when it is back the agent gets it once, and the same send again makes nothing new', async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  const token = `${minted.clientId}:${minted.secret}`
  const given: Message[] = []
  await agent(token, given)
  const phone = await pairedDevice(t.hub)
  const general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const json = { content: 'do this once', nonce: 'outbox-stop', enforce_nonce: true }

  // The stop: everything after the message was written is lost with the process.
  const gateway = (t.hub.twin as unknown as { server: { gateway: { broadcastMessageCreate: (...args: unknown[]) => void } } }).server.gateway
  vi.spyOn(gateway, 'broadcastMessageCreate').mockImplementationOnce(() => {
    throw new Error('the hub stops here')
  })
  const lost = await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
  expect(lost.status).toBe(500)
  expect(given).toHaveLength(0)
  await restart()

  // Back: the agent is given the message without anyone sending it again.
  await agent(token, given)
  await waitFor(() => given.some((m) => m.content === 'do this once'))
  // The device sends again what it never got an answer for, and a second device reads the channel.
  const tablet = await pairedDevice(t.hub, 'tablet')
  const again = await tablet.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
  expect(again.status).toBe(200)
  const id = ((await again.json()) as { id: string }).id
  const history = (await tablet.json(`/client/channels/${general}/messages`)).messages as Array<{ id: string; content: string }>
  expect(history.filter((m) => m.content === 'do this once').map((m) => m.id)).toEqual([id])
  expect(await t.hub.twin.prisma.message.count({ where: { content: 'do this once' } })).toBe(1)

  // And once more across another restart: still one message, and the agent was given it once.
  await restart()
  await agent(token, given)
  const third = await (await pairedDevice(t.hub, 'laptop')).fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
  expect(((await third.json()) as { id: string }).id).toBe(id)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(given.filter((m) => m.content === 'do this once')).toHaveLength(1)
  expect(await t.hub.twin.prisma.message.count({ where: { content: 'do this once' } })).toBe(1)
})
