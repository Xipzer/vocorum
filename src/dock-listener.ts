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
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { HttpError } from './auth.ts'
import { DockError, bodyHash, type DockStore, type Envelope } from './dock.ts'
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
const FIRST_PORTS = [20000, 29999] as const

// dockKey: the public half of the hub's Ed25519 dock signing key (section 3), raw 32 bytes as base64 without padding,
// as the crate reads it. sign: an Ed25519 signature with it, in the same encoding.
export type DockTls = { key: string; cert: string; fingerprint: string; dockKey: string; sign: (text: string) => string }

const b64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '')
export const isDockKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9+/]{43}$/.test(value) && Buffer.from(value, 'base64').length === 32

// The hub's dock signing key, made on first use like the certificate: under another name, 0600 from its first byte.
function ensureDockSigning(root: string) {
  const file = path.join(root, 'dock-sign.key')
  if (!fs.existsSync(file)) {
    const fresh = `${file}.new-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    const fd = fs.openSync(fresh, 'wx', 0o600)
    try {
      fs.writeSync(fd, crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(fresh, file)
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(file))
  const dockKey = b64(Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x!, 'base64url'))
  return { dockKey, sign: (text: string) => b64(crypto.sign(null, Buffer.from(text, 'utf8'), privateKey)) }
}

// The statement a hub signs once its person confirmed a change with a passkey (3.2), exactly as the crate's
// Confirmation::statement: the label, then each part as |<UTF-8 length>:<part>, device ids sorted.
export function confirmStatement(dock: string, repair: number, epoch: number, commitHash: string, action: string, devices: string[]) {
  const parts = [dock, String(repair), String(epoch), commitHash, action, ...[...devices].sort()]
  return 'vocorum-dock-confirm-v1' + parts.map((p) => `|${Buffer.byteLength(p, 'utf8')}:${p}`).join('')
}

// Node writes a fingerprint as 32 hex pairs with colons; a link carries it as base64url.
export const fingerprintForLink = (fp: string) => Buffer.from(fp.replace(/:/g, ''), 'hex').toString('base64url')
const fingerprintFromLink = (text: string) => {
  const raw = Buffer.from(text, 'base64url')
  if (raw.length !== 32 || raw.toString('base64url') !== text) return null
  return raw.toString('hex').toUpperCase().match(/../g)!.join(':')
}

// host:port as kept for the other hub and connected to; at most 255 characters, an IPv6 host in brackets.
export function parseAddress(address: unknown): { host: string; port: number } | null {
  if (typeof address !== 'string' || address.length === 0 || address.length > 255) return null
  const at = address.lastIndexOf(':')
  if (at <= 0) return null
  const raw = address.slice(0, at)
  const v6 = /^\[([0-9A-Fa-f:.]+)\]$/.exec(raw)
  // An allow-list (Reviewer): a name or IPv4 of letters, digits, dots and hyphens, or an IPv6 in brackets.
  if (!v6 && !/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?$/.test(raw)) return null
  const host = v6 ? v6[1]! : raw
  if (v6 && net.isIPv6(host) === false) return null
  const port = Number(address.slice(at + 1))
  if (!/^\d{1,5}$/.test(address.slice(at + 1)) || port <= 0 || port > 65535) return null
  return { host, port }
}

export type DockLink = { address: string; dock: string; fingerprint: string; token: string }

// vocorum-dock://<host>:<port>/1/<dock>#<fingerprint>.<token> (Hub, 22 Dec): read with new URL, never split at colons. A
// scheme that is not https, so no chat or link preview opens it.
export function makeLink(address: string, dock: string, fingerprint: string, token: string) {
  return `vocorum-dock://${address}/1/${dock}#${fingerprintForLink(fingerprint)}.${token}`
}

export function readLink(text: unknown): DockLink | null {
  if (typeof text !== 'string' || text.length > 1000) return null
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return null
  }
  const path = /^\/1\/([A-Za-z0-9_-]{16,64})$/.exec(url.pathname)
  const hash = /^#([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{32,64})$/.exec(url.hash)
  if (url.protocol !== 'vocorum-dock:' || !path || !hash || !url.port || url.username || url.password || url.search) return null
  // A self- id is the group of one person's own devices, never a friend's dock (Hub, 22 Dec).
  if (path[1]!.startsWith('self-')) return null
  const fingerprint = fingerprintFromLink(hash[1]!)
  const address = `${url.hostname}:${url.port}`
  if (!fingerprint || !parseAddress(address)) return null
  return { address, dock: path[1]!, fingerprint, token: hash[2]! }
}

// The hub's dock certificate, made on first use. Only its fingerprint is ever told to the other hub.
// mayMake: only a hub with no docks makes new keys. With docks, a key gone (a backup without it, a disk fault) is
// never replaced without a word: every other hub would refuse the new one as a stranger.
export async function ensureDockTls(root: string, mayMake = true): Promise<DockTls> {
  const key = path.join(root, 'dock-tls.key')
  const cert = path.join(root, 'dock-tls.crt')
  const missing = [key, cert, path.join(root, 'dock-sign.key')].filter((f) => !fs.existsSync(f))
  if (missing.length > 0 && !mayMake) throw new Error(`${missing.map((f) => path.basename(f)).join(' and ')} missing while docks exist; put back the hub's own file`)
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
  return { ...pem, fingerprint: new crypto.X509Certificate(pem.cert).fingerprint256, ...ensureDockSigning(root) }
}

const isLocal = (host: string) => LOOPBACK.has(host) || /^127\./.test(host) || /^169\.254\./.test(host) || /^fe[89ab][0-9a-f]:/i.test(host) || host === '::' || host === '0.0.0.0'

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class DockListener {
  private server: https.Server | null = null
  private timer: NodeJS.Timeout | null = null
  private passing: Promise<void> | null = null
  private closing = false
  // Every connection, both ways, so a stop cuts them at once, also those that never finished their handshake.
  private readonly sockets = new Set<import('node:net').Socket>()
  port = 0
  private host = '127.0.0.1'

  constructor(private readonly dock: DockStore, private readonly identity: DockTls) {}

  async listen(host = '127.0.0.1', port = 0) {
    if (!LOOPBACK.has(host)) throw new Error(`The dock listener binds loopback only until a port is agreed (got "${host}")`)
    this.host = host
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
    const bind = (at: number) => new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(at, host, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    // Stays after binding: an error event with no listener would stop the hub.
    server.on('error', (error) => console.warn(`vocorum: dock listener (${String(error.message)})`))
    if (port !== 0) await bind(port)
    else {
      // The first port is kept for good, so it is chosen outside the range every outgoing connection takes its port
      // from (32768 to 60999 on Linux, 49152 up on Mac and Windows): 20000 to 29999 (Hub, 22 Dec).
      for (let tries = 0; ; tries++) {
        const at = FIRST_PORTS[0] + crypto.randomInt(FIRST_PORTS[1] - FIRST_PORTS[0] + 1)
        try {
          await bind(at)
          break
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || tries >= 50) throw error
        }
      }
    }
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
    const parts = /^\/dock\/v1\/([A-Za-z0-9_-]{1,64})\/(mail|commit|undock|hello)$/.exec(req.url ?? '')
    if (!parts) throw new HttpError(404, 'Not found')
    const [, id, route] = parts as unknown as [string, string, 'mail' | 'commit' | 'undock' | 'hello']
    const presented = (req.socket as tls.TLSSocket).getPeerCertificate()
    if (!presented || !presented.fingerprint256) throw new HttpError(401, 'A certificate is required')
    if (route === 'hello') {
      // Only an invite's id is answered at all; the token is checked by its hash, and tries are counted per invite.
      if (!(await this.dock.hasInvite(id))) throw new HttpError(404, 'Used or run out')
      const body = await readJson<{ token?: unknown; address?: unknown; dockKey?: unknown }>(req, 4096)
      const said = parseAddress(body.address)
      if (typeof body.token !== 'string' || !said || !isDockKey(body.dockKey)) throw new HttpError(400, 'Bad hello')
      // Only dialled, never asked for a page; once this listener is not on loopback, no loopback or link-local address.
      if (!LOOPBACK.has(this.host) && isLocal(said.host)) throw new HttpError(400, 'Bad hello')
      await this.dock.hello(id, body.token, { ca: presented.fingerprint256, address: body.address as string, dockKey: body.dockKey })
      await this.peerSeen(id)
      return sendJson(res, 200, { dockKey: this.identity.dockKey })
    }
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
    const taken = isChange ? await this.dock.submit(id, envelope, 'peer') : await this.dock.deliver(id, envelope)
    await this.peerSeen(id)
    sendJson(res, 200, taken)
  }

  // The other hub showed itself with the pinned certificate and something of it was taken (a hello, or mail): what
  // waits for it is tried now, not after a back-off that grew while it was still joining (Hub, seventh read). Never
  // on a refused request: two hubs that both answer "wait" would otherwise wake each other without end (Reviewer).
  private async peerSeen(dock: string) {
    if (await this.dock.peerBack(dock)) this.kick()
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
  private async post(peer: { address: string; ca: string }, pathname: string, value: unknown): Promise<number> {
    return (await this.exchange(peer, pathname, value)).status
  }

  private exchange(peer: { address: string; ca: string }, pathname: string, value: unknown): Promise<{ status: number; text: string }> {
    const target = parseAddress(peer.address)
    if (!target) return Promise.reject(new Error('Bad peer address'))
    const { host, port } = target
    const body = Buffer.from(JSON.stringify(value))
    return new Promise<{ status: number; text: string }>((resolve, reject) => {
      let done = false
      const socket = tls.connect({ host, port, key: this.identity.key, cert: this.identity.cert, rejectUnauthorized: false, minVersion: 'TLSv1.3' })
      this.hold(socket)
      const chunks: Buffer[] = []
      const finish = (error: Error | null, status?: number) => {
        if (done) return
        done = true
        clearTimeout(deadline)
        socket.destroy()
        if (error) reject(error)
        else resolve({ status: status!, text: Buffer.concat(chunks).toString('utf8') })
      }
      const deadline = setTimeout(() => finish(new Error('Timed out')), TIMEOUT_MS)
      socket.once('error', (error) => finish(error))
      socket.once('close', () => finish(new Error('Closed')))
      socket.once('secureConnect', () => {
        const fp = socket.getPeerCertificate().fingerprint256
        if (!fp || !same(fp, peer.ca)) return finish(new PinError())
        const req = http.request({ createConnection: () => socket, method: 'POST', path: pathname, host, headers: { 'content-type': 'application/json', 'content-length': body.length } }, (res) => {
          let read = 0
          res.on('data', (chunk: Buffer) => {
            read += chunk.length
            chunks.push(chunk)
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

  dockKey() {
    return this.identity.dockKey
  }

  fingerprint() {
    return this.identity.fingerprint
  }

  // The hub's signature over a confirmed statement (3.2), only after its person's passkey.
  signConfirmation(statement: string) {
    return this.identity.sign(statement)
  }

  // Whether a repair of one of this hub's devices carries this hub's own signature for exactly that repair: it was
  // confirmed with the passkey. A commit is sealed, so for one the hub cannot tell whether it needs that.
  repairConfirmed(envelope: Envelope) {
    try {
      const c = JSON.parse(String(envelope.confirm)) as { devices: string[]; signature: string }
      const statement = confirmStatement(envelope.dock, envelope.repair, 0, bodyHash(Buffer.from(envelope.body, 'base64')), 'repair', c.devices)
      return same(c.signature, this.identity.sign(statement))
    } catch {
      return false
    }
  }

  // This hub's address for a link and for the other hub to keep. Loopback until Xipz says yes to a port.
  address() {
    return `127.0.0.1:${this.port}`
  }

  // Accepting a link: hello to the hub it names, pinned to its fingerprint. The answer to the person never says more
  // than these three (Hub, 22 Dec).
  async knock(link: DockLink): Promise<{ dockKey: string }> {
    if (same(link.fingerprint, this.identity.fingerprint)) throw new DockError(400, 'This link is to this hub')
    const answer = await this.exchange({ address: link.address, ca: link.fingerprint }, `/dock/v1/${link.dock}/hello`, { token: link.token, address: this.address(), dockKey: this.identity.dockKey }).catch((error: unknown) => {
      throw new DockError(502, error instanceof PinError ? 'Not the hub of this link' : 'Could not be reached')
    })
    if (answer.status === 429) throw new DockError(429, 'Try again in a minute')
    if (answer.status === 404) throw new DockError(410, 'Used or run out')
    if (answer.status !== 200) throw new DockError(502, 'Could not be reached')
    let dockKey: unknown
    try {
      dockKey = (JSON.parse(answer.text) as { dockKey?: unknown }).dockKey
    } catch {
      dockKey = undefined
    }
    if (!isDockKey(dockKey)) throw new DockError(502, 'Could not be reached')
    return { dockKey }
  }

  // Undock: told once; an other hub that is off learns it by the 410 at its next send (section 8).
  async tellUndock(peer: { address: string; ca: string }, dock: string) {
    await this.post(peer, `/dock/v1/${encodeURIComponent(dock)}/undock`, {}).catch(() => undefined)
  }
}

class PinError extends Error {
  constructor() {
    super('The other hub showed another certificate')
  }
}
