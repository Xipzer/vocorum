// The private listener speaks HTTP/2 to the apps that offer it (many requests on one connection)
// and HTTP/1.1 to everything else, WebSockets included, with the same answers on both.

import fs from 'node:fs'
import http2 from 'node:http2'
import https from 'node:https'
import net from 'node:net'
import type tls from 'node:tls'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { PrivateListener } from '../src/private-listener.ts'
import { WIDE, WIDE_UPLOADS } from '../src/upload-window.ts'
import { SoftAuthenticator } from './authenticator.ts'
import { startTestHub, waitFor } from './helpers.ts'

const NAME = 'hub.home.arpa'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let ca: Buffer
let session: http2.ClientHttp2Session
let cookie = ''

const port = () => hub.privateListener!.port
const origin = () => `https://${NAME}:${port()}`

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  ca = fs.readFileSync(hub.privateListener!.files.caCert)
}, 60_000)

afterAll(async () => {
  session?.destroy()
  await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const connect = () => {
  const s = http2.connect(`https://127.0.0.1:${port()}`, { ca, servername: NAME })
  s.on('error', () => {})
  return s
}

type Reply = { status: number; headers: Record<string, unknown>; body: string }
function h2(s: http2.ClientHttp2Session, pathname: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const stream = s.request({ ':method': method, ':path': pathname, ':authority': `${NAME}:${port()}`, origin: origin(), ...(cookie && { cookie }), ...headers })
    let status = 0, replyHeaders: Record<string, unknown> = {}, text = ''
    stream.on('response', (h) => ((status = Number(h[':status'])), (replyHeaders = h)))
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => (text += chunk))
    stream.on('end', () => resolve({ status, headers: replyHeaders, body: text }))
    stream.on('error', reject)
    stream.end(body)
  })
}

function h1(pathname: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply & { alpn: string | false }>((resolve, reject) => {
    // A client that offers only HTTP/1.1, as one without HTTP/2 does.
    const options: https.RequestOptions & Pick<tls.ConnectionOptions, 'ALPNProtocols'> = { host: '127.0.0.1', port: port(), path: pathname, method, ca, servername: NAME, agent: false, ALPNProtocols: ['http/1.1'], headers: { host: `${NAME}:${port()}`, origin: origin(), ...(cookie && { cookie }), ...headers } }
    const req = https.request(options, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, alpn: (res.socket as tls.TLSSocket).alpnProtocol ?? false }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('over HTTP/2 an app pairs, signs in and reads its state as over HTTP/1.1', async () => {
  session = connect()
  await new Promise((resolve, reject) => session.once('connect', resolve).once('error', reject))
  expect((session.socket as tls.TLSSocket).alpnProtocol).toBe('h2')
  const json = { 'content-type': 'application/json' }
  expect((await h2(session, '/client/state')).status).toBe(401)
  // A POST with a body: the passkey options name the hub by the name the app used.
  const options = await h2(session, '/client/auth/register/options', { method: 'POST', headers: json, body: JSON.stringify({ code: await hub.store.createPairing('ipad') }) })
  expect(options.status).toBe(200)
  const { options: opts, challengeId } = JSON.parse(options.body)
  expect(opts.rp.id).toBe(NAME)
  const verified = await h2(session, '/client/auth/register/verify', { method: 'POST', headers: json, body: JSON.stringify({ challengeId, response: new SoftAuthenticator().register(opts, origin()) }) })
  expect(verified.status).toBe(200)
  const set = verified.headers['set-cookie'] as string[] | undefined
  cookie = set![0]!.split(';')[0]!
  const viaH2 = await h2(session, '/client/state')
  expect(viaH2.status).toBe(200)
  // The same answer over HTTP/1.1, which a client that does not offer h2 still gets.
  const viaH1 = await h1('/client/state')
  expect(viaH1.alpn).toBe('http/1.1')
  expect(viaH1.status).toBe(200)
  // Which agents run on this computer is found out beside the first answers: until it is, a later one may name more.
  await expect.poll(async () => Object.keys(JSON.parse((await h2(session, '/client/state')).body)).sort()).toEqual(Object.keys(JSON.parse(viaH1.body)).sort())
  // The listener's own routes and the bots' API answer over HTTP/2 too.
  expect((await h2(session, '/setup/ok.svg')).headers['content-type']).toBe('image/svg+xml')
  expect((await h2(session, '/api/v10/gateway/bot', { headers: { authorization: 'Bot x:y' } })).status).toBe(401)
})

test("over HTTP/2 a bot's REST call is told the gateway on the name it used", async () => {
  const minted = await hub.store.addBot('remote')
  await hub.reload()
  const reply = await h2(session, '/api/v10/gateway/bot', { headers: { authorization: `Bot ${minted.clientId}:${minted.secret}` } })
  expect(reply.status).toBe(200)
  expect(JSON.parse(reply.body).url).toBe(`wss://${NAME}:${port()}/gateway`)
})

test('ten requests at once go over one HTTP/2 connection', async () => {
  const server = hub.privateListener!['servers'][0] as net.Server
  let connections = 0
  const count = () => connections++
  server.on('connection', count)
  try {
    const s = connect()
    const replies = await Promise.all(Array.from({ length: 10 }, () => h2(s, '/client/state')))
    expect(replies.map((r) => r.status)).toEqual(Array(10).fill(200))
    expect(connections).toBe(1)
    s.close()
  } finally {
    server.off('connection', count)
  }
})

test('a WebSocket still opens over HTTP/1.1', async () => {
  const ws = new WebSocket(`wss://127.0.0.1:${port()}/client/events`, { ca, servername: NAME, headers: { origin: origin(), cookie, host: `${NAME}:${port()}` } } as ConstructorParameters<typeof WebSocket>[2])
  const hello = await new Promise<{ t: string }>((resolve, reject) => ws.once('message', (raw) => resolve(JSON.parse(String(raw)))).once('error', reject))
  expect(hello.t).toBe('HELLO')
  ws.close()
})

// Times here are read from the monotonic clock. The wall clock can be set forward under a running
// test (a time sync does it), and the seconds it adds to a duration read as a drain that ran out.
// No step waits on a timer either: each waits for the state it needs.
test('a stop answers an HTTP/2 request in flight, then closes the connection', async () => {
  const s = connect()
  const closed = new Promise<number>((resolve) => s.once('close', () => resolve(performance.now())))
  const idle = connect()
  await new Promise((resolve) => idle.once('connect', resolve))
  const idleClosed = new Promise<void>((resolve) => idle.once('close', () => resolve()))
  const told = new Promise<number>((resolve) => idle.once('goaway', () => resolve(performance.now())))
  // The body arrives in two parts: the hub has the first and waits for the rest.
  const body = JSON.stringify({ code: await hub.store.createPairing('phone') })
  const stream = s.request({ ':method': 'POST', ':path': '/client/auth/register/options', ':authority': `${NAME}:${port()}`, origin: origin(), 'content-type': 'application/json' })
  let status = 0, text = ''
  stream.on('response', (h) => (status = Number(h[':status'])))
  stream.setEncoding('utf8')
  stream.on('data', (c: string) => (text += c))
  const answered = new Promise<number>((resolve) => stream.once('end', () => resolve(performance.now())))
  stream.write(body.slice(0, 6))
  const inFlight = () => (hub.privateListener as unknown as { requests: Array<{ active: number }> }).requests.reduce((sum, r) => sum + r.active, 0)
  await waitFor(() => inFlight() === 1)

  const started = performance.now()
  const stopped = hub.stop().then(() => performance.now())
  // The stop has begun and has said so to every connection; only now does the rest arrive.
  await told
  stream.end(body.slice(6))
  expect(await answered).toBeGreaterThan(started)
  expect(status).toBe(200)
  expect(JSON.parse(text).options.rp.id).toBe(NAME)
  // Every connection is told at once that it takes no new requests; one with nothing in flight
  // goes then, the busy one once it is answered: well inside the two seconds a stop gives a
  // request, so it was the answer that let the stop go on.
  expect(await told).toBeLessThan(await answered)
  await idleClosed
  expect(await closed).toBeLessThan(started + 1_500)
  expect(await stopped).toBeLessThan(started + 1_500)
  hub = new Hub({ paths: t.paths, config: initHub(t.paths, {}), port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
})

test('the pace of a line can be left out with a setting read as the hub starts', async () => {
  // Pings are how a pace measures: a long answer without one goes out as Node sends it. One belongs to the uploads, as the connection begins.
  const pings = async (listener: PrivateListener) => {
    await listener.start()
    const client = http2.connect(`https://127.0.0.1:${listener.port}`, { ca, servername: NAME })
    let seen = 0, bytes = 0
    client.on('ping', () => seen++)
    await new Promise((resolve, reject) => client.request({ ':path': '/', ':authority': `${NAME}:${listener.port}` }).on('data', (part: Buffer) => (bytes += part.length)).on('end', resolve).on('error', reject))
    client.destroy()
    await listener.stop()
    expect(bytes).toBe(600_000)
    return seen
  }
  const make = () => new PrivateListener({ address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] }, t.paths.ca, {
    attach: (server) => void server.on('request', (_req, res) => res.end(Buffer.alloc(600_000))),
    tailscaleLogins: () => new Map(),
  })
  expect(await pings(make())).toBeGreaterThan(1)
  vi.stubEnv('VOCORUM_PACED', 'off')
  try {
    expect(await pings(make())).toBe(1)
  } finally {
    vi.unstubAllEnvs()
  }
})

test('more requests at once than one connection may have wait for their turn, and all are answered', async () => {
  const s = connect()
  try {
    const replies = await Promise.all(Array.from({ length: 300 }, () => h2(s, '/healthz')))
    expect(s.remoteSettings.maxConcurrentStreams).toBe(128)
    expect(new Set(replies.map((reply) => reply.status)).size).toBe(1)
  } finally {
    s.destroy()
  }
})

test('a far sender is not stopped after each 64 KB, and the hub holds no more than so much of what it cannot write yet', async () => {
  const open: http2.ServerHttp2Stream[] = []
  const listener = new PrivateListener({ address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] }, t.paths.ca, {
    // A disk that takes nothing: what the hub was sent stays in memory.
    attach: (server) => void server.on('request', (req, res) => (req.method === 'GET' ? res.end('ok') : open.push((req as unknown as http2.Http2ServerRequest).stream))),
    tailscaleLogins: () => new Map(),
  })
  await listener.start()
  const s = http2.connect(`https://127.0.0.1:${listener.port}`, { ca, servername: NAME, maxSessionMemory: 1000 })
  s.on('error', () => {}).setMaxListeners(0)
  const held = () => open.reduce((sum, stream) => sum + stream.readableLength, 0)
  const upload = () => void s.request({ ':method': 'POST', ':path': '/' }).on('error', () => {}).end(Buffer.alloc(2 * WIDE))
  // What arrives has ended when it is the same for a while.
  const settled = async (n: number) => {
    for (let was = -1, same = 0; same < 5; await new Promise((resolve) => setTimeout(resolve, 50))) {
      same = open.length === n && was === held() ? same + 1 : 0
      was = held()
    }
    return held()
  }
  try {
    upload()
    const one = await settled(1)
    expect(one).toBeGreaterThan(WIDE / 2)
    expect(one).toBeLessThanOrEqual(WIDE + 64 * 1024)
    for (let i = 1; i <= WIDE_UPLOADS; i++) upload()
    await settled(WIDE_UPLOADS + 1)
    // A message on the same connection is still answered.
    expect(await Promise.race([new Promise((resolve) => s.request({ ':path': '/' }).on('end', () => resolve('answered')).resume()), new Promise((resolve) => setTimeout(resolve, 5000))])).toBe('answered')
    // From here on each more adds little.
    const before = held()
    for (let i = 0; i < 20; i++) upload()
    expect((await settled(WIDE_UPLOADS + 21)) - before).toBeLessThan(20 * 128 * 1024)
    // Room again when they are done: a new one is taken wide.
    for (const stream of open.splice(0)) stream.close()
    await vi.waitFor(() => expect(s.remoteSettings.initialWindowSize).toBe(WIDE), 5000)
    upload()
    expect(await settled(1)).toBeGreaterThan(WIDE / 2)
  } finally {
    s.destroy()
    await listener.stop()
  }
})

test('a message does not wait behind the photos on a weak line', async () => {
  const listener = new PrivateListener({ address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] }, t.paths.ca, {
    attach: (server) => void server.on('request', (req, res) => { req.on('end', () => res.end('ok')).resume() }),
    tailscaleLogins: () => new Map(),
  })
  await listener.start()
  // What the device sends stands in a queue without an end and leaves it at 400 KB a second.
  const line = net.createServer((device) => {
    const hub = net.connect(listener.port, '127.0.0.1'), queue: Buffer[] = []
    let last = performance.now()
    const drain = setInterval(() => {
      let room = (performance.now() - last) * 400
      last = performance.now()
      while (queue.length && room > 0) {
        const part = queue[0]!.subarray(0, Math.ceil(room))
        room -= part.length
        hub.write(part)
        if (part.length === queue[0]!.length) queue.shift()
        else queue[0] = queue[0]!.subarray(part.length)
      }
    }, 5)
    const end = () => { clearInterval(drain); device.destroy(); hub.destroy() }
    device.on('data', (bytes: Buffer) => queue.push(bytes)).on('error', end).on('close', end)
    hub.on('data', (bytes) => device.write(bytes)).on('error', end).on('close', end)
  })
  await new Promise<void>((resolve) => line.listen(0, '127.0.0.1', () => resolve()))
  const s = http2.connect(`https://127.0.0.1:${(line.address() as net.AddressInfo).port}`, { ca, servername: NAME })
  s.on('error', () => {})
  const ask = (method: string, body?: Buffer) => new Promise<number>((resolve, reject) => {
    const began = performance.now()
    s.request({ ':method': method, ':path': '/' }).on('error', reject).on('end', () => resolve(performance.now() - began)).resume().end(body)
  })
  try {
    await ask('GET')
    const photos = Promise.all([1, 2, 3].map(() => ask('POST', Buffer.alloc(1 << 20)))), waits: number[] = []
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      waits.push(await ask('GET'))
    }
    // All three in the queue at once: more than four seconds.
    expect(Math.max(...waits), String(waits)).toBeLessThan(2500)
    await photos
  } finally {
    s.destroy()
    line.close()
    await listener.stop()
  }
})

test('while the answer to a small request takes long the hub does not go on measuring', async () => {
  const listener = new PrivateListener({ address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] }, t.paths.ca, {
    attach: (server) => void server.on('request', (req, res) => { req.on('end', () => setTimeout(() => res.end('ok'), 1500)).resume() }),
    tailscaleLogins: () => new Map(),
  })
  await listener.start()
  const s = http2.connect(`https://127.0.0.1:${listener.port}`, { ca, servername: NAME })
  let pings = 0
  s.on('error', () => {}).on('ping', () => pings++)
  try {
    await new Promise((resolve, reject) => s.request({ ':method': 'POST', ':path': '/' }).on('error', reject).on('end', resolve).resume().end('ten letters'))
    expect(pings).toBeLessThan(10)
  } finally {
    s.destroy()
    await listener.stop()
  }
})
