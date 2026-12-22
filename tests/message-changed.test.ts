// A change of a message that only the app hears of (a link preview, what became of a queued one)
// comes after what the app was told of the message before, with all of it in it.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let ws: WebSocket
let channel: string
const frames: Array<{ t: string; d: { id?: string; content?: string; embeds?: Array<{ url?: string }>; inbox?: unknown } }> = []

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  channel = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0 } })).id
  ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(async () => t.hub.events.connections().length > 0)
})

afterAll(async () => {
  ws?.terminate()
  await t?.cleanup()
})

test('a link preview does not reach the app before the edit it came after', async () => {
  const sent = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'First words' } })
  await expect.poll(() => frames.some((f) => f.t === 'MESSAGE_CREATE' && f.d.id === sent.id)).toBe(true)
  // The hub is slow with the edit's event.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  const real = t.hub.boards.isCarrier.bind(t.hub.boards)
  const spy = vi.spyOn(t.hub.boards, 'isCarrier').mockImplementationOnce(async (row) => { await held; return real(row) })
  await owner.json(`/client/channels/${channel}/messages/${sent.id}`, { method: 'PATCH', json: { content: 'Second words' } })
  await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(0)
  await t.hub.twin.prisma.message.update({ where: { id: sent.id }, data: { embeds: JSON.stringify([{ type: 'link', url: 'https://news.example/story' }]), extra: JSON.stringify({ inbox: { state: 'private' } }) } })
  await t.hub.events.messageChanged(sent.id)
  await new Promise((resolve) => setTimeout(resolve, 200))
  release()
  const updates = () => frames.filter((f) => f.t === 'MESSAGE_UPDATE' && f.d.id === sent.id)
  await expect.poll(() => updates().length).toBe(2)
  expect(updates().map((f) => [f.d.content, f.d.embeds?.length])).toEqual([['Second words', 0], ['Second words', 1]])
  expect(updates()[1]!.d.inbox).toBeUndefined()
  spy.mockRestore()
})
