// Sends that happen once (Discord's nonce with enforce_nonce): a device's outbox may send the same
// message again after a lost answer, a reload or a restart, and the hub gives back the first one.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type Message } from 'discord.js'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: string
let socket: WebSocket
const received: Message[] = []
const frames: Array<{ t: string; d: { id?: string; nonce?: string; content?: string } }> = []

const send = (json: Record<string, unknown>) => phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
const rows = (content: string) => t.hub.twin.prisma.message.count({ where: { channelId: general, content } })

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (message) => {
    if (!message.author.bot) received.push(message)
  })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: phone.origin, cookie: phone.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
})

afterAll(async () => {
  socket?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
})

test('the same send twice, one after the other and two at once, makes one message with one id', async () => {
  const first = await send({ content: 'from the outbox', nonce: 'outbox-1', enforce_nonce: true })
  expect(first.status).toBe(200)
  const a = (await first.json()) as { id: string; nonce: string }
  expect(a.nonce).toBe('outbox-1')
  const again = (await (await send({ content: 'from the outbox', nonce: 'outbox-1', enforce_nonce: true })).json()) as { id: string }
  expect(again.id).toBe(a.id)
  const [x, y] = await Promise.all([1, 2].map(async () => (await (await send({ content: 'twice at once', nonce: 'outbox-2', enforce_nonce: true })).json()) as { id: string }))
  expect(x!.id).toBe(y!.id)
  expect(await rows('from the outbox')).toBe(1)
  expect(await rows('twice at once')).toBe(1)
  // The sender's own event carries the nonce, so its sending row is matched by it; the agent got it once.
  await waitFor(() => frames.some((f) => f.t === 'MESSAGE_CREATE' && f.d.id === a.id))
  expect(frames.find((f) => f.t === 'MESSAGE_CREATE' && f.d.id === a.id)!.d.nonce).toBe('outbox-1')
  await waitFor(() => received.some((m) => m.content === 'twice at once'))
  expect(frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.content === 'from the outbox')).toHaveLength(1)
  expect(received.filter((m) => m.content === 'from the outbox')).toHaveLength(1)
})

test('without enforce_nonce, or with another nonce, a send is a new message; a bad nonce is refused', async () => {
  const a = (await (await send({ content: 'loose', nonce: 'n-3' })).json()) as { id: string; nonce: string }
  const b = (await (await send({ content: 'loose', nonce: 'n-3' })).json()) as { id: string }
  expect(a.nonce).toBe('n-3')
  expect(b.id).not.toBe(a.id)
  const c = (await (await send({ content: 'numbered', nonce: 1234567, enforce_nonce: true })).json()) as { id: string; nonce: string }
  expect(c.nonce).toBe('1234567')
  expect(((await (await send({ content: 'numbered', nonce: '1234568', enforce_nonce: true })).json()) as { id: string }).id).not.toBe(c.id)
  expect((await send({ content: 'x', nonce: 'x'.repeat(26), enforce_nonce: true })).status).toBe(400)
  expect((await send({ content: 'x', nonce: { a: 1 }, enforce_nonce: true })).status).toBe(400)
})

test('a message sent and deleted since is not sent again', async () => {
  const a = (await (await send({ content: 'gone later', nonce: 'outbox-4', enforce_nonce: true })).json()) as { id: string }
  await phone.json(`/client/channels/${general}/messages/${a.id}`, { method: 'DELETE' })
  expect((await send({ content: 'gone later', nonce: 'outbox-4', enforce_nonce: true })).status).toBe(410)
  expect(await rows('gone later')).toBe(0)
})
