// The hub half of the Workspace site relay (docs/workspace-items.md, "The relay"). A machine's hub
// bot opens a second socket, GET /hub/workspace/relay with its credential, when the hub asks with
// the gateway dispatch SITE_RELAY {} (the gateway itself is rate limited by discord.js, so page
// loads never go over it). Over that socket each request to a site is a stream:
//   hub -> bot  SITE_OPEN {stream, port, method, path, headers}   or SITE_UPGRADE (a WebSocket)
//   bot -> hub  SITE_HEAD {stream, status, headers}
//   both        body bytes as binary frames: 4 bytes stream id (uint32 big-endian), then the bytes
//   both        SITE_END {stream, error?}: no more bytes; error "refused" when nothing listens
// Control frames are JSON text {t, d}. Stream ids are the hub's, odd, per connection.

import type http from 'node:http'
import { PassThrough, type Duplex, type Readable } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { keepPulse } from 'discord-digital-twin/src/pulse'
import type { Hub } from './hub.ts'
import { ofSite, type SiteRelay, type SiteRequest, type SiteResponse } from './workspace-sites.ts'

export const RELAY_PATH = '/hub/workspace/relay'
export const RELAY_DISPATCH = 'SITE_RELAY'
// How long a machine has to open its socket once asked.
const CONNECT_MS = 10_000

type Stream = {
  head: (frame: { status: number; headers: Record<string, string | string[]> }) => void
  data: (chunk: Buffer) => void
  end: (error?: string) => void
}

type Link = { ws: WebSocket; next: number; streams: Map<number, Stream> }

export class WorkspaceRelay implements SiteRelay {
  private links = new Map<string, Link>()
  private waiting = new Map<string, Array<() => void>>()
  private server = new WebSocketServer({ noServer: true, maxPayload: 0 })

  constructor(private readonly hub: Hub) {}

  // GET /hub/workspace/relay from a machine's bot. A newer socket replaces an older one.
  upgradeBot(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const machine = this.hub.botMachine(req.headers.authorization)?.toLowerCase()
    if (!machine) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    this.server.handleUpgrade(req, socket, head, (ws) => {
      this.links.get(machine)?.ws.close(4000, 'replaced')
      const link: Link = { ws, next: 1, streams: new Map() }
      this.links.set(machine, link)
      // A bot whose connection drops (reset, network) is a closed link, never an error the hub dies of.
      ws.on('error', () => ws.terminate())
      keepPulse(ws)
      ws.on('message', (raw, binary) => this.frame(link, raw as Buffer, binary))
      ws.on('close', () => {
        if (this.links.get(machine) === link) this.links.delete(machine)
        for (const stream of link.streams.values()) stream.end('offline')
        link.streams.clear()
      })
      for (const done of this.waiting.get(machine) ?? []) done()
      this.waiting.delete(machine)
    })
  }

  private frame(link: Link, raw: Buffer, binary: boolean) {
    if (binary) {
      if (raw.length < 4) return
      link.streams.get(raw.readUInt32BE(0))?.data(raw.subarray(4))
      return
    }
    let message: { t?: unknown; d?: Record<string, unknown> }
    try {
      message = JSON.parse(raw.toString('utf8'))
    } catch {
      return
    }
    const id = Number(message.d?.['stream'])
    const stream = link.streams.get(id)
    if (!stream) return
    if (message.t === 'SITE_HEAD') {
      const status = Number(message.d?.['status'])
      const headers = message.d?.['headers']
      stream.head({ status: Number.isInteger(status) && status >= 100 && status < 600 ? status : 502, headers: headers && typeof headers === 'object' ? (headers as Record<string, string | string[]>) : {} })
    } else if (message.t === 'SITE_END') {
      link.streams.delete(id)
      stream.end(typeof message.d?.['error'] === 'string' ? (message.d['error'] as string) : undefined)
    }
  }

  // The machine's socket, asking its bot to open one when there is none.
  private async link(machine: string): Promise<Link | null> {
    const key = machine.toLowerCase()
    const open = this.links.get(key)
    if (open) return open
    const tokens = this.hub.queues.tokensOf(key, this.hub.botTokens)
    let asked = 0
    for (const token of tokens) asked += this.hub.twin.sendToGatewayToken(token, RELAY_DISPATCH, {})
    if (asked === 0) return null
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CONNECT_MS)
      const list = this.waiting.get(key) ?? []
      list.push(() => (clearTimeout(timer), resolve()))
      this.waiting.set(key, list)
    })
    return this.links.get(key) ?? null
  }

  private start(link: Link, t: 'SITE_OPEN' | 'SITE_UPGRADE', port: number, request: SiteRequest, stream: Stream) {
    const id = link.next
    link.next += 2
    link.streams.set(id, stream)
    link.ws.send(JSON.stringify({ t, d: { stream: id, port, method: request.method, path: request.path, headers: request.headers, ...(request.inject && { inject: request.inject }) } }))
    return {
      id,
      data: (chunk: Buffer) => {
        if (link.ws.readyState !== link.ws.OPEN) return
        const frame = Buffer.allocUnsafe(4 + chunk.length)
        frame.writeUInt32BE(id, 0)
        chunk.copy(frame, 4)
        link.ws.send(frame)
      },
      /** `error`: nobody waits for the answer any more, and the bot stops. Without it only what is sent up is whole. */
      end: (error?: string) => {
        if (link.ws.readyState === link.ws.OPEN) link.ws.send(JSON.stringify({ t: 'SITE_END', d: { stream: id, ...(error && { error }) } }))
      },
      forget: () => link.streams.delete(id),
    }
  }

  async request(machine: string, port: number, request: SiteRequest, body: Readable): Promise<SiteResponse | 'refused' | 'offline'> {
    const link = await this.link(machine)
    if (!link) return 'offline'
    return new Promise((resolve) => {
      const out = new PassThrough()
      let answered = false
      const sending = this.start(link, 'SITE_OPEN', port, request, {
        head: ({ status, headers }) => {
          answered = true
          resolve({ status, headers, body: out })
        },
        data: (chunk) => out.write(chunk),
        end: (error) => {
          if (!answered) return resolve(error === 'refused' ? 'refused' : 'offline')
          if (error) out.destroy(new Error(error))
          else out.end()
        },
      })
      body.on('data', (chunk: Buffer) => sending.data(chunk))
      body.on('end', () => sending.end())
      body.on('error', () => {
        sending.end('gone')
        sending.forget()
      })
      // The browser went away before the end: the bot stops too.
      out.on('close', () => {
        if (!out.writableFinished) {
          sending.end('gone')
          sending.forget()
        }
      })
    })
  }

  async upgrade(machine: string, port: number, request: SiteRequest, socket: Duplex, head: Buffer): Promise<'ok' | 'refused' | 'offline'> {
    const link = await this.link(machine)
    if (!link) return 'offline'
    return new Promise((resolve) => {
      let open = false
      const sending = this.start(link, 'SITE_UPGRADE', port, request, {
        head: ({ status, headers }) => {
          if (status !== 101) return resolve('refused')
          open = true
          const lines = Object.entries(ofSite(headers)).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((v) => `${name}: ${v}`))
          socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`)
          if (head.length) sending.data(head)
          socket.on('data', (chunk: Buffer) => sending.data(chunk))
          // The browser's socket reset: it closes like any other end.
          socket.on('error', () => socket.destroy())
          socket.on('close', () => {
            sending.end()
            sending.forget()
          })
          resolve('ok')
        },
        data: (chunk) => socket.write(chunk),
        end: (error) => {
          if (!open) return resolve(error === 'refused' ? 'refused' : 'offline')
          socket.end()
        },
      })
    })
  }

  close() {
    for (const link of this.links.values()) link.ws.close(1001, 'hub stopping')
    this.links.clear()
    this.server.close()
  }
}
