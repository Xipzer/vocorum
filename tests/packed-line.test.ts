// What an app hears all day, packed as one stream: the same words in the same order, and far fewer bytes.
import zlib from 'node:zlib'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, device: TestDevice, general: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  device = await pairedDevice(t.hub)
  general = (await device.json('/client/state')).channels.find((c: { type: number }) => c.type === 0).id
}, 60_000)
afterAll(() => t?.cleanup())

type Frame = { t: string; s?: number; d: any }
const say = (content: string) => device.json<{ id: string }>(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })
async function open(packed?: string, line?: string) {
  const text: Frame[] = [], said: Frame[] = [], stream = zlib.createInflateRaw()
  let bytes = 0, begun = ''
  stream.on('data', (part: Buffer) => {
    const words = (begun + part).split('\n')
    begun = words.pop()!
    said.push(...words.map((word) => JSON.parse(word)))
  })
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, line ? [line] : [], { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': LOGIN, ...(packed && { 'x-vocorum-packed': packed }) } })
  socket.on('message', (raw: Buffer, binary) => {
    bytes += raw.length
    if (binary) stream.write(raw)
    else text.push(JSON.parse(String(raw)))
  })
  await waitFor(() => text.some((f) => f.t === 'HELLO'))
  return { text, said, bytes: () => bytes, send: (d: object) => socket.send(JSON.stringify(d)), closed: new Promise((done) => socket.once('close', done)), close: () => socket.close() }
}
const messages = (frames: Frame[]) => frames.filter((f) => f.t === 'MESSAGE_CREATE').map((f) => f.d.id)

test('an app that takes it packed hears the same, numbered from its greeting on, in a third of the bytes; one that does not say so hears text', async () => {
  const app = await open('deflate'), plain = await open(), other = await open('zstd')
  const ids: string[] = []
  for (let n = 0; n < 30; n++) ids.push((await say(`Low water at ${n} o'clock, and the boats lie dry until the tide is back ✓`)).id)
  await waitFor(() => messages(app.said).length === 30 && messages(plain.text).length === 30)
  expect(messages(app.said)).toEqual(ids)
  expect(app.said.filter((f) => f.t === 'MESSAGE_CREATE').map((f) => f.d)).toEqual(plain.text.filter((f) => f.t === 'MESSAGE_CREATE').map((f) => f.d))
  expect([app.text[0]!.t, app.text[0]!.s]).toEqual(['HELLO', 0])
  expect(app.said.map((f) => f.s)).toEqual(app.said.map((_, n) => n + 1))
  expect([plain.said, other.said]).toEqual([[], []])
  expect(app.bytes()).toBeLessThan(plain.bytes() / 3)
  // Out of band, and at once.
  app.send({ op: 'pulse' })
  await waitFor(() => app.text.some((f) => f.t === 'PULSE'))
  for (const line of [app, plain, other]) line.close()
})

test('what was kept for a line until it was open comes packed behind its greeting', async () => {
  await device.json('/client/state', { headers: { 'x-vocorum-line': 'page-packed' } })
  const { id } = await say('Between the two')
  const line = await open('deflate', 'page-packed')
  await waitFor(() => messages(line.said).length === 1)
  expect(messages(line.said)).toEqual([id])
  expect(line.said.map((f) => f.s)).toEqual(line.said.map((_, n) => n + 1))
  line.close()
})

test('a hub that restarts says so before the line ends', async () => {
  const line = await open('deflate')
  await t.hub.events.close(1000)
  await line.closed
  expect(line.text.at(-1)!.t).toBe('HUB_RESTARTING')
})

test('a stream that fails ends its own line and nothing else', async () => {
  const [line, other] = [await open('deflate'), await open('deflate')]
  const [packed] = [...t.hub.events['sockets'].values()].flatMap((peer) => peer.packed ?? [])
  packed!['stream'].destroy(new Error('no memory'))
  await line.closed
  const { id } = await say('Still here')
  await waitFor(() => messages(other.said).includes(id))
  other.close()
})
