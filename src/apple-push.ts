// Alerts for an iPhone or iPad whose app is asleep, sent from this hub to Apple's push service with
// the owner's own key. Nobody is in between.
//
// Apple sees which device, when, how urgent, how long to keep it, and the words "New message". What
// the alert says is locked for that one device with the encryption browser alerts have (push.ts) and
// opened on it by the app's extension; it is filled up to one length, so its size says nothing.
//
// The key is a file in a folder of its own, 0600 in 0700, that only the hub reads. It is part of no
// backup (backup.ts): a hub put back elsewhere is given the key again (`vocorum apple-key`).

import crypto from 'node:crypto'
import fs from 'node:fs'
import http2 from 'node:http2'
import path from 'node:path'
import { ensureDir } from './config.ts'
import { encryptPayload, type PushTarget } from './push.ts'
import { writeWhole } from './whole-file.ts'

// Where an app came from decides which of Apple's two services knows its address: an app signed for
// development (as ours are installed today) the sandbox, one from TestFlight or the App Store production.
export type AppleService = 'sandbox' | 'production'
export const APPLE_HOSTS: Record<AppleService, string> = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' }
const APP = 'dev.xipz.vocorum'
// Apple refuses a sign-in token older than an hour, and one renewed more often than every 20 minutes.
const TOKEN_MS = 40 * 60_000
const ANSWER_MS = 10_000
// A key Apple refused is tried again after this long, or once this computer's clock was set: with a wrong one (after a power
// cut) a good key is refused too.
const REFUSED_MS = 60 * 60_000
const clock = () => Date.now() - performance.now()
const IDLE_MS = 5 * 60_000
const QUIET_LIFE_MS = 24 * 3600_000
// All of an alert is at most 4096 bytes at Apple. This leaves room for the wrapping around it.
const LOCKED_BYTES = 2048

export type AppleResult = 'sent' | 'gone' | 'later' | 'refused'
export type AppleKeyState = 'none' | 'ready' | 'open to others' | 'unreadable' | 'refused'
type Key = { state: AppleKeyState; stamp: string; id: string; team: string; key: crypto.KeyObject | null; token: { text: string; at: number } | null; refusedAt: number; clock: number }

export const appleAddress = (service: AppleService, device: string, hosts = APPLE_HOSTS) => `${hosts[service]}/3/device/${device}`

export class ApplePush {
  private readonly keys = new Map<AppleService, Key>()
  private readonly lines = new Map<AppleService, http2.ClientHttp2Session>()

  constructor(private readonly dir: string, private readonly hosts = APPLE_HOSTS) {}

  // Which of Apple's services an address belongs to; null for any other address.
  serviceOf(endpoint: string): AppleService | null {
    for (const service of ['sandbox', 'production'] as const) if (endpoint.startsWith(`${this.hosts[service]}/3/device/`)) return service
    return null
  }

  // What to say about the key, never anything out of it.
  state(service: AppleService): AppleKeyState {
    return this.key(service).state
  }

  send(target: PushTarget, payload: Record<string, unknown>, lifeMs: number): Promise<AppleResult> {
    return this.post(target, { aps: { alert: 'New message', 'mutable-content': 1, sound: 'default' }, w: lock(payload, target).toString('base64') }, lifeMs)
  }

  // A call for an app that is closed: iOS starts it, and the app has to ring at once, with what is locked in here. So nothing
  // but a call that rings goes this way, and never one that has ended.
  ring(target: PushTarget & { calls: string }, payload: Record<string, unknown>, lifeMs: number): Promise<AppleResult> {
    return this.post({ ...target, endpoint: target.calls }, { aps: {}, w: lock(payload, target).toString('base64') }, lifeMs, { 'apns-topic': `${APP}.voip`, 'apns-push-type': 'voip' })
  }

  // Something for the app and not for him: no banner, no sound, and not a word of it to be read on the way. iOS wakes the app
  // for a moment to see to it (icon-number.ts), as often as it likes: a few times an hour, and not at all for an app he
  // closed by hand. Only the newest matters.
  quietly(target: PushTarget, words: Record<string, unknown>): Promise<AppleResult> {
    return this.post(target, { aps: { 'content-available': 1 }, w: lock({ ...words, sound: undefined }, target).toString('base64') }, QUIET_LIFE_MS, { 'apns-push-type': 'background', 'apns-priority': '5', 'apns-collapse-id': 'number' })
  }

  private async post(target: PushTarget, body: object, lifeMs: number, headers: http2.OutgoingHttpHeaders = {}): Promise<AppleResult> {
    const service = this.serviceOf(target.endpoint)
    if (!service) return 'gone'
    const key = this.key(service)
    if (key.state === 'refused' ? Math.abs(Date.now() - key.refusedAt) < REFUSED_MS && Math.abs(clock() - key.clock) < 5000 : key.state !== 'ready') return key.state === 'refused' ? 'refused' : 'later'
    const answer = await this.request(service, target.endpoint, this.token(key), lifeMs, JSON.stringify(body), headers)
    if (!answer) return 'later'
    if (answer.status === 200) {
      key.state = 'ready'
      return 'sent'
    }
    if (answer.status === 410 || answer.reason === 'BadDeviceToken' || answer.reason === 'DeviceTokenNotForTopic') return 'gone'
    if (answer.status === 403) {
      // A key may be good for alerts alone. The alert that follows says whether it is good at all, signed in with the same token:
      // Apple takes no new one at every call.
      if (headers['apns-push-type'] === 'voip' && answer.reason !== 'ExpiredProviderToken') return 'refused'
      key.token = null
      // The clock moved, or the token grew old on the way: a new one is made for the next try.
      if (answer.reason === 'ExpiredProviderToken') return 'later'
      if (key.state !== 'refused') console.error(`[apple push] Apple refused the ${service} key (${answer.reason}): it is tried again every hour, or at once when it is replaced`)
      Object.assign(key, { state: 'refused', refusedAt: Date.now(), clock: clock() })
      return 'refused'
    }
    if (answer.status !== 429 && answer.status < 500) console.error(`[apple push] refused: ${answer.status} ${answer.reason}`)
    return answer.status === 429 || answer.status >= 500 ? 'later' : 'refused'
  }

  close() {
    for (const line of this.lines.values()) line.destroy()
    this.lines.clear()
  }

  // Read again when the file changes, so a new key needs no restart.
  private key(service: AppleService): Key {
    const file = path.join(this.dir, `${service}.p8`)
    let stamp = ''
    let state: AppleKeyState = 'none'
    try {
      const stat = fs.statSync(file)
      stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}:${stat.mode}`
      state = process.platform !== 'win32' && stat.mode & 0o077 ? 'open to others' : 'unreadable'
    } catch {}
    const known = this.keys.get(service)
    if (known?.stamp === stamp) return known
    const key: Key = { state, stamp, id: '', team: '', key: null, token: null, refusedAt: 0, clock: 0 }
    if (state === 'unreadable') {
      try {
        const names = JSON.parse(fs.readFileSync(path.join(this.dir, `${service}.json`), 'utf8')) as { key: string; team: string }
        Object.assign(key, { ...appleKey(fs.readFileSync(file), names.key, names.team), state: 'ready' })
      } catch {}
    }
    if (key.state === 'open to others' || key.state === 'unreadable') console.error(`[apple push] the ${service} key is ${key.state}: no alert goes to Apple`)
    this.keys.set(service, key)
    return key
  }

  private token(key: Key) {
    const now = Date.now()
    if (!key.token || Math.abs(now - key.token.at) > TOKEN_MS) {
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const text = `${part({ alg: 'ES256', kid: key.id })}.${part({ iss: key.team, iat: Math.floor(now / 1000) })}`
      key.token = { text: `${text}.${crypto.sign('sha256', Buffer.from(text), { key: key.key!, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`, at: now }
    }
    return key.token.text
  }

  // One connection per service, kept while alerts are frequent, as Apple asks.
  private line(service: AppleService) {
    const open = this.lines.get(service)
    if (open && !open.closed && !open.destroyed) return open
    const line = http2.connect(this.hosts[service])
    const drop = () => { if (this.lines.get(service) === line) this.lines.delete(service) }
    line.on('error', drop).on('goaway', drop).on('close', drop)
    line.setTimeout(IDLE_MS, () => line.close())
    line.unref()
    this.lines.set(service, line)
    return line
  }

  // null: no answer.
  private request(service: AppleService, endpoint: string, token: string, lifeMs: number, body: string, headers: http2.OutgoingHttpHeaders) {
    return new Promise<{ status: number; reason: string } | null>((resolve) => {
      let stream: http2.ClientHttp2Stream
      const line = this.line(service)
      try {
        stream = line.request({
          ':method': 'POST', ':path': new URL(endpoint).pathname, authorization: `bearer ${token}`,
          'apns-topic': APP, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(Math.floor((Date.now() + lifeMs) / 1000)), ...headers,
        })
      } catch {
        return resolve(null)
      }
      let status = 0
      let text = ''
      // A connection that does not answer is not used again.
      const late = setTimeout(() => { line.destroy(); resolve(null) }, ANSWER_MS)
      const done = (answer: { status: number; reason: string } | null) => { clearTimeout(late); resolve(answer) }
      stream.setEncoding('utf8')
      stream.on('response', (headers) => { status = Number(headers[':status'] ?? 0) })
      stream.on('data', (chunk: string) => { if (text.length < 1000) text += chunk })
      stream.on('error', () => done(null))
      stream.on('close', () => done(status ? { status, reason: /"reason"\s*:\s*"([A-Za-z]{1,40})"/.exec(text)?.[1] ?? '' } : null))
      stream.end(body)
    })
  }
}

// The locked part of an alert (photos/ios/Sources/Locked.swift opens it), always as long as any other. Every one
// has an id, by which the app knows it when it comes another way too; one that is not owed gets its own.
export function lock(payload: Record<string, unknown>, target: { p256dh: string; auth: string }) {
  const words = { v: 1, alert_id: crypto.randomUUID(), sound: 'default', ...payload }
  let text = Buffer.from(JSON.stringify(words))
  for (const part of ['body', 'title']) {
    while (text.length > LOCKED_BYTES && String(words[part as keyof typeof words] ?? '')) {
      Object.assign(words, { [part]: [...String(words[part as keyof typeof words])].slice(0, -20).join('') })
      text = Buffer.from(JSON.stringify(words))
    }
  }
  return encryptPayload(text, target, { size: LOCKED_BYTES })
}

// The key Apple gives out (AuthKey_<its id>.p8): an elliptic curve key, and the two ids it goes with.
export function appleKey(pem: Buffer, id: string, team: string) {
  if (!/^[A-Z0-9]{10}$/.test(id)) throw new Error('A key id is ten letters and digits, as in AuthKey_ABC123DEFG.p8')
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('A team id is ten letters and digits (developer.apple.com, Membership details)')
  let key: crypto.KeyObject
  try {
    key = crypto.createPrivateKey(pem)
  } catch {
    throw new Error("That file is not Apple's key: it should be the .p8 file as it was downloaded")
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('That key is not one for push notifications')
  return { key, id, team }
}

// Takes the downloaded file into the hub's folder. A running hub sees it at the next alert.
export function keepAppleKey(dir: string, service: AppleService, file: string, { id, team }: { id?: string; team: string }) {
  const keyId = id ?? /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(path.basename(file))?.[1] ?? ''
  const pem = fs.readFileSync(file)
  appleKey(pem, keyId, team)
  ensureDir(dir)
  // The ids first: the hub looks at them when the key itself is new.
  writeWhole(path.join(dir, `${service}.json`), `${JSON.stringify({ key: keyId, team })}\n`)
  writeWhole(path.join(dir, `${service}.p8`), pem)
  return keyId
}

export function dropAppleKey(dir: string, service: AppleService) {
  for (const name of [`${service}.p8`, `${service}.json`]) fs.rmSync(path.join(dir, name), { force: true })
}
