// Alerts through Apple's push service. A stand-in on this machine takes Apple's place (http2, no
// TLS) and answers as told; what it is given is opened with a device's keys, as the app's extension does.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http2 from 'node:http2'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { appleAddress, APPLE_HOSTS, ApplePush, dropAppleKey, keepAppleKey, lock } from '../src/apple-push.ts'
import { backup } from '../src/backup.ts'
import type { PushTarget } from '../src/push.ts'
import { appleRows } from '../src/setup-health.ts'
import { IconNumbers } from '../src/icon-number.ts'
import { appSocket, type AppSocket } from './app-socket.ts'
import { startTestHub, waitFor } from './helpers.ts'

type Taken = { path: string; headers: http2.IncomingHttpHeaders; text: string; body: { aps: object; w: string } }
const taken: Taken[] = []
let answers: Array<{ status: number; reason?: string }> = []
let apple: http2.Http2Server
let hosts = APPLE_HOSTS
let t: Awaited<ReturnType<typeof startTestHub>>
let phone = ''
let chat = ''
let writer = ''
let keys = deviceKeys()
const open: AppSocket[] = []
const TEAM = 'TEAM123456', KEY = 'ABC123DEFG'
const real = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const pem = real.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-apple-'))
const download = path.join(downloads, `AuthKey_${KEY}.p8`)

function deviceKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return { ecdh, p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
}
// What the extension does: RFC 8291 from the device's side, then the padding off.
function unlock(locked: string, k = keys) {
  const body = Buffer.from(locked, 'base64')
  const asPublic = body.subarray(21, 21 + body.readUInt8(20))
  const ikm = Buffer.from(crypto.hkdfSync('sha256', k.ecdh.computeSecret(asPublic), Buffer.from(k.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(k.p256dh, 'base64url'), asPublic]), 32))
  const derive = (info: string, n: number) => Buffer.from(crypto.hkdfSync('sha256', ikm, body.subarray(0, 16), Buffer.from(info), n))
  const record = body.subarray(21 + asPublic.length)
  const decipher = crypto.createDecipheriv('aes-128-gcm', derive('Content-Encoding: aes128gcm\0', 16), derive('Content-Encoding: nonce\0', 12))
  decipher.setAuthTag(record.subarray(-16))
  const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()])
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as Record<string, unknown>
}

const token = (n = 1) => String(n).repeat(64).slice(0, 64)
const settle = async () => {
  await t.hub.events.flush()
  await t.hub.notifications.flush()
  await new Promise((r) => setTimeout(r, 80))
}
const say = async (content: string, channelId = chat) => {
  const message = await t.hub.twin.simulateUserMessage({ channelId, userId: writer, content })
  await settle()
  return message.id
}
const you = () => `<@${t.config.ownerUserId}>`
const owed = async () => (await t.hub.store.db.execute({ sql: 'SELECT id FROM owed_alerts WHERE device_id = ?', args: [phone] })).rows
async function connect({ front = false, asleep = false, shown = [] as string[] } = {}) {
  const app = await appSocket(t.hub, phone, { asleep })
  open.push(app)
  app.say('alerts.hello', { v: 1, shown })
  app.focus(null, front)
  await settle()
  return app
}
const address = (n = 1, k = keys) => ({ token: token(n), service: 'sandbox', p256dh: k.p256dh, auth: k.auth })
// The phone has asked for alerts and gone to sleep.
async function asked() {
  const app = await connect({ front: true })
  app.say('alerts.address', address())
  await waitFor(async () => (await t.hub.store.pushSubscriptions()).some((s) => s.deviceId === phone))
  await app.end()
}

beforeAll(async () => {
  apple = http2.createServer()
  apple.on('stream', (stream, headers) => {
    let text = ''
    stream.on('error', () => {})
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => { text += chunk })
    stream.on('end', () => {
      const { status, reason } = answers.shift() ?? { status: 200 }
      if (status === 0) return stream.close(http2.constants.NGHTTP2_REFUSED_STREAM)
      if (status === 200) taken.push({ path: String(headers[':path']), headers, text, body: JSON.parse(text) })
      stream.respond({ ':status': status })
      stream.end(reason ? JSON.stringify({ reason }) : '')
    })
  })
  await new Promise<void>((resolve) => apple.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(apple.address() as net.AddressInfo).port}`
  hosts = { sandbox: base, production: `${base}0` }
  fs.writeFileSync(download, pem)
  t = await startTestHub({ extensions: [], push: { appleHosts: hosts, answerMs: 300 } })
  keepAppleKey(t.paths.applePush, 'sandbox', download, { team: TEAM })
  writer = await t.hub.twin.createUser({ username: 'writer' })
  await t.hub.twin.addGuildMember({ guildId: t.config.guildId, userId: writer })
})
beforeEach(async () => {
  for (const app of open.splice(0)) if (app.ws.readyState === app.ws.OPEN) await app.end()
  if (phone) await t.hub.store.revokeDevice(phone)
  phone = (await t.hub.store.createDevice('phone', null, 'app')).id
  keys = deviceKeys()
  chat = (await t.hub.twin.simulateChannelCreate({ name: 'secret-plans', guildId: t.config.guildId })).id
  t.hub.access.invalidate()
  taken.length = 0
  answers = []
})
afterAll(async () => {
  await t?.cleanup()
  apple?.close()
  fs.rmSync(downloads, { recursive: true, force: true })
})

test('a sleeping phone gets the alert through Apple, in words only it can read, and says so when it is back', async () => {
  await asked()
  const id = await say(`${you()} the gate opens with lantern`)
  const [one] = taken
  expect(taken).toHaveLength(1)
  expect(one!.path).toBe(`/3/device/${token()}`)
  expect(one!.headers).toMatchObject({ 'apns-topic': 'dev.xipz.vocorum', 'apns-push-type': 'alert', 'apns-priority': '10' })
  expect(Number(one!.headers['apns-expiration']) - Date.now() / 1000).toBeGreaterThan(23.9 * 3600)
  expect(one!.headers['apns-collapse-id']).toBeUndefined()
  expect(one!.body.aps).toEqual({ alert: 'New message', 'mutable-content': 1, sound: 'default' })
  // Nothing Apple is given says who, where or what, not even an id.
  const seen = one!.text + JSON.stringify(one!.headers)
  for (const word of ['lantern', 'gate', 'writer', 'secret-plans', id, chat, t.config.guildId, t.config.ownerUserId, phone]) expect(seen).not.toContain(word)
  const words = unlock(one!.body.w)
  expect(words).toMatchObject({ v: 1, kind: 'mention', title: 'writer in #secret-plans', body: '@you the gate opens with lantern', channel_id: chat, message_id: id, alert_id: expect.any(String) })
  expect(() => unlock(one!.body.w, deviceKeys())).toThrow()
  // Apple took it; whether the phone has it, only the phone can say.
  expect(await owed()).toHaveLength(1)
  const app = await connect({ shown: [String(words['alert_id'])] })
  expect(app.alerts).toEqual([])
  expect(await owed()).toEqual([])
})

test('an app that iOS woke while he is away is not him: his alert comes through Apple, and he is not shown as here', async () => {
  await asked()
  const me = t.config.ownerUserId, presence = () => t.hub.presence.visibleDevices(me).has(phone)
  // It is on the line, and has not said a word yet.
  const woken = await appSocket(t.hub, phone)
  open.push(woken)
  expect(presence()).toBe(false)
  await say(`${you()} first`)
  expect(taken).toHaveLength(1)
  expect(woken.alerts).toEqual([])
  // It stands on the chat he left it on, which its page showed last.
  woken.say('alerts.hello', { v: 1, shown: [] })
  woken.focus(chat, false)
  await waitFor(() => woken.alerts.length === 1)
  expect([presence(), t.hub.events.inFront(phone), t.hub.events.reading(me, chat).size]).toEqual([false, false, 0])
  await new Promise((r) => setTimeout(r, 3000))
  await say(`${you()} second`)
  expect(taken).toHaveLength(2)
  expect(unlock(taken[1]!.body.w)).toMatchObject({ body: '@you second' })
  expect(woken.alerts).toHaveLength(1)
  // He opens it.
  woken.focus(chat, true)
  await waitFor(presence)
}, 20_000)

test('what Apple did not bring is told by the hub when the phone is back', async () => {
  await asked()
  await say(`${you()} first`)
  const other = (await t.hub.twin.simulateChannelCreate({ name: 'other', guildId: t.config.guildId })).id
  t.hub.access.invalidate()
  await say(`${you()} second`, other)
  // Apple kept only the newest for a phone that was off.
  const app = await connect({ shown: [String(unlock(taken[1]!.body.w)['alert_id'])] })
  expect(app.alerts.map((a) => a.body)).toEqual(['@you first'])
  await waitFor(async () => (await owed()).length === 0)
})

test('an app in front is told directly; when it does not answer, Apple brings it after all; one behind another window goes to Apple', async () => {
  await asked()
  const awake = await connect({ front: true })
  await say(`${you()} are you there?`)
  await new Promise((r) => setTimeout(r, 400))
  expect(awake.alerts).toHaveLength(1)
  expect(taken).toEqual([])
  await awake.end()

  await new Promise((r) => setTimeout(r, 3000))
  const asleep = await connect({ front: true, asleep: true })
  await say(`${you()} hello?`)
  expect(asleep.alerts).toHaveLength(1)
  await waitFor(() => taken.length === 1)
  // The same alert, so the phone can tell.
  expect(unlock(taken[0]!.body.w)).toMatchObject({ body: '@you hello?', alert_id: asleep.alerts[0]!.alert_id })
  await asleep.end()

  await new Promise((r) => setTimeout(r, 3000))
  const behind = await connect({ front: false })
  behind.alerts.length = 0
  await say(`${you()} and now?`)
  expect(behind.alerts).toEqual([])
  expect(taken).toHaveLength(2)
}, 20_000)

test('while Apple is busy or out of reach it is asked again, unless the alert is settled by then', async () => {
  await asked()
  const again = vi.spyOn(t.hub.notifications.owed, 'throughApple')
  answers = [{ status: 503, reason: 'ServiceUnavailable' }]
  await say(`${you()} later then`)
  expect(taken).toEqual([])
  expect(again).toHaveBeenCalledTimes(1)
  // The hub words it afresh: the message was edited while it waited.
  await waitFor(() => taken.length === 1, { timeout: 8000 })
  expect(unlock(taken[0]!.body.w)['body']).toBe('@you later then')
  expect(again).toHaveBeenCalledTimes(1)

  await new Promise((r) => setTimeout(r, 3000))
  answers = [{ status: 0 }]
  const id = await say(`${you()} read on the desk`)
  expect(again).toHaveBeenCalledTimes(2)
  await t.hub.store.markRead(t.config.ownerUserId, [[chat, id]])
  await new Promise((r) => setTimeout(r, 5500))
  expect(taken).toHaveLength(1)
  again.mockRestore()
}, 30_000)

test('an address Apple no longer knows is dropped; the other device still gets its alert', async () => {
  await asked()
  const tablet = (await t.hub.store.createDevice('tablet', null, 'app')).id
  const theirs = deviceKeys()
  await t.hub.store.setPushSubscription(tablet, { endpoint: `${hosts.sandbox}/3/device/${token(2)}`, p256dh: theirs.p256dh, auth: theirs.auth })
  answers = [{ status: 410, reason: 'Unregistered' }]
  await say(`${you()} to both`)
  expect(taken.map((x) => x.path)).toEqual([`/3/device/${token(2)}`])
  expect(unlock(taken[0]!.body.w, theirs)['body']).toBe('@you to both')
  expect((await t.hub.store.pushSubscriptions()).map((s) => s.deviceId)).toEqual([tablet])
  await t.hub.store.revokeDevice(tablet)
})

test('a call rings an app that is closed the way Apple has for calls, with not a word of it to be read on the way; without that way it comes as an alert', async () => {
  const me = t.config.ownerUserId, dm = (await t.hub.dms.between(me, writer)).id, calls = async () => (await t.hub.store.pushSubscriptions()).find((s) => s.deviceId === phone)?.calls
  const rung = async () => {
    taken.length = 0
    const guest = t.hub.voice.guest(writer, dm, { mute: false, deaf: false, ring: true }, () => {})
    await waitFor(() => t.hub.dmCalls.rings(dm, me))
    await settle()
    const until = t.hub.dmCalls.until(dm), first = [...taken]
    guest.leave()
    await waitFor(() => !t.hub.dmCalls.rings(dm, me))
    await settle()
    return { first, until, later: taken.slice(first.length) }
  }
  await asked()
  // An app that knows of no such address.
  expect((await rung()).first.map((x) => [x.path, x.headers['apns-push-type']])).toEqual([[`/3/device/${token()}`, 'alert']])

  const app = await connect({ front: true })
  app.say('alerts.address', { ...address(), calls: token(5) })
  await waitFor(async () => (await calls()) === `${hosts.sandbox}/3/device/${token(5)}`)
  await app.end()
  const { first, until, later } = await rung()
  expect(first).toHaveLength(1)
  const [one] = first
  expect(one!.path).toBe(`/3/device/${token(5)}`)
  expect(one!.headers).toMatchObject({ 'apns-topic': 'dev.xipz.vocorum.voip', 'apns-push-type': 'voip', 'apns-priority': '10' })
  expect(Number(one!.headers['apns-expiration']) - Date.now() / 1000).toBeLessThan(46)
  expect(one!.body.aps).toEqual({})
  for (const word of ['writer', 'calling', dm, me, phone]) expect(one!.text + JSON.stringify(one!.headers)).not.toContain(word)
  expect(unlock(one!.body.w)).toMatchObject({ kind: 'call', channel_id: dm, message_id: expect.any(String), ring: { name: 'writer', until } })
  // Nothing but what rings may go that way: that it was missed is an alert, and so is a message.
  await say(`${you()} and a message`)
  expect([...later, taken.at(-1)!].map((x) => [x.path, x.headers['apns-push-type']])).toEqual([[`/3/device/${token()}`, 'alert'], [`/3/device/${token()}`, 'alert']])

  // Apple is busy: asked again, and it still rings there.
  answers = [{ status: 503, reason: 'ServiceUnavailable' }]
  taken.length = 0
  const guest = t.hub.voice.guest(writer, dm, { mute: false, deaf: false, ring: true }, () => {})
  await waitFor(() => taken.length === 1, { timeout: 9000 })
  expect(taken[0]!.path).toBe(`/3/device/${token(5)}`)
  guest.leave()
  await settle()

  // Apple's key is not good for calls: this one comes as an alert, and so does all else after it.
  answers = [{ status: 403, reason: 'Forbidden' }]
  const signedIn = taken[0]!.headers.authorization, alert = (await rung()).first
  expect(alert.map((x) => [x.path, x.headers.authorization])).toEqual([[`/3/device/${token()}`, signedIn]])
  expect(await t.hub.notifications.appleHealth()).toEqual(['ready'])

  // The same iPhone, signed in again under a new address for its alerts: it rings once, for whoever is in now.
  const again = (await t.hub.store.createDevice('phone again', null, 'app')).id, where = (await t.hub.store.pushSubscriptions()).find((s) => s.deviceId === phone)!
  await t.hub.store.setPushSubscription(again, { ...deviceKeys(), endpoint: `${hosts.sandbox}/3/device/${token(6)}`, calls: where.calls })
  expect((await t.hub.store.pushSubscriptions()).map((s) => [s.deviceId, s.calls])).toEqual(expect.arrayContaining([[phone, null], [again, where.calls]]))
  await t.hub.store.revokeDevice(again)
  await t.hub.store.setPushSubscription(phone, where)

  // Apple knows that address no longer: he hears of this very call by an alert, and his alerts stay.
  answers = [{ status: 410, reason: 'Unregistered' }]
  expect((await rung()).first.map((x) => x.path)).toEqual([`/3/device/${token()}`])
  expect(await calls()).toBeNull()
}, 60_000)

test('nothing goes to Apple when the settings, Do Not Disturb, @silent or access say no', async () => {
  await asked()
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'nothing', muted_until: null })
  await say(`${you()} silenced`)
  await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: null, muted_until: null })
  await say('a plain line')
  await t.hub.presence.choose(t.config.ownerUserId, { status: 'dnd' })
  await say(`${you()} do not disturb`)
  await t.hub.presence.choose(t.config.ownerUserId, { status: 'online' })
  const listed = vi.spyOn(t.hub.access, 'listed').mockResolvedValue(false)
  await say(`${you()} out of reach`)
  listed.mockRestore()
  expect(taken).toEqual([])
  expect(await owed()).toEqual([])
})

test('an address is taken as Apple gives it, moves with the app and is taken back', async () => {
  await asked()
  const app = await connect({ front: true })
  const at = async () => (await t.hub.store.pushSubscriptions()).find((s) => s.deviceId === phone)?.endpoint
  for (const bad of [{ token: 'https://evil.example/x' }, { token: '../../x' }, { service: 'elsewhere' }, { p256dh: 'short' }, { auth: '' }, { token: 7 }]) app.say('alerts.address', { ...address(3), ...bad })
  await settle()
  expect(await at()).toBe(`${hosts.sandbox}/3/device/${token()}`)
  app.say('alerts.address', { ...address(3), service: 'production' })
  await waitFor(async () => (await at()) === `${hosts.production}/3/device/${token(3)}`)
  app.say('alerts.address', null)
  await waitFor(async () => (await at()) === undefined)
  expect(APPLE_HOSTS).toEqual({ sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' })
})

test('every alert is as long as any other, however much it says, and fits what Apple takes', () => {
  const k = deviceKeys()
  const long = lock({ kind: 'mention', title: '日'.repeat(400), body: '𝄞"\n'.repeat(400), channel_id: '1' }, k)
  expect(lock({ body: '' }, k)).toHaveLength(long.length)
  expect(JSON.stringify({ aps: { alert: 'New message', 'mutable-content': 1, sound: 'default' }, w: long.toString('base64') }).length).toBeLessThan(4096)
  const words = unlock(long.toString('base64'), k)
  expect(String(words['title'])).toMatch(/^日+$/)
  expect(words['channel_id']).toBe('1')
})

test('signs in with the key as Apple asks, once for many alerts', async () => {
  await asked()
  await say(`${you()} one`)
  const other = (await t.hub.twin.simulateChannelCreate({ name: 'other', guildId: t.config.guildId })).id
  t.hub.access.invalidate()
  await say(`${you()} two`, other)
  const [scheme, jwt] = String(taken[0]!.headers['authorization']).split(' ')
  const [header, claims, signature] = jwt!.split('.')
  expect(scheme).toBe('bearer')
  expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'ES256', kid: KEY })
  expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({ iss: TEAM, iat: expect.any(Number) })
  expect(crypto.verify('sha256', Buffer.from(`${header}.${claims}`), { key: real.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true)
  expect(taken[1]!.headers['authorization']).toBe(taken[0]!.headers['authorization'])
})

test('a key Apple refuses stops the sending and is said in Setup and health; a new one works at once', async () => {
  await asked()
  const health = async () => (await t.hub.notifications.appleHealth()).join()
  expect(await health()).toBe('ready')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  answers = [{ status: 403, reason: 'InvalidProviderToken' }]
  await say(`${you()} refused`)
  expect(await health()).toBe('refused')
  expect(appleRows(['refused'])).toEqual([{ id: 'apple-push', group: 'hub', state: 'problem', title: 'Alerts on iPhone and iPad', line: 'Apple refused the key. Make a new one and add it again.', commands: ['vocorum apple-key add <AuthKey_….p8> --team <TEAM ID>'] }])
  await say(`${you()} and not asked again`, (await t.hub.twin.simulateChannelCreate({ name: 'other', guildId: t.config.guildId })).id)
  expect(taken).toEqual([])
  expect(said.mock.calls.filter(([line]) => String(line).includes('[apple push]'))).toHaveLength(1)
  said.mockRestore()
  keepAppleKey(t.paths.applePush, 'sandbox', download, { team: TEAM })
  expect(await health()).toBe('ready')
})

// The hub's clock may have been wrong when Apple refused, as after a power cut: the key itself is good.
test('a refused key is tried again an hour later, and one that works then is no longer called refused', async () => {
  const dir = path.join(downloads, 'again')
  keepAppleKey(dir, 'sandbox', download, { team: TEAM })
  const sender = new ApplePush(dir, hosts)
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const start = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(start)
  const began = performance.now(), ran = vi.spyOn(performance, 'now').mockReturnValue(began)
  const after = (minutes: number, clock = 0) => { ran.mockReturnValue(began + minutes * 60_000); now.mockReturnValue(start + (minutes + clock) * 60_000); return sender.send({ endpoint: appleAddress('sandbox', token(), hosts), ...keys } as PushTarget, { body: 'x' }, 60_000) }
  answers = [{ status: 403, reason: 'InvalidProviderToken' }, { status: 403, reason: 'InvalidProviderToken' }]
  expect(await after(0)).toBe('refused')
  expect(await after(59)).toBe('refused')
  expect(answers).toHaveLength(1)
  expect(await after(61)).toBe('refused')
  expect(answers).toHaveLength(0)
  expect(sender.state('sandbox')).toBe('refused')
  expect(await after(120)).toBe('refused')
  expect(said).toHaveBeenCalledTimes(1)
  expect(await after(122)).toBe('sent')
  expect(sender.state('sandbox')).toBe('ready')
  // The clock is set right in the meantime: at once.
  answers = [{ status: 403, reason: 'InvalidProviderToken' }]
  expect(await after(123)).toBe('refused')
  expect(await after(124)).toBe('refused')
  expect(await after(124, -10)).toBe('sent')
  sender.close()
  now.mockRestore()
  ran.mockRestore()
  said.mockRestore()
})

test('the key file: only the hub may read it, only a real one is used, and nothing of it is ever said', async () => {
  const dir = path.join(downloads, 'hub')
  const lines: string[] = []
  const said = vi.spyOn(console, 'error').mockImplementation((...words) => { lines.push(words.join(' ')) })
  const sender = new ApplePush(dir, hosts)
  expect(sender.state('sandbox')).toBe('none')
  expect(() => keepAppleKey(dir, 'sandbox', download, { team: 'short' })).toThrow('team id')
  const wrong = path.join(downloads, 'AuthKey_WRONG12345.p8')
  fs.writeFileSync(wrong, 'not a key')
  expect(() => keepAppleKey(dir, 'sandbox', wrong, { team: TEAM })).toThrow("not Apple's key")
  fs.writeFileSync(wrong, crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }))
  expect(() => keepAppleKey(dir, 'sandbox', wrong, { team: TEAM })).toThrow('not one for push')
  expect(fs.existsSync(dir)).toBe(false)

  expect(keepAppleKey(dir, 'sandbox', download, { team: TEAM })).toBe(KEY)
  const file = path.join(dir, 'sandbox.p8')
  expect(sender.state('sandbox')).toBe('ready')
  expect(sender.state('production')).toBe('none')
  if (process.platform !== 'win32') {
    expect([fs.statSync(dir).mode & 0o777, fs.statSync(file).mode & 0o777]).toEqual([0o700, 0o600])
    fs.chmodSync(file, 0o640)
    expect(sender.state('sandbox')).toBe('open to others')
    fs.chmodSync(file, 0o600)
  }
  fs.writeFileSync(file, 'damaged')
  expect(sender.state('sandbox')).toBe('unreadable')
  dropAppleKey(dir, 'sandbox')
  expect(sender.state('sandbox')).toBe('none')
  said.mockRestore()
  for (const part of pem.split('\n').filter((l) => l && !l.startsWith('---'))) expect(lines.join('\n')).not.toContain(part)
  expect(lines.join('\n')).not.toContain('damaged')
})

test('no backup holds the key', async () => {
  const to = path.join(downloads, 'backup')
  await backup(t.paths, to)
  expect(fs.existsSync(path.join(to, 'vapid.json'))).toBe(true)
  const all = fs.readdirSync(to, { recursive: true }).map(String)
  expect(all.filter((name) => /apple|\.p8/.test(name))).toEqual([])
})

test('the test alert of a phone with its app closed goes through Apple too', async () => {
  await asked()
  expect(await t.hub.notifications.pushAll({ kind: 'mention', title: 'Vocorum', body: 'Notifications work on phone.', tag: 'test', url: '/', channel_id: '', guild_id: null, message_id: null }, { deviceId: phone })).toEqual({ sent: 1, failed: 0 })
  expect(unlock(taken[0]!.body.w)).toMatchObject({ v: 1, alert_id: expect.stringMatching(/./), kind: 'mention', body: 'Notifications work on phone.', sound: 'default' })
  expect(await owed()).toEqual([])
})

test('the red number goes locked with each alert, and quietly when what counts makes no sound or was read elsewhere; an app that does not show it hears none', async () => {
  const says = async (badge?: number) => {
    const app = await appSocket(t.hub, phone)
    open.push(app)
    app.say('alerts.hello', { v: 1, shown: [], badge })
    app.say('alerts.address', address())
    app.focus(null, true, { id: `page-${badge}`, beside: 1, threads: [] })
    await waitFor(async () => (await t.hub.store.pushSubscriptions()).some((s) => s.deviceId === phone))
    await app.end()
    taken.length = 0
  }
  const silent = async () => {
    await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: 'nothing', muted_until: null })
    await say(`${you()} look`)
    await t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, { level: null, muted_until: null })
  }
  await says()
  await silent()
  await new Promise((r) => setTimeout(r, 700))
  expect(taken).toHaveLength(0)
  const { times } = t.hub.iconNumbers, usual = { ...times }
  Object.assign(times, { gather: 600_000, apart: 0, beside: 10_000 })
  const minuteIsOver = () => {
    times.gather = 0
    t.hub.iconNumbers.changed(t.config.ownerUserId, 0)
  }
  await says(1)
  // Two in a row are one push.
  await silent()
  await silent()
  await new Promise((r) => setTimeout(r, 1000))
  expect(taken).toHaveLength(0)
  minuteIsOver()
  await waitFor(() => taken.length === 1)
  // The other tests' stand unread too, and one thing of the page's own.
  const { access, iconNumbers, search, store } = t.hub, me = t.config.ownerUserId
  const waiting = async () => 1 + (await search.unread(me, await store.readState(me), new Set((await access.view(me)).listed.keys()))).length
  const waits = await waiting()
  // Nothing that could be read on the way: only that something came.
  expect(taken[0]!.body).toEqual({ aps: { 'content-available': 1 }, w: expect.any(String) })
  expect(taken[0]!.headers).toMatchObject({ 'apns-push-type': 'background', 'apns-priority': '5', 'apns-collapse-id': 'number' })
  expect(unlock(taken[0]!.body.w)).toEqual({ v: 1, alert_id: expect.any(String), badge: waits, order: expect.any(Number) })
  // An alert that comes before the push takes the number along, and there is no push.
  times.gather = 600_000
  await silent()
  const id = await say(`${you()} and this`)
  await waitFor(() => taken.length === 2)
  expect(unlock(taken[1]!.body.w)).toMatchObject({ kind: 'mention', badge: waits + 2 })
  minuteIsOver()
  await new Promise((r) => setTimeout(r, 1000))
  expect(taken).toHaveLength(2)
  // Read on another device: the number goes down and that alert is over, but iOS is not asked again so soon.
  const read = async () => {
    await store.markRead(me, [[chat, id]])
    t.hub.events.send('MESSAGE_ACK', { channel_id: chat, message_id: id, manual: false }, { userId: me })
    await new Promise((r) => setTimeout(r, 700))
  }
  times.apart = 600_000
  await read()
  expect(taken).toHaveLength(2)
  times.apart = 0
  await read()
  await waitFor(() => taken.length === 3)
  expect(unlock(taken[2]!.body.w)).toMatchObject({ badge: await waiting(), read: { [chat]: id } })
  expect(await waiting()).toBeLessThan(waits)
  // Marked unread again there: what stands on the phone is not over.
  // Held until all of it is counted: one push, not one for each half.
  times.gather = 600_000
  t.hub.events.send('MESSAGE_ACK', { channel_id: chat, message_id: id, manual: true }, { userId: me })
  await silent()
  minuteIsOver()
  await waitFor(() => taken.length === 4)
  expect(unlock(taken[3]!.body.w)).not.toHaveProperty('read')
  // Each newer than the one before, whatever way it went.
  const orders = taken.map((one) => Number(unlock(one.body.w)['order']))
  expect(orders).toEqual([...new Set(orders)].sort((a, b) => a - b))
  // What it set meanwhile is kept beside what was sent; nothing else it says is.
  const lines = vi.spyOn(t.hub.telemetry, 'hubLine')
  await iconNumbers.here({ deviceId: phone, userId: me } as never, true, [[orders[3], 1_700_000_000_000], ['x', 1], [1], 'y'])
  expect(lines.mock.calls.filter(([, , line]) => line['s'] === 'set')).toEqual([[me, phone, { k: 'number', s: 'set', order: orders[3], ms: 1_700_000_000_000 }]])
  lines.mockRestore()
  Object.assign(times, usual)
  // What stands on the phone is known after a restart too, and what comes then is newer, also with a clock set back.
  const again = new IconNumbers(t.hub)
  await again.start()
  const back = vi.spyOn(Date, 'now').mockReturnValue(1000)
  expect((again as unknown as { devices: Map<string, { pushed: unknown }> }).devices.get(phone)!.pushed).toEqual({ badge: expect.any(Number), order: orders[3] })
  expect((await again.of(me)).get(phone)!.order).toBeGreaterThan(orders[3]!)
  back.mockRestore()
  again.stop()
})

test('a page that is back before its number was looked up counts itself again; an alert the open app showed is over once read elsewhere', async () => {
  const { iconNumbers, store } = t.hub, me = t.config.ownerUserId
  type Kept = { pushed: unknown; alerted: Set<string>; read: Map<string, string> }
  const c = { deviceId: phone, userId: me, visible: false }
  await iconNumbers.here(c as never, true)
  const kept = () => (iconNumbers as unknown as { devices: Map<string, Kept> }).devices.get(phone)!
  await iconNumbers.page({ ...c, visible: true } as never, undefined)
  const away = iconNumbers.page(c as never, undefined)
  c.visible = true
  await away
  expect(kept().pushed).toBe(null)
  c.visible = false
  await iconNumbers.page(c as never, undefined)
  expect(kept().pushed).toEqual({ badge: expect.any(Number), order: expect.any(Number) })
  const app = await appSocket(t.hub, phone)
  open.push(app)
  app.say('alerts.hello', { v: 1, shown: [], badge: 1 })
  app.focus(null, true)
  // A line counts as in front before its app has said a word: only its own word counts here.
  await waitFor(() => kept().pushed === null)
  const id = await say(`${you()} look`)
  // It may be told first what it was still owed.
  await waitFor(() => app.alerts.some((a) => a.message_id === id) && kept().alerted.has(chat))
  // The open page says its focus again, which it does each time something else waits: he has not read that chat by it.
  app.focus(null, true)
  await waitFor(() => kept().pushed === null)
  app.focus(null, false)
  await waitFor(() => kept().pushed !== null)
  await store.markRead(me, [[chat, id]])
  t.hub.events.send('MESSAGE_ACK', { channel_id: chat, message_id: id, manual: false }, { userId: me })
  expect(kept().read.get(chat)).toBe(id)
  // Also when the hub starts again before the phone could be told.
  const again = new IconNumbers(t.hub), known = (again as unknown as { devices: Map<string, Kept> }).devices
  await again.start()
  expect(known.get(phone)!.read).toEqual(new Map([[chat, id]]))
  again.stop()
  // The page takes away itself what is over.
  await iconNumbers.page({ ...c, visible: true } as never, undefined)
  await again.start()
  expect(known.get(phone)!.read.size).toBe(0)
  again.stop()
})

test('of many alerts the hub remembers those that came last', async () => {
  const { iconNumbers, store } = t.hub
  await iconNumbers.here({ deviceId: phone, userId: t.config.ownerUserId } as never, true)
  const device = (iconNumbers as unknown as { devices: Map<string, { alerted: Set<string> }> }).devices.get(phone)!
  iconNumbers.showed(phone, chat)
  for (let n = 1; n < 200; n++) iconNumbers.showed(phone, `other-${n}`)
  const written = vi.spyOn(store.db, 'execute')
  iconNumbers.showed(phone, chat)
  expect(written).not.toHaveBeenCalled()
  written.mockRestore()
  iconNumbers.showed(phone, 'one-more')
  expect(device.alerted.size).toBe(200)
  expect(device.alerted.has(chat)).toBe(true)
  expect(device.alerted.has('other-1')).toBe(false)
})

test('the alert of a chat that is deleted, or that he may no longer see, goes with the next number; a list that cannot be read ends none', async () => {
  await asked()
  const { access, iconNumbers, store, twin } = t.hub, me = t.config.ownerUserId
  await iconNumbers.here({ deviceId: phone, userId: me } as never, true)
  const { times } = iconNumbers, usual = { ...times }
  const kept = () => (iconNumbers as unknown as { devices: Map<string, { alerted: Set<string>; read: Map<string, string> }> }).devices.get(phone)!
  const channel = async (name: string) => (await twin.simulateChannelCreate({ name, guildId: t.config.guildId })).id
  const stays = await channel('stays'), hidden = await channel('hidden')
  access.invalidate()
  // One more waits without an alert, so a number goes by itself; what it says is read.
  const next = async () => {
    taken.length = 0
    await store.setNotificationSetting(me, stays, { level: 'nothing', muted_until: null })
    await say(`${you()} look`, stays)
    await store.setNotificationSetting(me, stays, { level: null, muted_until: null })
    iconNumbers.changed(me, 0)
    await waitFor(() => taken.length > 0)
    expect(taken[0]!.headers['apns-push-type']).toBe('background')
    return { read: unlock(taken[0]!.body.w)['read'] as Record<string, string> | undefined }
  }
  const real = access.view.bind(access), view = vi.spyOn(access, 'view')
  try {
    Object.assign(times, { gather: 0, apart: 0, beside: 10_000 })
    const last = await say(`${you()} look`)
    for (const where of [hidden, stays]) await say(`${you()} look`, where)
    await waitFor(() => kept().alerted.size === 3)
    // The number is counted from the true list, and only then the list fails: once with an error, once without a server.
    const of = iconNumbers.of.bind(iconNumbers)
    for (const fails of [async () => { throw new Error('changing') }, async () => ({ ...(await real(me)), guilds: new Map(), channels: new Map(), listed: new Map() })]) {
      const counted = vi.spyOn(iconNumbers, 'of').mockImplementation(async (userId) => {
        view.mockImplementation(real)
        const numbers = await of(userId)
        view.mockImplementation(fails)
        return numbers
      })
      expect((await next()).read).toBeUndefined()
      counted.mockRestore()
      view.mockImplementation(real)
      expect([...kept().alerted]).toEqual([chat, hidden, stays])
    }
    view.mockImplementation(async (userId) => {
      const whole = await real(userId)
      return { ...whole, listed: new Map([...whole.listed].filter(([id]) => id !== hidden)) }
    })
    await twin.simulateChannelDelete({ channelId: chat })
    access.invalidate()
    const { read } = await next()
    expect(Object.keys(read!)).toEqual([chat, hidden])
    expect([...kept().alerted]).toEqual([stays])
    // He may get it back: what comes then is not over.
    const later = await say('later', stays)
    for (const upTo of Object.values(read!)) {
      expect(BigInt(upTo)).toBeGreaterThan(BigInt(last))
      expect(BigInt(upTo)).toBeLessThan(BigInt(later))
    }
  } finally {
    view.mockRestore()
    Object.assign(times, usual)
  }
})

test('the alert of a message that was deleted goes once nothing else in its chat is unread, and stays while an agent there waits', async () => {
  const { iconNumbers, store, twin } = t.hub, me = t.config.ownerUserId
  await iconNumbers.here({ deviceId: phone, userId: me } as never, true)
  const kept = (iconNumbers as unknown as { devices: Map<string, { alerted: Set<string>; read: Map<string, string> }> }).devices.get(phone)!
  const first = await say(`${you()} one`), second = await say(`${you()} two`), beyond = (id: string) => BigInt(kept.read.get(chat) ?? 0) > BigInt(id)
  iconNumbers.showed(phone, chat)
  await twin.mirrorMessageDelete(second)
  await settle()
  // The first is still unread.
  expect(kept.alerted.has(chat)).toBe(true)
  const reads = async (id: string) => { await store.markRead(me, [[chat, id]]); t.hub.events.send('MESSAGE_ACK', { channel_id: chat, message_id: id, manual: false }, { userId: me }) }
  await reads(first)
  await waitFor(() => beyond(second))
  const third = await say(`${you()} three`)
  iconNumbers.showed(phone, chat)
  await twin.mirrorMessageDelete(third)
  await waitFor(() => beyond(third))
  expect(kept.alerted.has(chat)).toBe(false)
  const fourth = await say(`${you()} four`)
  iconNumbers.showed(phone, chat)
  const waits = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ id: chat, state: 'waiting', since: 'now' }] as never)
  try {
    await twin.mirrorMessageDelete(fourth)
    await settle()
    expect(kept.alerted.has(chat)).toBe(true)
  } finally { waits.mockRestore() }
})

test('an alert of a chat made while the list is read is not taken for one of a chat that is gone', async () => {
  const { access, iconNumbers } = t.hub, me = t.config.ownerUserId
  await iconNumbers.here({ deviceId: phone, userId: me } as never, true)
  type Kept = { alerted: Set<string>; read: Map<string, string> }
  const its = iconNumbers as unknown as { devices: Map<string, Kept>; gone(id: string, device: Kept): Promise<void> }, device = its.devices.get(phone)!
  iconNumbers.showed(phone, 'gone')
  const list = await access.view(me), view = vi.spyOn(access, 'view').mockImplementation(async () => {
    iconNumbers.showed(phone, 'made-meanwhile')
    return list
  })
  try {
    await its.gone(phone, device)
  } finally {
    view.mockRestore()
  }
  expect([...device.alerted]).toEqual(['made-meanwhile'])
  expect([...device.read.keys()]).toEqual(['gone'])
})

test('an alert waits for no number that is slow or cannot be told, and what an app has shown is taken in without one', async () => {
  await asked()
  const { iconNumbers, notifications } = t.hub
  for (const slow of [() => new Promise<never>(() => {}), async () => { throw new Error('no room') }]) {
    const of = vi.spyOn(iconNumbers, 'of').mockImplementation(slow)
    // Each in a chat of its own: a second alert of one chat right after the first is held back.
    const room = (await t.hub.twin.simulateChannelCreate({ name: 'room', guildId: t.config.guildId })).id
    t.hub.access.invalidate()
    const began = performance.now()
    await say(`${you()} look`, room)
    await waitFor(() => taken.length === 1)
    expect(performance.now() - began).toBeLessThan(3000)
    expect(unlock(taken.splice(0)[0]!.body.w)).not.toHaveProperty('badge')
    of.mockRestore()
  }
  const here = vi.spyOn(iconNumbers, 'here').mockRejectedValue(new Error('no room')), given = vi.spyOn(notifications.owed, 'given')
  await notifications.fromApp({ deviceId: phone, userId: t.config.ownerUserId } as never, 'alerts.hello', { v: 1, badge: 1, shown: ['one'] })
  expect(given).toHaveBeenCalledWith(phone, ['one'])
  here.mockRestore()
  given.mockRestore()
})
