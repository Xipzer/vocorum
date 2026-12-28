// The way in of a hub that is a device of its own in Tailscale (own-way.ts): its program hands on what comes to it, over a
// door that only it knows, and says first who it is. From there a connection is one of the private listener's like any other:
// `req.socket` has the address of the device, and `peerOf` the account.

import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { TLSSocket } from 'node:tls'
import { WINDOWS } from './platform.ts'

/** `login`: null where Tailscale did not say. */
export type OwnPeer = { address: string; port: number; to: string; login: string | null }

const PEER = Symbol('the device behind the own way')
// A Mac takes 104 bytes with the end, Linux 108.
const DOOR = 'door-', LONGEST = 104
const FIRST_LINE_MS = 2000, FIRST_LINE = 4096, WAITING = 64

/** Who is behind a request that came in here; null: it came in elsewhere. */
export const peerOf = (socket: unknown): OwnPeer | null => (socket as { [PEER]?: OwnPeer } | null | undefined)?.[PEER] ?? null

function mark(socket: net.Socket, peer: OwnPeer) {
  const is = (value: unknown) => ({ value, configurable: true })
  Object.defineProperties(socket, { [PEER]: is(peer), remoteAddress: is(peer.address), remotePort: is(peer.port), localAddress: is(peer.to) })
}

/** A TLS server that takes connections from this door too. Its requests see the socket inside TLS, which knows nothing of the one
 *  it lies in: it is told here. One of which nobody can say where it is from is closed. */
export function carriesPeers(server: net.Server) {
  server.prependListener('secureConnection', (socket: TLSSocket & { _parent?: net.Socket }) => {
    const peer = peerOf(socket._parent)
    if (peer) mark(socket, peer)
    else if (!socket.remoteAddress) socket.destroy()
  })
}

export class OwnDoor {
  readonly secret = crypto.randomBytes(32).toString('hex')
  private readonly dir: string | null
  readonly at: string
  private readonly server = net.createServer((socket) => this.knock(socket))
  private readonly to = new Map<number, net.Server>()
  private waiting = 0

  /** `within`: the hub's own folder for it, open to this user alone. The door has a folder there with a name nobody knows before; a pipe has none.
   *  Not among the temporary files, which a system clears out after days: nobody could come in any more. Only where the path would be
   *  longer than a system takes for a socket. */
  constructor(within: string) {
    if (!WINDOWS) for (const old of fs.readdirSync(within)) if (old.startsWith(DOOR)) fs.rmSync(path.join(within, old), { recursive: true, force: true })
    const fits = Buffer.byteLength(path.join(within, `${DOOR}XXXXXX`, 'door')) < LONGEST
    this.dir = WINDOWS ? null : fs.mkdtempSync(path.join(fits ? within : os.tmpdir(), DOOR))
    this.at = this.dir ? path.join(this.dir, 'door') : `\\\\.\\pipe\\vocorum-${crypto.randomBytes(16).toString('hex')}`
  }

  async open() {
    await new Promise<void>((done, failed) => this.server.once('error', failed).listen(this.at, done))
    this.server.on('error', (error) => console.error('[own way] the door:', error.message))
  }

  /** What comes to `port` is this server's. */
  give(port: number, server: net.Server) { this.to.set(port, server) }
  take(port: number) { this.to.delete(port) }

  close() {
    this.to.clear()
    this.server.close()
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true })
  }

  private knock(socket: net.Socket) {
    socket.on('error', () => {})
    if (this.waiting >= WAITING) return void socket.destroy()
    this.waiting++
    let said = Buffer.alloc(0)
    const over = () => {
      clearTimeout(late)
      this.waiting--
      socket.off('data', hear).off('close', over)
    }
    const no = () => { over(); socket.destroy() }
    const late = setTimeout(no, FIRST_LINE_MS)
    const hear = (part: Buffer) => {
      said = Buffer.concat([said, part])
      const end = said.indexOf(10)
      if (end < 0) return said.length > FIRST_LINE ? no() : undefined
      const found = this.read(said.subarray(0, end)), server = found && this.to.get(found.port)
      // The program waits for its yes before it sends more.
      if (!server || end !== said.length - 1) return no()
      over()
      mark(socket, found.peer)
      socket.write('+')
      server.emit('connection', socket)
    }
    socket.on('data', hear).on('close', over)
  }

  private read(line: Buffer): { port: number; peer: OwnPeer } | null {
    let said: Record<string, unknown>
    try { said = JSON.parse(line.toString('utf8')) as Record<string, unknown> } catch { return null }
    const secret = Buffer.from(String(said?.['secret'] ?? '')), ours = Buffer.from(this.secret)
    if (secret.length !== ours.length || !crypto.timingSafeEqual(secret, ours)) return null
    const from = endOf(said['from']), to = endOf(said['to'])
    if (!from || !to || typeof said['port'] !== 'number') return null
    return { port: said['port'], peer: { address: from.address, port: from.port, to: to.address, login: typeof said['login'] === 'string' && said['login'] ? said['login'] : null } }
  }
}

// "100.64.0.2:51000", "[fd7a::2]:51000"
function endOf(said: unknown): { address: string; port: number } | null {
  const m = /^\[?([0-9a-fA-F:.]+?)\]?:(\d{1,5})$/.exec(String(said))
  return m && net.isIP(m[1]!) ? { address: m[1]!, port: Number(m[2]) } : null
}
