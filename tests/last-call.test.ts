// A hub is restarted many times a day (each update switches it). An upload that was arriving when
// the restart came was cut: the person read "Can't reach the hub" and the file was gone (seen in
// a screen recording). The switch now makes a last call first (setup.ts restartHub → lastCall):
// the hub goes on serving while the uploads it is receiving finish, for a bounded time, and only
// then is it stopped. Its stop itself keeps its two seconds (stop.test.ts).

import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import net from 'node:net'
import { afterEach, expect, test, vi } from 'vitest'
import { knownSender, trackRequests } from 'discord-digital-twin/src'
import { lastCall } from '../src/setup.ts'
import type { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'

// No step here stands on a clock a loaded machine can miss: each waits for the state it needs
// (waitFor), and a bound is one of logic (still arriving when the call went on; half a deadline).
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
// The uploads the hub's own listener is receiving right now.
const arriving = (hub: Hub) => (hub.twin as unknown as { server: { requests: { uploads: number } } }).server.requests.uploads

// A request whose body arrives a piece at a time, for `forMs`, then whole (or never: stall()).
async function slowBody(port: number, head: string, size: number, forMs: number) {
  const socket = net.connect(port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  let answer = ''
  socket.on('data', (chunk) => (answer += String(chunk)))
  socket.on('error', () => {})
  const ended = new Promise<string>((resolve) => socket.once('close', () => resolve(answer)))
  socket.write(`${head}Content-Length: ${size}\r\nConnection: close\r\n\r\n`)
  let sent = 0
  let stalled = false
  const pieces = Math.max(1, Math.floor(forMs / 100))
  const piece = Math.floor((size - 1) / pieces)
  const timer = setInterval(() => {
    if (stalled) return
    const n = sent + piece >= size - 1 || --left <= 0 ? size - sent : piece
    socket.write(Buffer.alloc(n, 0x61))
    if ((sent += n) >= size) clearInterval(timer)
  }, 100)
  let left = pieces
  return { ended, sent: () => sent, stall: () => (stalled = true), end: () => (clearInterval(timer), socket.destroy()) }
}

const servers: http.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.closeAllConnections(), server.close()
})
// A plain server that reads each body and answers with its length; GET /wait never answers.
// Whoever asks for /anon is nobody the server knows; every other sender is known (signed in).
async function plainServer() {
  const server = http.createServer((req, res) => {
    if (req.url !== '/anon') knownSender(req)
    if (req.url === '/wait') return
    let size = 0
    req.on('data', (chunk: Buffer) => (size += chunk.length)).on('end', () => res.end(String(size)))
  })
  servers.push(server)
  const requests = trackRequests(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { requests, port: (server.address() as net.AddressInfo).port }
}

test('the last call waits for a body that is arriving, and for its answer; not for a request that only waits', async () => {
  const { requests, port } = await plainServer()
  // Nothing in flight: at once.
  let started = Date.now()
  expect(await requests.uploadsDone(60_000)).toBe(0)
  expect(Date.now() - started).toBeLessThan(20_000)
  // A long poll, a stream: no body is arriving. Not an upload.
  const poll = net.connect(port, '127.0.0.1')
  poll.on('error', () => {})
  poll.write('GET /wait HTTP/1.1\r\nHost: x\r\n\r\n')
  await waitFor(() => requests.active === 1)
  await sleep(50)
  expect(requests.uploads).toBe(0)
  started = Date.now()
  expect(await requests.uploadsDone(60_000)).toBe(0)
  expect(Date.now() - started).toBeLessThan(20_000)
  // A body on its way: waited for until it is answered.
  const upload = await slowBody(port, 'POST /file HTTP/1.1\r\nHost: x\r\n', 40_000, 1_200)
  await waitFor(() => requests.uploads === 1)
  started = Date.now()
  expect(await requests.uploadsDone(60_000)).toBe(0)
  // It was waited for: all of it had been sent, and it has its answer.
  expect(upload.sent()).toBe(40_000)
  expect(await upload.ended).toMatch(/^HTTP\/1\.1 200 [\s\S]*40000$/)
  poll.destroy()
})

// batch520 L1: every body used to count, before anyone had said who sends it. A sign-in route reads
// its body before any check, so anyone who reached the hub could send a byte now and then and hold
// each restart for the whole minute.
test('a body from nobody the hub knows does not hold the last call', async () => {
  const { requests, port } = await plainServer()
  const anon = await slowBody(port, 'POST /anon HTTP/1.1\r\nHost: x\r\n', 400_000, 120_000)
  await waitFor(() => requests.active === 1 && anon.sent() > 0)
  await sleep(50)
  expect(requests.uploads).toBe(0)
  expect(await requests.uploadsDone(60_000)).toBe(0)
  // Not waited for: it is still being sent.
  expect(anon.sent()).toBeLessThan(400_000)
  anon.end()
})

test('the last call is bounded, and gives up early on a body that stopped arriving', async () => {
  const { requests, port } = await plainServer()
  // Still arriving when the time is up: the caller goes on, and is told one is left.
  const long = await slowBody(port, 'POST /file HTTP/1.1\r\nHost: x\r\n', 400_000, 120_000)
  await waitFor(() => requests.uploads === 1)
  let started = Date.now()
  expect(await requests.uploadsDone(600)).toBe(1)
  // It waited its time, and went on while the body was still arriving.
  expect(Date.now() - started).toBeGreaterThanOrEqual(600)
  expect(long.sent()).toBeLessThan(400_000)
  long.end()
  await waitFor(() => requests.active === 0)
  // A phone that went away mid-upload sends nothing more: not waited for the whole time (here a
  // minute; half of it would already mean the stall was not seen).
  const gone = await slowBody(port, 'POST /file HTTP/1.1\r\nHost: x\r\n', 400_000, 120_000)
  await waitFor(() => requests.uploads === 1)
  gone.stall()
  started = Date.now()
  expect(await requests.uploadsDone(60_000, 500)).toBe(1)
  expect(Date.now() - started).toBeLessThan(30_000)
  gone.end()
})

// The apps speak HTTP/2 to the hub's own listener. There a request nobody reads never says it is
// complete, so a download or a waiting request must not pass for an upload.
test('over HTTP/2 too: a body arriving is waited for, a request that only waits is not', async () => {
  const server = http2.createServer()
  server.on('request', (req, res) => {
    knownSender(req as unknown as http.IncomingMessage)
    if (req.url === '/wait') return
    if (req.url === '/ping') return res.end('pong')
    let size = 0
    req.on('data', (chunk: Buffer) => (size += chunk.length)).on('end', () => res.end(String(size)))
  })
  const requests = trackRequests(server as unknown as http.Server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const client = http2.connect(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)
  client.on('error', () => {})
  try {
    const poll = client.request({ ':path': '/wait' })
    poll.on('error', () => {})
    poll.end()
    await waitFor(() => requests.active === 1)
    await sleep(50)
    expect(requests.uploads).toBe(0)
    const upload = client.request({ ':path': '/file', ':method': 'POST' })
    let answer = ''
    upload.on('data', (chunk) => (answer += String(chunk)))
    const answered = new Promise((resolve) => upload.once('close', resolve))
    upload.write(Buffer.alloc(1_000, 0x61))
    await waitFor(() => requests.uploads === 1)
    let ended = false
    setTimeout(() => (ended = true, upload.end(Buffer.alloc(1_000, 0x61))), 700)
    expect(await requests.uploadsDone(60_000)).toBe(0)
    // It was waited for: the rest had been sent by then.
    expect(ended).toBe(true)
    await answered
    expect(answer).toBe('2000')
    expect(requests.uploads).toBe(0)
    // batch520 L3: an upload that stopped arriving is seen as stalled by its own stream. The app's
    // other requests on the same connection (polls, pings) are not its progress.
    const gone = client.request({ ':path': '/file', ':method': 'POST' })
    gone.on('error', () => {})
    gone.write(Buffer.alloc(1_000, 0x61))
    const busy = setInterval(() => client.request({ ':path': '/ping' }).on('error', () => {}).resume().end(), 50)
    try {
      await waitFor(() => requests.uploads === 1)
      const started = Date.now()
      expect(await requests.uploadsDone(60_000, 500)).toBe(1)
      expect(Date.now() - started).toBeLessThan(30_000)
    } finally {
      clearInterval(busy)
      gone.close()
    }
  } finally {
    client.destroy()
    server.close()
  }
})

test('a restart makes its last call first: the upload in flight is finished, the hub serves meanwhile, then stops', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub, 'owner-phone')
    const config = { ...t.config, port: t.hub.port }
    const head = `POST /client/uploads HTTP/1.1\r\nHost: 127.0.0.1:${t.hub.port}\r\nOrigin: ${owner.origin}\r\nCookie: ${owner.cookie}\r\nTailscale-User-Login: ${LOGIN}\r\nContent-Type: video/mp4\r\nX-Filename: screen-recording.mp4\r\n`
    // Well longer than the two seconds a stop waits for a request in flight.
    const upload = await slowBody(t.hub.port, head, 300_000, 8_000)
    await waitFor(() => arriving(t.hub) === 1)
    // What restartHub does before it has the hub stopped.
    let answered = false
    const called = lastCall(t.paths, config).finally(() => (answered = true))
    // Still serving while it waits.
    expect((await owner.fetch('/client/state')).status).toBe(200)
    expect(answered).toBe(false)
    const call = await called
    await t.hub.stop()
    // Answered whole, not cut.
    const answer = await upload.ended
    expect(answer).toMatch(/^HTTP\/1\.1 200 /)
    expect(JSON.parse(/\{.*\}/.exec(answer)![0])).toMatchObject({ filename: 'screen-recording.mp4', size: 300_000 })
    // The call waited for it: all of it had been sent when the call was answered.
    expect(call).toMatchObject({ left: 0 })
    expect(upload.sent()).toBe(300_000)
  } finally {
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
}, 90_000)

test('a body sent to a sign-in route by nobody the hub knows does not hold a restart', async () => {
  const t = await startTestHub()
  try {
    const config = { ...t.config, port: t.hub.port }
    const head = `POST /client/auth/app/register HTTP/1.1\r\nHost: 127.0.0.1:${t.hub.port}\r\nTailscale-User-Login: ${LOGIN}\r\nContent-Type: application/json\r\n`
    const dribble = await slowBody(t.hub.port, head, 50_000, 120_000)
    await waitFor(() => (t.hub.twin as unknown as { server: { requests: { active: number } } }).server.requests.active === 1 && dribble.sent() > 0)
    expect(await lastCall(t.paths, config)).toMatchObject({ left: 0 })
    expect(dribble.sent()).toBeLessThan(50_000)
    dribble.end()
    await t.hub.stop()
  } finally {
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
}, 90_000)

test('somebody in a call and an upload that goes on: both share the one time, and who asks hears of the call', async () => {
  const t = await startTestHub()
  try {
    vi.spyOn(t.hub.voice, 'holding').mockReturnValue(2)
    const given: number[] = []
    vi.spyOn(t.hub.twin, 'uploadsDone').mockImplementation(async (ms = 0) => { given.push(ms); await sleep(ms); return 1 })
    const started = performance.now()
    expect(await t.hub.lastCall(1000, true)).toMatchObject({ calls: 2, left: 1 })
    expect(given[0]).toBeLessThan(500)
    expect(performance.now() - started).toBeLessThan(1900)
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
})

test('with no upload in flight the last call costs nothing, and a hub that is not there is no error', async () => {
  const t = await startTestHub()
  try {
    const config = { ...t.config, port: t.hub.port }
    const call = await lastCall(t.paths, config)
    expect(call).toMatchObject({ left: 0 })
    expect(call!.waited_ms).toBeLessThan(10_000)
    await t.hub.stop()
    expect(await lastCall(t.paths, config)).toBeNull()
  } finally {
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
})
