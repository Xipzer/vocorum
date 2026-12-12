// Sends that happen once (Discord's nonce with enforce_nonce): a device's outbox may send the same
// message again after a lost answer, a reload or a restart, and the hub gives back the first one.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type Message } from 'discord.js'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: string
let socket: WebSocket
let token: string
const received: Message[] = []
const frames: Array<{ t: string; d: { id?: string; nonce?: string; content?: string } }> = []

const send = (json: Record<string, unknown>) => phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
const rows = (content: string) => t.hub.twin.prisma.message.count({ where: { channelId: general, content } })
// A bot's own send, as its outbox makes it: Discord's route, JSON or a form with files.
const asBot = (json: Record<string, unknown>, file?: string) => {
  const form = new FormData()
  form.set('payload_json', JSON.stringify(json))
  if (file) form.set('files[0]', new Blob([file], { type: 'text/plain' }), 'note.txt')
  return fetch(`${t.hub.localUrl}/api/v10/channels/${general}/messages`, { method: 'POST', headers: { authorization: `Bot ${token}`, ...(!file && { 'content-type': 'application/json' }) }, body: file ? form : JSON.stringify(json) })
}
const filesKept = async () => Number((await t.hub.store.db.execute('SELECT count(*) AS n FROM attachments')).rows[0]?.['n'])

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (message) => {
    if (!message.author.bot) received.push(message)
  })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  token = `${minted.clientId}:${minted.secret}`
  await bot.login(token)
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

test('the hub stops between posting a message and noting that it was sent: the same send again does not post it twice', async () => {
  // The note for an older version of the hub is written after the message. It is not what decides.
  vi.spyOn(t.hub.store, 'saveNonce').mockRejectedValueOnce(new Error('the hub stops here'))
  const first = await send({ content: 'sent as the hub stops', nonce: 'outbox-5', enforce_nonce: true })
  await waitFor(() => received.some((m) => m.content === 'sent as the hub stops'))
  const again = await send({ content: 'sent as the hub stops', nonce: 'outbox-5', enforce_nonce: true })
  expect(again.status).toBe(200)
  expect(await rows('sent as the hub stops')).toBe(1)
  if (first.status === 200) expect(((await again.json()) as { id: string }).id).toBe(((await first.json()) as { id: string }).id)
  expect(received.filter((m) => m.content === 'sent as the hub stops')).toHaveLength(1)
  expect(frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.content === 'sent as the hub stops')).toHaveLength(1)
})

test("a bot's send with a nonce and enforce_nonce happens once: again, two at once, with a file, and not again after it was deleted", async () => {
  const first = await asBot({ content: 'from a bot outbox', nonce: 'bot-1', enforce_nonce: true })
  expect(first.status).toBe(200)
  const a = (await first.json()) as { id: string; nonce: string }
  expect(a.nonce).toBe('bot-1')
  const again = await asBot({ content: 'from a bot outbox', nonce: 'bot-1', enforce_nonce: true })
  expect(again.status).toBe(200)
  expect(((await again.json()) as { id: string }).id).toBe(a.id)
  const [x, y] = await Promise.all([1, 2].map(async () => (await (await asBot({ content: 'a bot twice at once', nonce: 'bot-2', enforce_nonce: true })).json()) as { id: string }))
  expect(x!.id).toBe(y!.id)
  expect(await rows('from a bot outbox')).toBe(1)
  expect(await rows('a bot twice at once')).toBe(1)
  await waitFor(() => frames.some((f) => f.t === 'MESSAGE_CREATE' && f.d.content === 'a bot twice at once'))
  expect(frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.content === 'from a bot outbox')).toHaveLength(1)
  expect(frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.content === 'a bot twice at once')).toHaveLength(1)

  // With a file: the first message comes back with its file, and the file sent again is not kept.
  const filed = (await (await asBot({ content: 'a bot file once', nonce: 'bot-3', enforce_nonce: true }, 'hello')).json()) as { id: string; attachments: Array<{ id: string }> }
  expect(filed.attachments).toHaveLength(1)
  const kept = await filesKept()
  const refiled = (await (await asBot({ content: 'a bot file once', nonce: 'bot-3', enforce_nonce: true }, 'hello')).json()) as { id: string; attachments: Array<{ id: string }> }
  expect(refiled.id).toBe(filed.id)
  expect(refiled.attachments.map((f) => f.id)).toEqual(filed.attachments.map((f) => f.id))
  expect(await filesKept()).toBe(kept)
  expect(await rows('a bot file once')).toBe(1)

  // The same words from a device with the same nonce are another sender's: a new message.
  expect(((await (await send({ content: 'from a bot outbox', nonce: 'bot-1', enforce_nonce: true })).json()) as { id: string }).id).not.toBe(a.id)
  // Without enforce_nonce a bot's nonce is only echoed, as before.
  const loose = await Promise.all([1, 2].map(async () => (await (await asBot({ content: 'a bot, loose', nonce: 'bot-4' })).json()) as { id: string }))
  expect(loose[0]!.id).not.toBe(loose[1]!.id)
  expect((await asBot({ content: 'x', nonce: 'x'.repeat(26), enforce_nonce: true })).status).toBe(400)

  // Deleted since: not made again.
  expect((await fetch(`${t.hub.localUrl}/api/v10/channels/${general}/messages/${a.id}`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })).status).toBe(204)
  expect((await asBot({ content: 'from a bot outbox', nonce: 'bot-1', enforce_nonce: true })).status).toBe(410)
  expect(await t.hub.twin.prisma.message.count({ where: { id: a.id } })).toBe(0)
})

