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
const TIMEOUT_MS = 10_000
const LOOP_MS = 1000

export type DockTls = { key: string; cert: string; fingerprint: string }

// The hub's dock certificate, made on first use. Only its fingerprint is ever told to the other hub.
export async function ensureDockTls(root: string): Promise<DockTls> {
  const key = path.join(root, 'dock-tls.key')
  const cert = path.join(root, 'dock-tls.crt')
  if (!fs.existsSync(key) || !fs.existsSync(cert)) {
    await promisify(execFile)(tool('openssl'), [
      'req', '-x509', '-new', '-nodes',
      '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-pkeyopt', 'ec_param_enc:named_curve',
      '-keyout', key, '-out', cert, '-days', '3650', '-sha256',
      '-subj', `/CN=Vocorum dock ${crypto.randomBytes(4).toString('hex')}`,
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature',
      '-addext', 'extendedKeyUsage=serverAuth,clientAuth',
    ], { timeout: 30_000, windowsHide: true })
    await fs.promises.chmod(key, 0o600)
  }
  const pem = { key: fs.readFileSync(key, 'utf8'), cert: fs.readFileSync(cert, 'utf8') }
  return { ...pem, fingerprint: new crypto.X509Certificate(pem.cert).fingerprint256 }
}

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class DockListener {
  private server: https.Server | null = null
  private timer: NodeJS.Timeout | null = null
  private passing: Promise<void> | null = null
  port = 0

  constructor(private readonly dock: DockStore, private readonly identity: DockTls) {}

  async listen(host = '127.0.0.1', port = 0) {
    if (!LOOPBACK.has(host)) throw new Error(`The dock listener binds loopback only until a port is agreed (got "${host}")`)
    const server = https.createServer({ key: this.identity.key, cert: this.identity.cert, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, (req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        const status = error instanceof HttpError || error instanceof DockError ? error.status : 500
        if (status === 500) console.warn(`vocorum: dock request failed (${String((error as Error).message)})`)
        sendJson(res, status, { error: status === 500 ? 'Failed' : (error as Error).message })
      })
    })
    server.maxConnections = MAX_CONNECTIONS
    server.headersTimeout = TIMEOUT_MS
    server.requestTimeout = TIMEOUT_MS
    server.maxHeadersCount = 20
    server.on('upgrade', (_req, socket) => socket.destroy())
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => resolve())
    })
    this.server = server
    this.port = (server.address() as { port: number }).port
    this.timer = setInterval(() => this.kick(), LOOP_MS)
    this.timer.unref()
  }

  async close() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.passing
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server?.closeAllConnections()
    this.server = null
  }

  // From the other hub. The client certificate must be the one pinned for the dock the request names; a dock that
  // is unknown and one whose certificate does not match get the same answer.
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    const route = req.url === '/dock/v1/mail' ? 'mail' : req.url === '/dock/v1/commit' ? 'commit' : req.url === '/dock/v1/undock' ? 'undock' : null
    if (!route) throw new HttpError(404, 'Not found')
    const presented = (req.socket as tls.TLSSocket).getPeerCertificate()
    if (!presented || !presented.fingerprint256) throw new HttpError(401, 'A certificate is required')
    const body = await readJson<{ dock?: unknown; envelope?: Envelope }>(req, DOCK_PEER_LIMIT)
    const id = route === 'undock' ? body.dock : body.envelope?.dock
    if (typeof id !== 'string') throw new HttpError(400, 'Bad request')
    const peer = await this.dock.peer(id)
    if (!peer) {
      if (await this.dock.isUndocked(id)) throw new HttpError(410, 'Undocked')
      throw new HttpError(404, 'No such dock')
    }
    if (!same(peer.ca, presented.fingerprint256)) throw new HttpError(404, 'No such dock')
    if (route === 'undock') {
      await this.dock.undock(id)
      return sendJson(res, 200, { ok: true })
    }
    const envelope = body.envelope!
    const isChange = envelope.kind === 'commit' || envelope.kind === 'welcome'
    if (isChange !== (route === 'commit')) throw new HttpError(400, 'Wrong route for this kind')
    sendJson(res, 200, isChange ? await this.dock.submit(id, envelope, 'peer') : await this.dock.deliver(id, envelope))
  }

  // Pass what waits for the other hubs now (also called after a device sent something). One pass at a time.
  kick() {
    if (this.passing || !this.server) return
    this.passing = this.pass().catch((error: unknown) => console.warn(`vocorum: dock outbox (${String((error as Error).message)})`)).finally(() => {
      this.passing = null
    })
  }

  private async pass() {
    for (;;) {
      const due = await this.dock.dueForPeer()
      if (due.length === 0) return
      await Promise.all(due.map(async (item) => {
        const peer = await this.dock.peer(item.dock)
        if (!peer) return void (await this.dock.peerFailed(item.dock, item.nonce))
        const route = item.envelope.kind === 'commit' || item.envelope.kind === 'welcome' ? 'commit' : 'mail'
        const status = await this.post(peer, `/dock/v1/${route}`, { envelope: item.envelope }).then((s) => s, () => undefined)
        if (status !== undefined && status >= 200 && status < 300) await this.dock.sentToPeer(item.dock, item.nonce)
        else await this.dock.peerFailed(item.dock, item.nonce, status)
      }))
    }
  }

  // The other hub's certificate is checked against the pin before a byte of the request goes out.
  private async post(peer: { address: string; ca: string }, pathname: string, value: unknown): Promise<number> {
    const at = peer.address.lastIndexOf(':')
    const host = peer.address.slice(0, at).replace(/^\[|\]$/g, '')
    const port = Number(peer.address.slice(at + 1))
    if (!host || !Number.isInteger(port)) throw new Error('Bad peer address')
    const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const s = tls.connect({ host, port, key: this.identity.key, cert: this.identity.cert, rejectUnauthorized: false, minVersion: 'TLSv1.3', timeout: TIMEOUT_MS })
      s.once('secureConnect', () => {
        const fp = s.getPeerCertificate().fingerprint256
        if (fp && same(fp, peer.ca)) resolve(s)
        else {
          s.destroy()
          reject(new Error('The other hub showed another certificate'))
        }
      })
      s.once('error', reject)
      s.once('timeout', () => s.destroy(new Error('Timed out')))
    })
    const body = Buffer.from(JSON.stringify(value))
    return new Promise<number>((resolve, reject) => {
      const req = http.request({ createConnection: () => socket, method: 'POST', path: pathname, host, headers: { 'content-type': 'application/json', 'content-length': body.length }, timeout: TIMEOUT_MS }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      })
      req.on('error', reject)
      req.on('timeout', () => req.destroy(new Error('Timed out')))
      req.end(body)
    }).finally(() => socket.destroy())
  }
}
