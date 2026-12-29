// A phone that loses its network, or a bot that is stopped, can take its connection away between the request for a live line
// and the hub's answer to it. From then on no listener of node's is on that connection: without one of ours its end was an
// error that nobody took, which ends a program (seen once in a round of the tests as `read ECONNRESET`).

import type http from 'node:http'
import net from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TERMINAL_CLIENT_PATH, TERMINAL_RELAY_PATH } from '../src/terminal.ts'
import { RELAY_PATH } from '../src/workspace-relay.ts'
import { startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub() })
afterAll(() => t.cleanup())

const server = () => (t.hub.twin as unknown as { server: { httpServer: http.Server } }).server.httpServer

test.each(['/gateway', '/client/events', '/client/voice', TERMINAL_CLIENT_PATH, TERMINAL_RELAY_PATH, RELAY_PATH, '/nowhere'])('a line that is cut before the hub took it ends quietly: %s', async (path) => {
  const taken: net.Socket[] = []
  const take = (_req: http.IncomingMessage, socket: net.Socket) => void taken.push(socket)
  server().prependListener('upgrade', take)
  const nobodys: Error[] = []
  const note = (error: Error) => void nobodys.push(error)
  process.on('uncaughtException', note)
  try {
    const client = net.connect(t.hub.port, '127.0.0.1').on('error', () => {})
    client.write(`GET ${path} HTTP/1.1\r\nHost: localhost:${t.hub.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)
    await waitFor(() => taken.length === 1)
    client.resetAndDestroy()
    await waitFor(() => taken[0]!.destroyed)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(nobodys).toEqual([])
  } finally {
    process.off('uncaughtException', note)
    server().off('upgrade', take)
  }
})
