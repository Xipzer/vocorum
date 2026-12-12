// Going back to a hub from before obligations and forward again. The older hub replays a message
// it finds owed (written, never given out) as a plain MESSAGE_CREATE; the newer one, back, gives the
// same message again with its obligation. The bot sees one message id twice and must take it once
// (docs/delivery.md).
import path from 'node:path'
import { ChannelType } from 'discord.js'
import WebSocket from 'ws'
import { afterEach, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Frame = { op: number; t?: string; d?: Record<string, any> }
const MACHINE = 'fixture-v1'
let t: Awaited<ReturnType<typeof startTestHub>>
const sockets: WebSocket[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ws of sockets.splice(0)) ws.terminate()
  if (t) await t.cleanup()
})

// The machine's bot: one connection, what it is given goes into `into`.
async function connect(credential: string, into: Frame[]) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway`)
  sockets.push(ws)
  const frames: Frame[] = []
  ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as Frame
    frames.push(frame)
    if (frame.t === 'MESSAGE_CREATE') into.push(frame)
  })
  ws.on('error', () => {})
  await waitFor(() => frames.some((f) => f.op === 10))
  ws.send(JSON.stringify({ op: 2, d: { token: credential, intents: 1 | 512 | 32768, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
  await waitFor(() => frames.some((f) => f.t === 'READY'))
  const hello = () => fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['delivery-v1'] }) })
  await waitFor(async () => (await hello()).status === 200)
  return ws
}

// The same hub's data under another version: `older` is one from before obligations (none written
// for new messages, none given again at a hello).
async function restart(older: boolean) {
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
  if (older) {
    ;(t.hub.twin as unknown as { once: { hooks: unknown } }).once.hooks = null
    vi.spyOn(t.hub.inbox, 'hello').mockResolvedValue(undefined)
  }
  await t.hub.start()
}

test('a message replayed without its obligation by an older hub is given again with it by the newer one: the same id, once without and once with', async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot(MACHINE)
  const credential = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  const api = (route: string, body: unknown) =>
    fetch(`${t.hub.localUrl}/api/v10${route}`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ id: string }>)
  const category = await api(`/guilds/${t.config.guildId}/channels`, { name: `Kimaki ${MACHINE}`, type: ChannelType.GuildCategory })
  const channel = (await api(`/guilds/${t.config.guildId}/channels`, { name: 'project', type: ChannelType.GuildText, parent_id: category.id })).id
  const given: Frame[] = []
  // The bot says delivery-v1 once, and goes away.
  ;(await connect(credential, given)).terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)

  // The newer hub writes the message and its obligation, and stops before giving it out.
  const phone = await pairedDevice(t.hub)
  const gateway = (t.hub.twin as unknown as { server: { gateway: { broadcastMessageCreate: (...args: unknown[]) => void } } }).server.gateway
  vi.spyOn(gateway, 'broadcastMessageCreate').mockImplementationOnce(() => {
    throw new Error('the hub stops here')
  })
  expect((await phone.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'across versions' } })).status).toBe(500)
  const id = (await t.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'across versions' } })).id
  expect((await t.hub.twin.obligations.ofMessages([id])).get(id)).toMatchObject({ state: 'committed', revision: 1 })

  // Back to the older version: it gives the owed message out as it always did, with no obligation.
  await restart(true)
  const old = await connect(credential, given)
  await waitFor(() => given.some((f) => f.d?.['id'] === id))
  old.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)

  // Forward again: the obligation is still waiting, and the bot's hello gets it.
  await restart(false)
  await connect(credential, given)
  await waitFor(() => given.filter((f) => f.d?.['id'] === id).length === 2)
  await new Promise((resolve) => setTimeout(resolve, 300))
  const copies = given.filter((f) => f.d?.['id'] === id)
  expect(copies.map((f) => f.d!['obligation'] ?? null)).toEqual([null, { id: expect.any(String), revision: 1 }])
  expect(copies.map((f) => f.d!['content'])).toEqual(['across versions', 'across versions'])
})
