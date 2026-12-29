// Human auth, in layers (plans/private-interface.md):
// 1. Tailscale ACL (outside the hub).
// 2. Tailscale-User-Login header must equal the configured login. The hub
//    listens on loopback only, so only `tailscale serve` or local processes reach it.
// 3. Per-device passkey (WebAuthn). A device enrolls with a one-time pairing
//    code from `hub devices add`; login sets a 30-day HttpOnly session cookie.
// 4. CSRF: SameSite=Strict cookie + Origin check on mutating routes and WS upgrades.
// Apps (desktop, iPhone) cannot use WebAuthn in their webview: they pair a
// device key (Ed25519, in the OS keychain) and sign a challenge for a 12-hour
// bearer token. A bearer request carries nothing ambient, so it needs no
// Origin check, and cookies are ignored on it.

import crypto from 'node:crypto'
import type http from 'node:http'
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture, RegistrationResponseJSON } from '@simplewebauthn/server'
import { VIEW_HEADER } from './guest-view.ts'
import { isShortCode, serverOf, type DeviceKind, type DeviceRow, type HubStore } from './store.ts'
import { HttpError } from './http-error.ts'
import { cutTo } from './signs.ts'

export { HttpError }

// __Host-: only ever sent back to this exact host, over HTTPS, for path /.
export const SESSION_COOKIE = '__Host-hub_session'
// Open access on this computer runs over plain http://localhost, where Safari takes no Secure
// (and so no __Host-) cookie. This one is only ever read on such a request (Hub.localOpen).
export const LOCAL_COOKIE = 'hub_local_session'
// The device row open access signs this computer's browsers in as: marked when it is made,
// never by its name (a paired browser may be called "This computer" too).
export const isLocalDevice = (d: DeviceRow, ownerUserId: string) => !d.revokedAt && d.local && (d.userId ?? ownerUserId) === ownerUserId

/** The name that row is made with. */
export const OWN_NAME = 'This computer'

const SESSION_TTL_MS = 30 * 24 * 3600_000
const CHALLENGE_TTL_MS = 5 * 60_000
const APP_SESSION_TTL_MS = 12 * 3600_000
// What an app signs: this prefix, the challenge and its key id, one per line.
export const APP_LOGIN_PREFIX = 'vocorum-app-login'
export const APP_APPROVE_PREFIX = 'vocorum-app-approve'
// Wrong codes per peer (address plus verified Tailscale login). Full codes have no global lock: one
// peer must never be able to stop everyone else from pairing, and single-use ~49-bit codes that
// expire make guessing hopeless anyway. Typed 6-character codes (~29 bits) also have a hub-wide cap,
// so many peers cannot share their guesses; the QR and app link carry the full code and stay usable.
// The name a device gives itself when its code left it to the device (Add a device).
const ownName = (name: unknown) => (typeof name === 'string' && name.trim() ? cutTo(name.trim().replace(/\s+/g, ' '), 64) : 'New device')

const PAIRING_FAILURE_LIMIT = 10
// Across every peer, for typed codes only: 30 wrong in 10 minutes.
const PAIRING_FAILURE_HUB_LIMIT = 30
const PAIRING_FAILURE_WINDOW_MS = 10 * 60_000
const TYPED_LOCKED = 'Too many wrong codes were typed on this hub. Scan the QR code instead, or wait 10 minutes.'

// Loaded on first use: it is ~25 MB of resident memory the idle hub does not need.
const webauthn = () => import('@simplewebauthn/server')

// Tailscale named an account, and it is nobody's here. On its `reason` an app deletes what it kept of the hub, unsent
// drafts too: never said where the account is not known for certain, of a tagged device, which has none of its own, or to
// a device that is still signed in (Hub.checkHuman): its person is on another Tailscale account for now.
export class NotAMember extends HttpError {
  reason?: 'not-a-member' | 'not-enrolled'
  constructor(message: string) {
    super(403, message)
  }
}
const USED_UP = 'Pairing code already used or expired'
export const TAGGED = 'tagged-devices'

type Challenge = { challenge: string; kind: 'register' | 'login' | 'app'; origin: string; codeHash?: string; deviceName?: string; userId?: string | null; expiresAt: number }

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    // A malformed value elsewhere (planted from another port) must not break the
    // request, and the first cookie of a name wins, so a planted duplicate cannot shadow ours.
    let value = part.slice(index + 1).trim()
    try {
      value = decodeURIComponent(value)
    } catch {}
    cookies[part.slice(0, index).trim()] ??= value
  }
  return cookies
}

// A Windows Hello key that signs only WebAuthn assertions (webauthn.dll, ES256): stored as this
// marker and its P-256 point. Its assertions are for this relying party, whatever the app.
const WEBAUTHN_MARK = Buffer.from('webauthn-es256:')
export const APP_RP_ID = 'vocorum.app'
const isWebauthnKey = (raw: Buffer) => raw.length === WEBAUTHN_MARK.length + 65 && raw.subarray(0, WEBAUTHN_MARK.length).equals(WEBAUTHN_MARK)

// An approval key as stored: an uncompressed P-256 point (Secure Enclave) or a WebAuthn P-256 key
// (Windows Hello through webauthn.dll).
function approvalPublicKey(raw: Buffer): crypto.KeyObject {
  if (isWebauthnKey(raw)) raw = raw.subarray(WEBAUTHN_MARK.length)
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('not an uncompressed P-256 point')
  return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' })
}

function parseApprovalKey(value: unknown): Buffer {
  // { kind: 'webauthn-es256', publicKey: <65-byte P-256 point, base64url> }
  if (value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'webauthn-es256') {
    const point = (value as { publicKey?: unknown }).publicKey
    const bytes = typeof point === 'string' && /^[A-Za-z0-9_-]{87}$/.test(point) ? Buffer.from(point, 'base64url') : null
    if (bytes?.length === 65 && bytes[0] === 4) {
      try {
        approvalPublicKey(bytes)
        return Buffer.concat([WEBAUTHN_MARK, bytes])
      } catch {}
    }
    throw new HttpError(400, 'A webauthn-es256 approvalKey needs publicKey: an uncompressed P-256 point (65 bytes), base64url')
  }
  const raw = typeof value === 'string' && /^[A-Za-z0-9_-]{87}$/.test(value) ? Buffer.from(value, 'base64url') : null
  try {
    if (raw) {
      approvalPublicKey(raw)
      return raw
    }
  } catch {}
  throw new HttpError(400, 'approvalKey must be an uncompressed P-256 key (65 bytes), base64url')
}

// A WebAuthn assertion standing for an approval: the client data asks for this approval (its
// challenge is the SHA-256 of the approval message), for this relying party, with the person
// verified (face, finger or PIN), signed over authenticatorData || SHA-256(clientDataJSON).
function verifyWebauthnApproval(key: crypto.KeyObject, message: Buffer, body: { authenticatorData?: unknown; clientDataJSON?: unknown }, signature: Buffer) {
  const b64 = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v) ? Buffer.from(v, 'base64url') : null)
  const authData = b64(body.authenticatorData), clientJSON = b64(body.clientDataJSON)
  if (!authData || !clientJSON || authData.length < 37 || signature.length === 0) return false
  let client: { type?: unknown; challenge?: unknown }
  try {
    client = JSON.parse(clientJSON.toString('utf8'))
  } catch {
    return false
  }
  if (client.type !== 'webauthn.get' || client.challenge !== crypto.createHash('sha256').update(message).digest('base64url')) return false
  if (!authData.subarray(0, 32).equals(crypto.createHash('sha256').update(APP_RP_ID).digest())) return false
  const flags = authData[32]!
  // User present and user verified.
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) return false
  const data = Buffer.concat([authData, crypto.createHash('sha256').update(clientJSON).digest()])
  try {
    return crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, signature)
  } catch {
    return false
  }
}

export class HubAuth {
  private challenges = new Map<string, Challenge>()
  private pairingFailures = new Map<string, number[]>()

  constructor(
    private readonly store: HubStore,
    private readonly options: {
      tailscaleLogins: () => Map<string, string>
      allowedOrigins: () => string[]
      localOpen?: (req: http.IncomingMessage) => boolean
      guest: (userId: string) => boolean
      // Somebody new comes in by a code for a server: throws where it lets nobody in any more, else makes the person, once
      // `enrol` has a place for them.
      comesIn: (guildId: string, codeHash: string, enrol: (userId: string) => Promise<void>) => Promise<unknown>
      // Whose rights a request with a View as pass has; throws where the pass stands no more.
      view: (pass: unknown, device: DeviceRow | null) => DeviceRow
      rpName: string
    },
  ) {}

  // Layer 2. Applies to every human route (PWA shell, /client/*, WS): the
  // proxy's identity header must name an allowed login. Returns that login.
  checkTailscale(req: http.IncomingMessage): string {
    const login = req.headers['tailscale-user-login']
    if (typeof login === 'string' && this.options.tailscaleLogins().has(login)) return login
    const message = 'Forbidden: this hub only opens on a paired device, at its app address'
    throw typeof login === 'string' && login && login !== TAGGED ? new NotAMember(message) : new HttpError(403, message)
  }

  // Layer 4: mutating requests and WS upgrades must come from the hub's own origin.
  checkOrigin(req: http.IncomingMessage): string {
    const origin = req.headers.origin
    if (typeof origin !== 'string' || !this.options.allowedOrigins().includes(origin)) {
      throw new HttpError(403, 'Forbidden: bad origin')
    }
    return origin
  }

  // Any Authorization header (a well-formed bearer or not): then cookies do not count.
  usesBearer(req: http.IncomingMessage): boolean {
    return req.headers.authorization !== undefined
  }

  private bearerToken(req: http.IncomingMessage): string | null {
    return /^bearer\s+([A-Za-z0-9_-]{20,128})\s*$/i.exec(req.headers.authorization ?? '')?.[1] ?? null
  }

  // Layer 4 for every mutating request and WS upgrade: the Origin check, unless it is a bearer request.
  checkCsrf(req: http.IncomingMessage) {
    if (!this.usesBearer(req)) this.checkOrigin(req)
  }

  // The browser sends our cookie for any page of the same site: an agent's dev server on another port of this computer, another machine of
  // his tailnet. It counts for our own pages alone, and for one of ours that is opened at the top, from wherever; for the others nobody is signed in.
  private cookies(req: http.IncomingMessage) {
    const { 'sec-fetch-site': from, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = req.headers
    const ours = from === undefined || from === 'same-origin' || from === 'none' || (req.method === 'GET' && mode === 'navigate' && dest === 'document')
    return ours ? parseCookies(req.headers.cookie) : {}
  }

  private cookieToken(req: http.IncomingMessage): string | undefined {
    const cookies = this.cookies(req)
    // Only the __Host- cookie: an unprefixed one can be planted from another port.
    return cookies[SESSION_COOKIE] ?? (this.options.localOpen?.(req) ? cookies[LOCAL_COOKIE] : undefined)
  }

  // The session a request carries (for connections that must end with it).
  session(req: http.IncomingMessage): { token: string; kind: 'bearer' | 'cookie' } | null {
    const token = this.usesBearer(req) ? this.bearerToken(req) : this.cookieToken(req)
    return token ? { token, kind: this.usesBearer(req) ? 'bearer' : 'cookie' } : null
  }

  /** The device a request comes from, a guest's as well. Only for the doors that know guests (guests.ts): everything
   *  else asks device() or requireDevice(), for which a guest's is none. */
  async anyone(req: http.IncomingMessage): Promise<DeviceRow | null> {
    const device = await this.signedIn(req)
    return req.headers[VIEW_HEADER] === undefined ? device : this.options.view(req.headers[VIEW_HEADER], device)
  }

  private async signedIn(req: http.IncomingMessage): Promise<DeviceRow | null> {
    if (this.usesBearer(req)) {
      const token = this.bearerToken(req)
      return token ? this.store.sessionDevice(token, 'bearer') : null
    }
    const token = this.cookieToken(req)
    return token ? this.store.sessionDevice(token, 'cookie') : null
  }

  async device(req: http.IncomingMessage): Promise<DeviceRow | null> {
    const device = await this.anyone(req)
    return device?.userId && this.options.guest(device.userId) ? null : device
  }

  /** The word for a device of an account that is nobody's here, or none while the hub still knows the device or cannot tell.
   *  An app names its key (x-vocorum-key), which outlives its session: at a sign-in it has none, and one that ran out does
   *  not end the pairing. Its word at a sign-in is another one: older hubs said `not-a-member` there without having
   *  looked, and an app deletes what it kept only on a word it can trust. */
  async nobodys(req: http.IncomingMessage, pathname: string): Promise<NotAMember['reason']> {
    const signingIn = pathname.startsWith('/client/auth/app/')
    const keyId = req.headers['x-vocorum-key']
    if (typeof keyId !== 'string' || !keyId) return signingIn || (await this.anyone(req)) ? undefined : 'not-a-member'
    const key = await this.store.getAppKey(keyId)
    const device = key && (await this.store.getDevice(key.deviceId))
    if (device && !device.revokedAt) return undefined
    return signingIn ? 'not-enrolled' : 'not-a-member'
  }

  async requireDevice(req: http.IncomingMessage): Promise<DeviceRow> {
    const device = await this.device(req)
    if (!device) throw new HttpError(401, 'Not signed in')
    return device
  }

  sessionCookie(token: string): string {
    return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`
  }

  clearCookie(): string {
    return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`
  }

  private putChallenge(challenge: Challenge): string {
    const now = performance.now()
    for (const [id, entry] of this.challenges) if (entry.expiresAt < now) this.challenges.delete(id)
    const id = crypto.randomBytes(16).toString('base64url')
    this.challenges.set(id, challenge)
    return id
  }

  private takeChallenge(id: unknown, kind: Challenge['kind'], origin: string): Challenge {
    const challenge = typeof id === 'string' ? this.challenges.get(id) : undefined
    if (typeof id === 'string') this.challenges.delete(id)
    if (!challenge || challenge.kind !== kind || challenge.expiresAt < performance.now() || challenge.origin !== origin) {
      throw new HttpError(400, 'Challenge expired, try again')
    }
    return challenge
  }

  // Before any look at a pairing code: a locked-out peer learns nothing about codes.
  checkPairingLock(peer: string, code?: unknown) {
    if (this.pairingLocked(peer)) throw new HttpError(429, 'Too many wrong pairing codes. Wait 10 minutes.')
    if (typeof code === 'string' && isShortCode(code) && this.typedLocked()) throw new HttpError(429, TYPED_LOCKED)
  }

  // One peer guessing codes cannot lock everyone else out of pairing.
  private pairingLocked(peer: string): boolean {
    const since = performance.now() - PAIRING_FAILURE_WINDOW_MS
    for (const [key, times] of this.pairingFailures) {
      const recent = times.filter((at) => at > since)
      if (recent.length) this.pairingFailures.set(key, recent)
      else this.pairingFailures.delete(key)
    }
    return (this.pairingFailures.get(peer)?.length ?? 0) >= PAIRING_FAILURE_LIMIT
  }

  // Typed codes, every peer together (pairingLocked has just dropped old failures).
  private typedLocked() {
    let all = 0
    for (const times of this.pairingFailures.values()) all += times.length
    return all >= PAIRING_FAILURE_HUB_LIMIT
  }

  // POST /client/auth/register/options {code}
  async registrationOptions(origin: string, body: { code?: unknown; name?: unknown }, peer = '') {
    this.checkPairingLock(peer, body.code)
    const pairing = typeof body.code === 'string' ? await this.store.findPairing(body.code) : null
    if (!pairing) {
      this.noteWrongCode(peer)
      throw new HttpError(403, await this.codeProblem(body.code))
    }
    const options = await (await webauthn()).generateRegistrationOptions({
      rpName: this.options.rpName,
      rpID: new URL(origin).hostname,
      userName: `${serverOf(pairing.userId) ? 'friend' : pairing.userId ?? 'owner'} (${pairing.deviceName || ownName(body.name)})`,
      userDisplayName: pairing.deviceName || ownName(body.name),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    const challengeId = this.putChallenge({
      challenge: options.challenge,
      kind: 'register',
      origin,
      codeHash: pairing.codeHash,
      deviceName: pairing.deviceName || ownName(body.name),
      userId: pairing.userId,
      expiresAt: performance.now() + CHALLENGE_TTL_MS,
    })
    return { challengeId, options }
  }

  // Everybody who comes in has a device of their own, by a code for a server also a person of their own.
  private async letIn(codeHash: string, userId: string | null, name: string, kind: DeviceKind, key: Parameters<HubStore['enrol']>[4]) {
    const server = serverOf(userId)
    let device: DeviceRow | null = null
    const enrol = async (person: string | null) => {
      device = await this.store.enrol(codeHash, name, person, kind, key)
      if (!device) throw new HttpError(403, USED_UP)
    }
    if (server) await this.options.comesIn(server, codeHash, enrol)
    else await enrol(userId)
    return device!
  }

  // POST /client/auth/register/verify {challengeId, response}
  async register(origin: string, body: { challengeId?: unknown; response?: unknown }) {
    const challenge = this.takeChallenge(body.challengeId, 'register', origin)
    const verification = await (await webauthn()).verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: new URL(origin).hostname,
      requireUserVerification: true,
    }).catch((error: Error) => {
      throw new HttpError(400, `Passkey rejected: ${error.message}`)
    })
    if (!verification.verified || !verification.registrationInfo) throw new HttpError(400, 'Passkey rejected')
    // A place of the code goes here: with none left, an enrolment begun in time fails.
    if (!challenge.codeHash) throw new HttpError(403, USED_UP)
    const { credential } = verification.registrationInfo
    const device = await this.letIn(challenge.codeHash, challenge.userId ?? null, challenge.deviceName ?? 'device', 'web', { credential: { id: credential.id, publicKey: credential.publicKey, counter: credential.counter, transports: credential.transports ?? [] } })
    const session = await this.store.createSession(device.id, SESSION_TTL_MS)
    return { device, cookie: this.sessionCookie(session.token) }
  }

  // POST /client/auth/login/options
  async loginOptions(origin: string) {
    const options = await (await webauthn()).generateAuthenticationOptions({ rpID: new URL(origin).hostname, userVerification: 'required', allowCredentials: [] })
    const challengeId = this.putChallenge({ challenge: options.challenge, kind: 'login', origin, expiresAt: performance.now() + CHALLENGE_TTL_MS })
    return { challengeId, options }
  }

  // POST /client/auth/login/verify {challengeId, response}
  async login(origin: string, body: { challengeId?: unknown; response?: unknown }, { stepUp = false }: { stepUp?: boolean } = {}) {
    const challenge = this.takeChallenge(body.challengeId, 'login', origin)
    const response = body.response as AuthenticationResponseJSON
    const credential = typeof response?.id === 'string' ? await this.store.getCredential(response.id) : null
    const device = credential ? await this.store.getDevice(credential.deviceId) : null
    if (!credential || !device || device.revokedAt) throw new HttpError(403, 'This passkey is not enrolled or its device was revoked')
    const verification = await (await webauthn()).verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: new URL(origin).hostname,
      credential: { id: credential.id, publicKey: credential.publicKey as Uint8Array<ArrayBuffer>, counter: credential.counter, transports: credential.transports as AuthenticatorTransportFuture[] },
      requireUserVerification: true,
    }).catch((error: Error) => {
      throw new HttpError(400, `Passkey rejected: ${error.message}`)
    })
    if (!verification.verified) throw new HttpError(403, 'Passkey rejected')
    await this.store.updateCredentialCounter(credential.id, verification.authenticationInfo.newCounter)
    // A step-up (confirming one change) proves the passkey and makes no new session.
    if (stepUp) return { device, cookie: null }
    const session = await this.store.createSession(device.id, SESSION_TTL_MS)
    return { device, cookie: this.sessionCookie(session.token) }
  }

  // Open access on this computer (Hub.localOpen): one device row stands for its browsers.
  async localSession(ownerUserId: string) {
    const devices = await this.store.listDevices()
    const device = devices.find((d) => isLocalDevice(d, ownerUserId)) ?? (await this.store.createDevice(OWN_NAME, ownerUserId, 'web', true))
    const session = await this.store.createSession(device.id, SESSION_TTL_MS)
    return { device, cookie: `${LOCAL_COOKIE}=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}` }
  }

  // Signed in by open access, not a pairing: there is no session to end, it opens again.
  isLocal(req: http.IncomingMessage) {
    if (this.usesBearer(req)) return false
    const cookies = this.cookies(req)
    return !cookies[SESSION_COOKIE] && Boolean(cookies[LOCAL_COOKIE]) && Boolean(this.options.localOpen?.(req))
  }

  async logout(req: http.IncomingMessage) {
    const token = this.usesBearer(req) ? this.bearerToken(req) : this.cookieToken(req)
    if (token) await this.store.deleteSession(token)
  }

  // Whether a pairing code is valid now, without using it. Wrong codes count
  // toward the same per-peer limit as pairing.
  async pairingCodeValid(code: string, peer: string) {
    this.checkPairingLock(peer, code)
    if (await this.store.findPairing(code)) return true
    this.noteWrongCode(peer)
    return false
  }

  // Why a code did not work, in words the screens turn into the one fix (web/src/login.ts).
  private async codeProblem(code: unknown) {
    const state = typeof code === 'string' ? await this.store.codeState(code) : 'unknown'
    return state === 'expired' ? 'Pairing code expired' : state === 'used' ? 'Pairing code already used' : 'Unknown pairing code'
  }

  noteWrongCode(peer: string) {
    this.pairingFailures.set(peer, [...(this.pairingFailures.get(peer) ?? []), performance.now()])
  }

  // POST /client/auth/app/register {code, publicKey}: the pairing code, used up
  // exactly like passkey pairing, enrols an app device with its public key.
  // approvalKey (optional): a public key held behind Touch ID, Face ID or
  // Windows Hello (P-256; see approvalPublicKey). Only then can the app approve requests.
  // It is set at pairing only: a stolen session cannot add one.
  async registerApp(body: { code?: unknown; publicKey?: unknown; approvalKey?: unknown; name?: unknown }, peer = '') {
    const publicKey = typeof body.publicKey === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.publicKey) ? Buffer.from(body.publicKey, 'base64url') : null
    if (!publicKey || publicKey.length !== 32) throw new HttpError(400, 'publicKey must be a raw Ed25519 key, 32 bytes base64url')
    const approvalKey = body.approvalKey === undefined || body.approvalKey === null ? null : parseApprovalKey(body.approvalKey)
    this.checkPairingLock(peer, body.code)
    // First: a code with places left would make a second device, and with a server's code a second person.
    const before = typeof body.code === 'string' ? await this.store.enrolledBefore(body.code, publicKey) : null
    if (before) return { device: { id: before.device.id, name: before.device.name, userId: before.device.userId }, keyId: before.keyId }
    const pairing = typeof body.code === 'string' ? await this.store.findPairing(body.code) : null
    if (!pairing) {
      this.noteWrongCode(peer)
      throw new HttpError(403, await this.codeProblem(body.code))
    }
    const keyId = crypto.randomBytes(16).toString('base64url')
    const device = await this.letIn(pairing.codeHash, pairing.userId, pairing.deviceName || ownName(body.name), 'app', { id: keyId, publicKey, approvalKey })
    return { device: { id: device.id, name: device.name, userId: device.userId }, keyId }
  }

  // POST /client/auth/app/challenge
  appChallenge() {
    const challenge = crypto.randomBytes(32).toString('base64url')
    return { challengeId: this.putChallenge({ challenge, kind: 'app', origin: '', expiresAt: performance.now() + CHALLENGE_TTL_MS }), challenge }
  }

  // A request approval from an app: its approval key signed
  // vocorum-app-approve\n<challenge>\n<requestId>\n<keyId> with SHA-256 (ECDSA
  // P-256 in DER or raw r||s), on the device that asked.
  async verifyAppApproval(deviceId: string, challenge: string, requestId: string, body: { keyId?: unknown; signature?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown }) {
    const keyId = typeof body.keyId === 'string' ? body.keyId : ''
    const key = keyId ? await this.store.getAppKey(keyId) : null
    if (!key || key.deviceId !== deviceId) throw new HttpError(403, 'Use the app key of this device')
    if (!key.approvalKey) throw new HttpError(403, 'This app cannot approve: it has no key behind Touch ID, Face ID or Windows Hello. Approve on another of your devices.')
    const signature = typeof body.signature === 'string' ? Buffer.from(body.signature, 'base64url') : Buffer.alloc(0)
    const publicKey = approvalPublicKey(key.approvalKey)
    const signed = Buffer.from(`${APP_APPROVE_PREFIX}\n${challenge}\n${requestId}\n${keyId}`, 'utf8')
    if (isWebauthnKey(key.approvalKey)) {
      if (!verifyWebauthnApproval(publicKey, signed, body, signature)) throw new HttpError(403, 'Signature rejected')
      return
    }
    const ok = (['der', 'ieee-p1363'] as const).some((dsaEncoding) => {
      try {
        return crypto.verify('sha256', signed, { key: publicKey, dsaEncoding }, signature)
      } catch {
        return false
      }
    })
    if (!ok) throw new HttpError(403, 'Signature rejected')
  }

  // POST /client/auth/app/login {challengeId, keyId, signature}
  async loginApp(body: { challengeId?: unknown; keyId?: unknown; signature?: unknown }) {
    const challenge = this.takeChallenge(body.challengeId, 'app', '')
    const keyId = typeof body.keyId === 'string' ? body.keyId : ''
    const key = keyId ? await this.store.getAppKey(keyId) : null
    const device = key ? await this.store.getDevice(key.deviceId) : null
    if (!key || !device || device.revokedAt) throw new HttpError(403, 'This app key is not enrolled or its device was revoked')
    const signature = typeof body.signature === 'string' ? Buffer.from(body.signature, 'base64url') : Buffer.alloc(0)
    const publicKey = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey.toString('base64url') }, format: 'jwk' })
    const signed = Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge.challenge}\n${keyId}`, 'utf8')
    if (signature.length !== 64 || !crypto.verify(null, signed, publicKey, signature)) throw new HttpError(403, 'Signature rejected')
    const session = await this.store.createSession(device.id, APP_SESSION_TTL_MS, 'bearer')
    return { token: session.token, expiresAt: session.expiresAt, device: { id: device.id, name: device.name } }
  }
}
