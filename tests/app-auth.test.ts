// Vocorum apps: a device key in the OS keychain instead of a passkey, bearer
// sessions instead of cookies, and notifications over the app's socket.

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { appleAddress } from '../src/apple-push.ts'
import { APP_APPROVE_PREFIX, APP_LOGIN_PREFIX } from '../src/auth.ts'
import { readSecret } from '../src/config.ts'
import { appPairLink } from '../src/private-listener.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub, 'browser')
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

// The app's side: only the network gate's header, never an Origin or a cookie.
type Reply = Omit<Response, 'json'> & { json(): Promise<any> }
const app = (path: string, init: { method?: string; json?: unknown; token?: string; headers?: Record<string, string> } = {}): Promise<Reply> =>
  fetch(`${t.hub.localUrl}${path}`, {
    method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    headers: { 'tailscale-user-login': LOGIN, ...(init.json !== undefined && { 'content-type': 'application/json' }), ...(init.token && { authorization: `Bearer ${init.token}` }), ...init.headers },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  })

function deviceKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  return { privateKey, raw: (publicKey.export({ format: 'jwk' }).x as string) }
}

async function signIn(keyId: string, privateKey: crypto.KeyObject) {
  const { challengeId, challenge } = await (await app('/client/auth/app/challenge', { json: {} })).json()
  const signature = crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), privateKey).toString('base64url')
  return app('/client/auth/app/login', { json: { challengeId, keyId, signature } })
}

test('an app pairs with a code and a device key, then signs a challenge for a 12-hour bearer token', async () => {
  const key = deviceKey()
  const code = await t.hub.store.createPairing('desktop app')
  expect((await app('/client/auth/app/register', { json: { code, publicKey: 'short' } })).status).toBe(400)
  expect((await app('/client/auth/app/register', { json: { code: 'WRONGCODE1', publicKey: key.raw } })).status).toBe(403)
  const registered = await app('/client/auth/app/register', { json: { code, publicKey: key.raw } })
  expect(registered.status).toBe(200)
  expect(registered.headers.get('set-cookie')).toBeNull()
  const { device, keyId } = await registered.json()
  expect(device.name).toBe('desktop app')
  // Single use, like passkey pairing.
  expect((await app('/client/auth/app/register', { json: { code, publicKey: deviceKey().raw } })).status).toBe(403)

  // A signature by another key, a reused challenge, an unknown key: refused.
  const other = deviceKey()
  expect((await signIn(keyId, other.privateKey)).status).toBe(403)
  const { challengeId, challenge } = await (await app('/client/auth/app/challenge', { json: {} })).json()
  const signature = crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), key.privateKey).toString('base64url')
  const login = await app('/client/auth/app/login', { json: { challengeId, keyId, signature } })
  expect(login.status).toBe(200)
  expect(login.headers.get('set-cookie')).toBeNull()
  const session = await login.json()
  expect(session.device).toEqual(device)
  expect(session.expiresAt - Date.now()).toBeGreaterThan(11.9 * 3600_000)
  expect(session.expiresAt - Date.now()).toBeLessThanOrEqual(12 * 3600_000)
  expect((await app('/client/auth/app/login', { json: { challengeId, keyId, signature } })).status).toBe(400)
  expect((await signIn('unknown-key', key.privateKey)).status).toBe(403)

  // The bearer works on reads and writes without an Origin, and never sets a cookie.
  const token = session.token as string
  expect((await (await app('/client/auth/status', { token })).json())).toMatchObject({ signedIn: true, device })
  const state = await app('/client/state', { token })
  expect(state.status).toBe(200)
  expect(state.headers.get('set-cookie')).toBeNull()
  const sent = await app(`/client/channels/${general.id}/messages`, { token, json: { content: 'from the app' } })
  expect(sent.status).toBe(200)
  const form = new FormData()
  form.append('file', new Blob(['app file'], { type: 'text/plain' }), 'app.txt')
  const upload = await (await fetch(`${t.hub.localUrl}/client/uploads`, { method: 'POST', headers: { 'tailscale-user-login': LOGIN, authorization: `Bearer ${token}` }, body: form })).json()
  const file = await app((upload as { url: string }).url.split('?')[0]!, { token })
  expect(await file.text()).toBe('app file')

  // The devices list marks it as an app.
  const listed = (await (await app('/client/devices', { token })).json()).devices.find((d: { id: string }) => d.id === device.id)
  expect(listed).toMatchObject({ kind: 'app', current: true })

  // Logging out ends that session only.
  expect((await app('/client/auth/logout', { token, json: {} })).status).toBe(200)
  expect((await app('/client/state', { token })).status).toBe(401)
  expect((await signIn(keyId, key.privateKey)).status).toBe(200)

  // Revoked: no new session.
  await t.hub.store.revokeDevice(device.id)
  expect((await signIn(keyId, key.privateKey)).status).toBe(403)
})

test('a bearer and a cookie never stand in for each other', async () => {
  const key = deviceKey()
  const { keyId } = await (await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('laptop app'), publicKey: key.raw } })).json()
  const { token } = await (await signIn(keyId, key.privateKey)).json()
  const cookieToken = phone.cookie!.split('=')[1]!
  // A browser session token sent as a bearer, and an app token sent as the cookie.
  expect((await app('/client/state', { token: cookieToken })).status).toBe(401)
  expect((await app('/client/state', { headers: { cookie: `__Host-hub_session=${token}` } })).status).toBe(401)
  // With a bearer, cookies are ignored: a bad bearer plus a good cookie is not signed in.
  expect((await app('/client/state', { token: 'x'.repeat(43), headers: { cookie: phone.cookie! } })).status).toBe(401)
  expect((await app('/client/state', { headers: { authorization: 'Bearer', cookie: phone.cookie! } })).status).toBe(401)
  // Cookie requests still need the Origin check.
  expect((await app(`/client/channels/${general.id}/messages`, { headers: { cookie: phone.cookie! }, json: { content: 'no origin' } })).status).toBe(403)
  // Passkey routes do not take a bearer.
  expect((await app('/client/auth/login/options', { token, json: {} })).status).toBe(400)
})

test('apps get notifications on their socket: NOTIFY when nothing is in front, marked as push while connected', async () => {
  const key = deviceKey()
  const { device, keyId } = await (await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('tray app'), publicKey: key.raw } })).json()
  const { token } = await (await signIn(keyId, key.privateKey)).json()
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN } })
  const events: Array<{ t: string; d: Record<string, unknown> }> = []
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))))
  await new Promise((resolve) => ws.once('open', resolve))
  const listed = async () => (await (await app('/client/devices', { token })).json()).devices.find((d: { id: string }) => d.id === device.id)
  expect(await listed()).toMatchObject({ kind: 'app', online: true, push: true })
  expect((await listed()).app).toBeUndefined()

  // Minimised: the mention arrives as NOTIFY, with the push payload. The app says what it is with its focus.
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '0.2.55', build: '412', platform: 'ios' } } }))
  await waitFor(async () => Boolean((await listed()).app))
  expect((await listed()).app).toEqual({ version: '0.2.55', build: '412', platform: 'ios', ui: null, autoUpdate: null, at: expect.any(Number) })
  // It names the UI it draws: built into it, or a signed bundle; a malformed one is not said.
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '0.2.55', build: '412', platform: 'ios', ui: { commit: 'bedde27d36', source: 'built-in' } } } }))
  await waitFor(async () => Boolean((await listed()).app.ui))
  expect((await listed()).app.ui).toEqual({ commit: 'bedde27d36', source: 'built-in', seq: null })
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '0.2.55', build: '412', platform: 'ios', ui: { commit: 'not hex', source: 'bundle' } } } }))
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '0.2.55', build: '412', platform: 'ios', ui: { commit: '36c84a8c', source: 'bundle', seq: 7 } } } }))
  await waitFor(async () => (await listed()).app.ui.seq === 7)
  expect((await listed()).app.ui).toEqual({ commit: '36c84a8c', source: 'bundle', seq: 7 })
  // A newer app on the same device replaces it; what is not a version is ignored.
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '0.2.56' } } }))
  await waitFor(async () => (await listed()).app.version === '0.2.56')
  expect((await listed()).app).toMatchObject({ version: '0.2.56', build: null, platform: null })
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: false, app: { version: '<script>' } } }))
  // The shell says it in a header when it connects: with a build (iOS) or without.
  for (const [header, app] of [['0.2.57; build 2612050014; ios', { version: '0.2.57', build: '2612050014', platform: 'ios' }], ['0.2.58; windows', { version: '0.2.58', build: null, platform: 'windows' }]] as const) {
    const again = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN, 'x-vocorum-app': header } })
    await new Promise((resolve) => again.once('open', resolve))
    await waitFor(async () => (await listed()).app.version === app.version)
    // The header does not name the UI: the one the app named last stays.
    expect((await listed()).app).toMatchObject({ ...app, ui: { commit: '36c84a8c', source: 'bundle', seq: 7 } })
    again.close()
  }
  // It names its UI in the header too: built in, or a bundle with its sequence number.
  for (const [header, ui] of [['0.2.68; windows; ui 1a2b3c4d5e6f built-in', { commit: '1a2b3c4d5e6f', source: 'built-in', seq: null }], ['0.2.68; windows; ui 1a2b3c4d5e6f bundle 7', { commit: '1a2b3c4d5e6f', source: 'bundle', seq: 7 }]] as const) {
    const again = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN, 'x-vocorum-app': header } })
    await new Promise((resolve) => again.once('open', resolve))
    await waitFor(async () => JSON.stringify((await listed()).app.ui) === JSON.stringify(ui))
    expect((await listed()).app).toMatchObject({ version: '0.2.68', platform: 'windows', ui })
    again.close()
  }
  // A desktop app says whether its Update automatically switch is on, so a held update reads as the
  // setting or a fault; an app that does not say it (iOS, older apps) is not guessed.
  for (const [header, autoUpdate] of [['0.2.85; macos; ui 1a2b3c4d5e6f built-in; auto-update off', false], ['0.2.85; macos; auto-update on', true], ['0.2.85; macos', null]] as const) {
    const again = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN, 'x-vocorum-app': header } })
    await new Promise((resolve) => again.once('open', resolve))
    await waitFor(async () => (await listed()).app.version === '0.2.85' && (await listed()).app.autoUpdate === autoUpdate)
    expect((await listed()).app).toMatchObject({ version: '0.2.85', platform: 'macos', autoUpdate })
    again.close()
  }
  await waitFor(() => t.hub.presence.visibleDevices(t.config.ownerUserId).size === 0)
  const mention = await general.send(`<@${t.config.ownerUserId}> the build finished`)
  const notify = await waitFor(() => events.find((e) => e.t === 'NOTIFY'))
  expect(notify.d).toMatchObject({ kind: 'mention', body: '@you the build finished', tag: general.id, channel_id: general.id, message_id: mention.id, url: `/?channel=${general.id}&message=${mention.id}` })
  expect(typeof notify.d['title']).toBe('string')

  // In front on the destination: held back, like Web Push.
  events.length = 0
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 1)
  await new Promise((r) => setTimeout(r, 3100))
  await general.send(`<@${t.config.ownerUserId}> you are looking already`)
  await new Promise((r) => setTimeout(r, 300))
  await t.hub.notifications.flush()
  expect(events.filter((e) => e.t === 'NOTIFY')).toEqual([])

  // The same chat beside another program's window: he sees it, and does not read it.
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true, front: false } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 0)
  expect(t.hub.presence.visibleDevices(t.config.ownerUserId).size).toBe(1)
  await general.send(`<@${t.config.ownerUserId}> and now you are not`)
  expect(await waitFor(() => events.find((e) => e.t === 'NOTIFY'))).toMatchObject({ d: { body: '@you and now you are not' } })
  events.length = 0

  // A locked computer: its window still stands in front with the chat open, and nobody sits there.
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 1)
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true, away: 'locked' } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 0)
  expect(t.hub.presence.visibleDevices(t.config.ownerUserId).size).toBe(0)
  await new Promise((r) => setTimeout(r, 3100))
  await general.send(`<@${t.config.ownerUserId}> while it is locked`)
  expect(await waitFor(() => events.find((e) => e.t === 'NOTIFY'))).toMatchObject({ d: { body: '@you while it is locked' } })
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 1)
  events.length = 0

  // The test notification reaches the app too.
  expect(await (await app('/client/push/test', { token, json: {} })).json()).toMatchObject({ sent: 1 })
  expect(await waitFor(() => events.find((e) => e.t === 'NOTIFY'))).toBeTruthy()

  ws.close()
  await waitFor(async () => (await listed()).online === false)
  expect((await listed()).push).toBe(false)
}, 30_000)

test('the app pairing link carries the hub address, the CA fingerprint and the code', () => {
  const ca = `${t.paths.root}/test-ca.crt`
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', `${ca}.key`, '-out', ca, '-days', '1', '-subj', '/CN=Test CA'], { stdio: 'ignore' })
  const fp = new crypto.X509Certificate(fs.readFileSync(ca)).fingerprint256.replace(/:/g, '').toLowerCase()
  const listener = { address: '100.64.0.5', port: 47443, httpPort: 47080, names: ['hub.home.arpa'], allowedCidrs: ['100.64.0.0/10'] }
  expect(appPairLink(listener, ca, 'ABCDE12345')).toBe(`vocorum://pair?h=hub.home.arpa&a=100.64.0.5&p=47443&hp=47080&fp=${fp}&c=ABCDE12345`)
  expect(appPairLink({ ...listener, httpPort: null }, ca, 'ABCDE12345')).toBeNull()
})

test('an app approves a request only with its approval key, signed for that request', async () => {
  const adminToken = readSecret(t.paths.adminToken)
  const request = async (username: string) => (await (await fetch(`${t.hub.localUrl}/admin/requests`, { method: 'POST', headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username }, reason: 'test', origin: 'test' }) })).json()) as { id: string }
  const approvalKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = approvalKeys.publicKey.export({ format: 'jwk' })
  const approvalKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url')
  const key = deviceKey()
  expect((await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('phone app'), publicKey: key.raw, approvalKey: 'bad' } })).status).toBe(400)
  const { keyId } = await (await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('phone app'), publicKey: key.raw, approvalKey } })).json()
  const { token } = await (await signIn(keyId, key.privateKey)).json()
  const sign = (challenge: string, requestId: string, dsaEncoding: 'der' | 'ieee-p1363' = 'der') =>
    crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${challenge}\n${requestId}\n${keyId}`), { key: approvalKeys.privateKey, dsaEncoding }).toString('base64url')
  const options = async (id: string) => (await app(`/client/requests/${id}/approve/options`, { token, json: {} })).json() as Promise<{ challengeId: string; challenge: string }>

  // Signed by the login key, or for another request: refused.
  const first = await request('ana')
  let o = await options(first.id)
  const loginKeySig = crypto.sign(null, Buffer.from(`${APP_APPROVE_PREFIX}\n${o.challenge}\n${first.id}\n${keyId}`), key.privateKey).toString('base64url')
  expect((await app(`/client/requests/${first.id}/approve`, { token, json: { challengeId: o.challengeId, keyId, signature: loginKeySig } })).status).toBe(403)
  o = await options(first.id)
  expect((await app(`/client/requests/${first.id}/approve`, { token, json: { challengeId: o.challengeId, keyId, signature: sign(o.challenge, 'another') } })).status).toBe(403)
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'ana' } })).toBeNull()
  // DER (Apple) and raw r||s (Windows) signatures both work.
  o = await options(first.id)
  expect((await app(`/client/requests/${first.id}/approve`, { token, json: { challengeId: o.challengeId, keyId, signature: sign(o.challenge, first.id) } })).status).toBe(200)
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'ana' } })).not.toBeNull()
  const second = await request('ben')
  o = await options(second.id)
  expect((await app(`/client/requests/${second.id}/approve`, { token, json: { challengeId: o.challengeId, keyId, signature: sign(o.challenge, second.id, 'ieee-p1363') } })).status).toBe(200)

  // The RSA key of the first Windows apps is no longer taken: no paired app has one.
  const hello = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  expect((await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('win app'), publicKey: deviceKey().raw, approvalKey: hello.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') } })).status).toBe(400)

  // Windows Hello through webauthn.dll: a P-256 key that signs WebAuthn assertions only.
  const passkey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pj = passkey.publicKey.export({ format: 'jwk' })
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(pj.x!, 'base64url'), Buffer.from(pj.y!, 'base64url')]).toString('base64url')
  const wa = deviceKey()
  const waPaired = await (await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('win app'), publicKey: wa.raw, approvalKey: { kind: 'webauthn-es256', publicKey: point } } })).json()
  const waToken = (await (await signIn(waPaired.keyId, wa.privateKey)).json()).token
  const assertion = (challenge: string, requestId: string, { rp = 'vocorum.app', flags = 0x05, type = 'webauthn.get' } = {}) => {
    const message = Buffer.from(`${APP_APPROVE_PREFIX}\n${challenge}\n${requestId}\n${waPaired.keyId}`)
    const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge: crypto.createHash('sha256').update(message).digest('base64url'), origin: 'vocorum.app' }))
    const authenticatorData = Buffer.concat([crypto.createHash('sha256').update(rp).digest(), Buffer.from([flags]), Buffer.alloc(4)])
    const signature = crypto.sign('sha256', Buffer.concat([authenticatorData, crypto.createHash('sha256').update(clientDataJSON).digest()]), { key: passkey.privateKey, dsaEncoding: 'der' })
    return { keyId: waPaired.keyId, authenticatorData: authenticatorData.toString('base64url'), clientDataJSON: clientDataJSON.toString('base64url'), signature: signature.toString('base64url') }
  }
  const fifth = await request('eve')
  const approveWa = async (body: (c: string) => Record<string, unknown>) => {
    const opts = await (await app(`/client/requests/${fifth.id}/approve/options`, { token: waToken, json: {} })).json()
    return (await app(`/client/requests/${fifth.id}/approve`, { token: waToken, json: { challengeId: opts.challengeId, ...body(opts.challenge) } })).status
  }
  // Without the person verified, for another relying party or request, or a plain signature: refused.
  expect(await approveWa((c) => assertion(c, fifth.id, { flags: 0x01 }))).toBe(403)
  expect(await approveWa((c) => assertion(c, fifth.id, { rp: 'example.com' }))).toBe(403)
  expect(await approveWa((c) => assertion(c, fifth.id, { type: 'webauthn.create' }))).toBe(403)
  expect(await approveWa((c) => assertion(c, 'another'))).toBe(403)
  expect(await approveWa((c) => ({ keyId: waPaired.keyId, signature: crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${c}\n${fifth.id}\n${waPaired.keyId}`), { key: passkey.privateKey, dsaEncoding: 'der' }).toString('base64url') }))).toBe(403)
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'eve' } })).toBeNull()
  expect(await approveWa((c) => assertion(c, fifth.id))).toBe(200)
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'eve' } })).not.toBeNull()
  expect((await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('win app'), publicKey: deviceKey().raw, approvalKey: { kind: 'webauthn-es256', publicKey: 'short' } } })).status).toBe(400)

  // An app paired without an approval key (Linux) cannot approve.
  const plain = deviceKey()
  const paired = await (await app('/client/auth/app/register', { json: { code: await t.hub.store.createPairing('linux app'), publicKey: plain.raw } })).json()
  const plainToken = (await (await signIn(paired.keyId, plain.privateKey)).json()).token
  const third = await request('cy')
  const p = await (await app(`/client/requests/${third.id}/approve/options`, { token: plainToken, json: {} })).json()
  const res = await app(`/client/requests/${third.id}/approve`, { token: plainToken, json: { challengeId: p.challengeId, keyId: paired.keyId, signature: crypto.sign(null, Buffer.from('x'), plain.privateKey).toString('base64url') } })
  expect(res.status).toBe(403)
  expect((await res.json()).error).toMatch(/another of your devices/)
})

test('asked once more for an answer that never came, a code gives the same device, also where it has places left, until that device signed in', async () => {
  for (const places of [1, 3]) {
    const key = deviceKey(), code = await t.hub.store.createPairing('lost answer', { places }), ask = () => app('/client/auth/app/register', { json: { code, publicKey: key.raw } })
    const first = await (await ask()).json(), again = await ask()
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(first)
    expect((await signIn(first.keyId, key.privateKey)).status).toBe(200)
    const token = (await (await signIn(first.keyId, key.privateKey)).json()).token
    expect((await app('/client/state', { token })).status).toBe(200)
    const late = await ask()
    if (places === 1) expect(late.status).toBe(403)
    else expect((await late.json()).device.id).not.toBe(first.device.id)
  }
})

test('a new key for alerts to browsers takes no address of an app at Apple away', async () => {
  const [browser, iphone] = [await t.hub.store.createDevice('some browser'), await t.hub.store.createDevice('some phone')]
  const target = (endpoint: string) => ({ endpoint, p256dh: 'x', auth: 'y' })
  await t.hub.store.setPushSubscription(browser.id, target('https://fcm.googleapis.com/made-up'))
  await t.hub.store.setPushSubscription(iphone.id, target(appleAddress('sandbox', 'ab'.repeat(32))))
  await t.hub.store.deleteBrowserSubscriptions((endpoint) => t.hub.notifications.apple.serviceOf(endpoint) !== null)
  expect((await t.hub.store.pushSubscriptions()).map((s) => s.deviceId)).toEqual([iphone.id])
})

test('a server that came back after its removal broke off is not removed at the next start', async () => {
  const id = '960000000000000001'
  await t.hub.store.guildLeaves({ id, chats: [], threads: [], messages: [] })
  await t.hub.store.addGuild('Orchard', { id, fromDiscord: true })
  expect(await t.hub.store.guildsLeaving()).toEqual([])
})
