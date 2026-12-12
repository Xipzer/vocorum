// A device or bot in use stays on one connection to the hub. The hub keeps a connection with
// nothing on it for its caller's next request, for longer than the caller keeps it itself, so a
// request does not pay again for the TLS handshake the one before it paid. A stop does not wait
// for those connections.

import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub } from './helpers.ts'

const NAME = 'hub.home.arpa'
// The listener's loopback front needs a private address other than 127.0.0.1, which macOS does
// not have on its loopback: there only the private address itself is measured.
const linux = process.platform === 'linux'
const PRIVATE = linux ? '127.0.0.2' : '127.0.0.1'
const WAYS_IN: Record<string, string> = { 'private address': PRIVATE, ...(linux && { 'loopback front': '127.0.0.1' }) }
// Measured on a hub in use: an app's commonest request (its read of a thread's live run) comes
// every 6.3 s (median), and the apps keep a connection for 30 s before they let it go.
const BETWEEN_READS_MS = 6_300
const APP_KEEPS_S = 30

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let ca: Buffer
let stopped = false
// The address each TLS connection the listener accepted came in on.
let accepted: string[] = []
const connections = () => Object.fromEntries(Object.entries(WAYS_IN).map(([way, address]) => [way, accepted.filter((a) => a === address).length]))

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: PRIVATE, port: 0, httpPort: null, names: [NAME], allowedCidrs: [`${PRIVATE}/32`] } })
  // The front takes the number the private address got (port 0), on 127.0.0.1. In a full run
  // another test's hub can hold it there; this test then starts another hub for a free one.
  const log = console.error
  for (let attempt = 0; ; attempt++) {
    let taken = false
    console.error = (...args: unknown[]) => (String(args[0]).includes('is taken') ? void (taken = true) : log(...args))
    hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
    try {
      await hub.start()
    } finally {
      console.error = log
    }
    if (!taken || attempt === 4) break
    await hub.stop()
  }
  ca = fs.readFileSync(hub.privateListener!.files.caCert)
  // The listener's TLS server is its first: counted there, where the handshakes cost.
  hub.privateListener!['servers'][0]!.on('secureConnection', (socket: net.Socket) => accepted.push(socket.localAddress ?? ''))
}, 60_000)

afterAll(async () => {
  if (!stopped) await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

function ask(agent: https.Agent, address: string, pathname = '/client/auth/status') {
  const port = hub.privateListener!.port
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; socket: net.Socket }>((resolve, reject) => {
    const req = https.request({ agent, host: address, port, path: pathname, ca, servername: NAME, headers: { host: `${NAME}:${port}` }, ...(address === PRIVATE && { localAddress: PRIVATE }) }, (res) => {
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket: req.socket! }))
    })
    req.on('error', reject)
    req.end()
  })
}

// How long the hub says it keeps the connection (the Keep-Alive header), in seconds.
function keeps(headers: http.IncomingHttpHeaders) {
  return headers.connection === 'keep-alive' ? Number(/timeout=(\d+)/.exec(String(headers['keep-alive']))?.[1] ?? 0) : 0
}

test('an app in use stays on one connection: twenty requests in a row, then one after the pause between its reads', async () => {
  accepted = []
  const routes = ['/client/auth/status', '/client/state', '/api/v10/gateway/bot', '/setup/ok.svg']
  await Promise.all(Object.values(WAYS_IN).map(async (address) => {
    const agent = new https.Agent({ keepAlive: true })
    try {
      for (let i = 0; i < 20; i++) expect((await ask(agent, address, routes[i % routes.length])).status).toBeLessThan(500)
      await sleep(BETWEEN_READS_MS)
      expect((await ask(agent, address)).status).toBe(200)
    } finally {
      agent.destroy()
    }
  }))
  // Twenty-one requests each way in, one TLS handshake each.
  expect(connections()).toEqual(Object.fromEntries(Object.keys(WAYS_IN).map((way) => [way, 1])))
})

test('the hub says how long it keeps a connection, and that is longer than the apps keep theirs', async () => {
  const said: Record<string, number> = {}
  for (const [way, address] of Object.entries(WAYS_IN)) {
    const agent = new https.Agent({ keepAlive: true })
    said[way] = keeps((await ask(agent, address)).headers)
    agent.destroy()
  }
  // Bots on the hub's own computer use the plain listener: a bot keeps a connection as long as this says.
  const agent = new http.Agent({ keepAlive: true })
  said['plain listener'] = keeps(await new Promise<http.IncomingHttpHeaders>((resolve, reject) => http.get(`${hub.localUrl}/client/auth/status`, { agent }, (res) => (res.resume(), resolve(res.headers))).on('error', reject)))
  agent.destroy()
  for (const [way, seconds] of Object.entries(said)) expect(seconds, way).toBeGreaterThan(APP_KEEPS_S)
})

test('a stop does not wait for kept connections: with nothing in flight they are closed at once', async () => {
  const agents = Object.values(WAYS_IN).map(() => new https.Agent({ keepAlive: true }))
  const kept = await Promise.all(Object.values(WAYS_IN).map(async (address, i) => (await ask(agents[i]!, address)).socket))
  expect(kept.map((socket) => socket.destroyed)).toEqual(kept.map(() => false))
  const closed = Promise.all(kept.map((socket) => new Promise((resolve) => socket.once('close', resolve))))
  const started = performance.now()
  // The doors, as a stop closes them first, with two seconds for requests in flight: there are
  // none, so none of that time is taken.
  await hub.privateListener!.pause(2_000)
  await closed
  expect(performance.now() - started).toBeLessThan(1_500)
  await hub.stop()
  stopped = true
  for (const agent of agents) agent.destroy()
})
