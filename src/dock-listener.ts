// Dock between two hubs (dock-protocol.md section 8, Hub point 2): a small HTTPS listener of its own, apart from the
// hub's port and PrivateListener, and the loop that passes this hub's outbox to the other hub.
//
// Each hub has a dock certificate of its own (dock-tls.crt, self-signed, P-256), made once and kept with the hub's
// files, so it goes into backups like the CA. The other hub pins its SHA-256 fingerprint (`docks.peer_ca`) and checks
// it both ways: as the server's certificate when this hub sends, as the client's certificate when it receives. TLS
// 1.3 only. Loopback only until Xipz says yes to a port. Invites and `hello` are not here yet.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { HttpError } from './auth.ts'
import { DockError, type DockStore, type Envelope } from './dock.ts'
import { readJson, sendJson } from './http.ts'
import { tool } from './platform.ts'

// One envelope of at most 64 KB padded, as base64, with its header (section 8, Limits).
export const DOCK_PEER_LIMIT = 96 * 1024
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])
const MAX_CONNECTIONS = 8
// One deadline over a whole exchange with the other hub, connection to answer: one that drips or stops half-way is
// cut, so neither the line nor a stop of this hub can wait on it (Hub, 22 Dec).
const TIMEOUT_MS = 10_000
const ANSWER_LIMIT = 4096
const LOOP_MS = 1000

export type DockTls = { key: string; cert: string; fingerprint: string }

// The hub's dock certificate, made on first use. Only its fingerprint is ever told to the other hub.
export async function ensureDockTls(root: string): Promise<DockTls> {
  const key = path.join(root, 'dock-tls.key')
  const cert = path.join(root, 'dock-tls.crt')
  if (!fs.existsSync(key) || !fs.existsSync(cert)) {
    // Made under other names and renamed, key last-but-one and certificate last, the key 0600 from its first byte: a
    // stop half-way leaves no new identity that the other hub would refuse beside an old one it pins.
    const tag = `.new-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    const [newKey, newCert] = [key + tag, cert + tag]
    fs.closeSync(fs.openSync(newKey, 'wx', 0o600))
    await promisify(execFile)(tool('openssl'), [
      'req', '-x509', '-new', '-nodes',
      '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-pkeyopt', 'ec_param_enc:named_curve',
      '-keyout', newKey, '-out', newCert, '-days', '3650', '-sha256',
      '-subj', `/CN=Vocorum dock ${crypto.randomBytes(4).toString('hex')}`,
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature',
      '-addext', 'extendedKeyUsage=serverAuth,clientAuth',
    ], { timeout: 30_000, windowsHide: true }).catch((error: unknown) => {
      for (const f of [newKey, newCert]) fs.rmSync(f, { force: true })
      throw error
    })
    await fs.promises.chmod(newKey, 0o600)
    await fs.promises.rename(newKey, key)
    await fs.promises.rename(newCert, cert)
  }
  const pem = { key: fs.readFileSync(key, 'utf8'), cert: fs.readFileSync(cert, 'utf8') }
  return { ...pem, fingerprint: new crypto.X509Certificate(pem.cert).fingerprint256 }
}

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class DockListener {
  private server: https.Server | null = null
  private timer: NodeJS.Timeout | null = null
  private passing: Promise<void> | null = null
  private closing = false
  // Every connection, both ways, so a stop cuts them at once, also those that never finished their handshake.
  private readonly sockets = new Set<import('node:net').Socket>()
  port = 0

  constructor(private readonly dock: DockStore, private readonly identity: DockTls) {}

  async listen(host = '127.0.0.1', port = 0) {
    if (!LOOPBACK.has(host)) throw new Error(`The dock listener binds loopback only until a port is agreed (got "${host}")`)
    const server = https.createServer({ key: this.identity.key, cert: this.identity.cert, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3', handshakeTimeout: TIMEOUT_MS, connectionsCheckingInterval: 1000 }, (req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        const status = error instanceof HttpError || error instanceof DockError ? error.status : 500
        if (status === 500) console.warn(`vocorum: dock request failed (${String((error as Error).message)})`)
        // The body may be unread: the connection closes rather than waiting for it.
        sendJson(res, status, { error: status === 500 ? 'Failed' : (error as Error).message }, { connection: 'close' })
      })
    })
    server.maxConnections = MAX_CONNECTIONS
    server.headersTimeout = TIMEOUT_MS
    server.requestTimeout = TIMEOUT_MS
    server.maxHeadersCount = 20
    server.on('upgrade', (_req, socket) => socket.destroy())
    server.on('connection', (socket: import('node:net').Socket) => this.hold(socket))
    // Whoever shows no certificate gets nothing and holds no place.
    server.on('secureConnection', (socket: tls.TLSSocket) => {
      if (!socket.getPeerCertificate()?.fingerprint256) socket.destroy()
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => resolve())
    })
    this.server = server
    this.port = (server.address() as { port: number }).port
    this.timer = setInterval(() => this.kick(), LOOP_MS)
    this.timer.unref()
  }

  private hold(socket: import('node:net').Socket) {
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
  }

  async close() {
    this.closing = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const closed = new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    for (const socket of this.sockets) socket.destroy()
    await Promise.all([this.passing, closed])
    this.server = null
  }

  // From the other hub. The client certificate must be the one pinned for the dock the request names; a dock that
  // is unknown and one whose certificate does not match get the same answer.
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    // The dock in the path (Reviewer, 22 Dec): an unknown or undocked dock and a wrong certificate are answered before
    // a byte of the body is read, so a stranger costs nothing.
    const parts = /^\/dock\/v1\/([A-Za-z0-9_-]{1,64})\/(mail|commit|undock)$/.exec(req.url ?? '')
    if (!parts) throw new HttpError(404, 'Not found')
    const [, id, route] = parts as unknown as [string, string, 'mail' | 'commit' | 'undock']
    const presented = (req.socket as tls.TLSSocket).getPeerCertificate()
    if (!presented || !presented.fingerprint256) throw new HttpError(401, 'A certificate is required')
    const peer = await this.dock.peer(id)
    if (!peer) {
      if (await this.dock.isUndocked(id)) throw new HttpError(410, 'Undocked')
      throw new HttpError(404, 'No such dock')
    }
    if (!same(peer.ca, presented.fingerprint256)) throw new HttpError(404, 'No such dock')
    const body = await readJson<{ envelope?: Envelope }>(req, DOCK_PEER_LIMIT)
    if (route === 'undock') {
      await this.dock.undock(id)
      return sendJson(res, 200, { ok: true })
    }
    const envelope = body.envelope
    // The envelope names the same dock as the path; DockStore checks it again.
    if (!envelope || typeof envelope !== 'object' || envelope.dock !== id) throw new HttpError(400, 'Bad envelope')
    const isChange = envelope.kind === 'commit' || envelope.kind === 'welcome'
    if (isChange !== (route === 'commit')) throw new HttpError(400, 'Wrong route for this kind')
    sendJson(res, 200, isChange ? await this.dock.submit(id, envelope, 'peer') : await this.dock.deliver(id, envelope))
  }

  // Pass what waits for the other hubs now (also called after a device sent something). One pass at a time.
  kick() {
    if (this.passing || !this.server || this.closing) return
    this.passing = this.pass().catch((error: unknown) => console.warn(`vocorum: dock outbox (${String((error as Error).message)})`)).finally(() => {
      this.passing = null
    })
  }

  private async pass() {
    while (!this.closing) {
      const due = await this.dock.dueForPeer()
      if (due.length === 0) return
      await Promise.all(due.map(async (item) => {
        const peer = await this.dock.peer(item.dock)
        if (!peer) return void (await this.dock.peerFailed(item.dock, item.nonce))
        const route = item.envelope.kind === 'commit' || item.envelope.kind === 'welcome' ? 'commit' : 'mail'
        const status = await this.post(peer, `/dock/v1/${encodeURIComponent(item.dock)}/${route}`, { envelope: item.envelope }).then((s) => s, () => undefined)
        // Cut by this hub's own stop: not the other hub's fault, and tried again at once after the start.
        if (this.closing && status === undefined) return
        if (status !== undefined && status >= 200 && status < 300) await this.dock.sentToPeer(item.dock, item.nonce)
        else await this.dock.peerFailed(item.dock, item.nonce, status)
      }))
    }
  }

  // The other hub's certificate is checked against the pin before a byte of the request goes out. One deadline over
  // all of it; the answer is read up to a few KB and its status is what counts.
  private post(peer: { address: string; ca: string }, pathname: string, value: unknown): Promise<number> {
    const at = peer.address.lastIndexOf(':')
    const host = peer.address.slice(0, at).replace(/^\[|\]$/g, '')
    const port = Number(peer.address.slice(at + 1))
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return Promise.reject(new Error('Bad peer address'))
    const body = Buffer.from(JSON.stringify(value))
    return new Promise<number>((resolve, reject) => {
      let done = false
      const socket = tls.connect({ host, port, key: this.identity.key, cert: this.identity.cert, rejectUnauthorized: false, minVersion: 'TLSv1.3' })
      this.hold(socket)
      const finish = (error: Error | null, status?: number) => {
        if (done) return
        done = true
        clearTimeout(deadline)
        socket.destroy()
        if (error) reject(error)
        else resolve(status!)
      }
      const deadline = setTimeout(() => finish(new Error('Timed out')), TIMEOUT_MS)
      socket.once('error', (error) => finish(error))
      socket.once('close', () => finish(new Error('Closed')))
      socket.once('secureConnect', () => {
        const fp = socket.getPeerCertificate().fingerprint256
        if (!fp || !same(fp, peer.ca)) return finish(new Error('The other hub showed another certificate'))
        const req = http.request({ createConnection: () => socket, method: 'POST', path: pathname, host, headers: { 'content-type': 'application/json', 'content-length': body.length } }, (res) => {
          let read = 0
          res.on('data', (chunk: Buffer) => {
            read += chunk.length
            if (read > ANSWER_LIMIT) finish(new Error('Answer too long'))
          })
          res.once('end', () => finish(null, res.statusCode ?? 0))
          res.once('error', (error) => finish(error))
        })
        req.once('error', (error) => finish(error))
        req.end(body)
      })
    })
  }
}
