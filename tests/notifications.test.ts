// Presence, notification settings and Web Push. A local push service stands in
// for Apple's or Google's and decrypts what the hub sends with the device's keys.

import crypto from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, MessageFlags, type ChatInputCommandInteraction, type TextChannel } from 'discord.js'
import { Notifications, effectiveSetting, shouldNotify, type PushPayload } from '../src/notifications.ts'
import { encryptPayload, isPushEndpoint, vapidAuthorization } from '../src/push.ts'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { LOGIN, pairedDevice, startTestHub, waitFor, wallClockForward, type TestDevice } from './helpers.ts'

// --- a push service and a browser's subscription keys

type Received = { payload: PushPayload; headers: http.IncomingHttpHeaders; path: string }
const received: Received[] = []
let gone = false
let pushServer: http.Server
let pushBase = ''

function subscriptionKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return { ecdh, p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
}
const browser = subscriptionKeys()

// RFC 8291 from the user agent's side.
function decrypt(body: Buffer, keys: { ecdh: crypto.ECDH; p256dh: string; auth: string }) {
  const salt = body.subarray(0, 16)
  const idLength = body.readUInt8(20)
  const asPublic = body.subarray(21, 21 + idLength)
  const shared = keys.ecdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(keys.p256dh, 'base64url'), asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(keys.auth, 'base64url'), keyInfo, 32))
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const record = body.subarray(21 + idLength)
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(record.subarray(-16))
  const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()])
  expect(plain.at(-1)).toBe(2)
  return plain.subarray(0, -1)
}

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel

beforeAll(async () => {
  pushServer = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      if (gone) return res.writeHead(410).end()
      received.push({ payload: JSON.parse(decrypt(Buffer.concat(chunks), browser).toString()), headers: req.headers, path: req.url ?? '' })
      res.writeHead(201).end()
    })
  })
  await new Promise<void>((resolve) => pushServer.listen(0, '127.0.0.1', resolve))
  pushBase = `http://127.0.0.1:${(pushServer.address() as net.AddressInfo).port}`
  t = await startTestHub({ push: { allowEndpoint: (url) => url.origin === pushBase } })
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub, 'iphone')
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
  pushServer.close()
})

test('payload encryption matches the RFC 8291 example', () => {
  const out = encryptPayload(
    Buffer.from('When I grow up, I want to be a watermelon'),
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), serverPrivateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') },
  )
  expect(out.toString('base64url')).toBe(
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  )
})

test('VAPID: an ES256 token for the push service origin, signed with the hub key', () => {
  const keys = t.hub.notifications.keys
  const header = vapidAuthorization('https://web.push.apple.com/abc', keys, 'mailto:hub@vocorum.invalid')
  const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!
  expect(k).toBe(keys.publicKey)
  const [h, c, sig] = token!.split('.')
  const claims = JSON.parse(Buffer.from(c!, 'base64url').toString())
  expect(claims).toMatchObject({ aud: 'https://web.push.apple.com', sub: 'mailto:hub@vocorum.invalid' })
  const point = Buffer.from(keys.publicKey, 'base64url')
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' })
  expect(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url'))).toBe(true)
})

test('only known push services are accepted as endpoints', () => {
  expect(isPushEndpoint(new URL('https://web.push.apple.com/QGx'))).toBe(true)
  expect(isPushEndpoint(new URL('https://fcm.googleapis.com/fcm/send/x'))).toBe(true)
  expect(isPushEndpoint(new URL('https://wns2-par02p.notify.windows.com/w/?token=x'))).toBe(true)
  expect(isPushEndpoint(new URL('http://web.push.apple.com/x'))).toBe(false)
  expect(isPushEndpoint(new URL('https://web.push.apple.com.evil.example/x'))).toBe(false)
  expect(isPushEndpoint(new URL('https://127.0.0.1/x'))).toBe(false)
})

test('settings resolve thread, channel, category, guild; mentions pass a mute', () => {
  const now = 1000
  expect(effectiveSetting(['t', 'c', 'g'], {}, now)).toEqual({ level: 'mentions', muted: false })
  expect(effectiveSetting(['t', 'c', 'g'], { g: { level: 'all', muted_until: null } }, now).level).toBe('all')
  expect(effectiveSetting(['t', 'c', 'g'], { g: { level: 'all', muted_until: null }, c: { level: 'nothing', muted_until: null } }, now).level).toBe('nothing')
  expect(effectiveSetting(['t', 'c', 'g'], { c: { level: null, muted_until: 2000 } }, now).muted).toBe(true)
  expect(effectiveSetting(['t', 'c', 'g'], { c: { level: null, muted_until: 500 } }, now).muted).toBe(false)
  expect(shouldNotify('message', { level: 'all', muted: true })).toBe(false)
  expect(shouldNotify('mention', { level: 'all', muted: true })).toBe(true)
  expect(shouldNotify('needs_you', { level: 'nothing', muted: false })).toBe(false)
})

test('presence: devices online, idle and offline with the channel they show; bot machines from the gateway', async () => {
  const state = await phone.json('/client/state')
  expect(state.presence[t.config.botUserId]).toMatchObject({ status: 'online', machines: [{ machine: 'desktop', online: true }] })
  expect(state.presence[t.config.ownerUserId].status).toBe('offline')

  const events: Array<{ t: string; d: any }> = []
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: phone.origin, cookie: phone.cookie!, 'tailscale-user-login': LOGIN } })
  ws.on('message', (data) => events.push(JSON.parse(String(data))))
  await new Promise((resolve) => ws.once('open', resolve))
  const presence = (status: string, extra: (d: any) => boolean = () => true) => waitFor(() => events.find((e) => e.t === 'PRESENCE_UPDATE' && e.d.user_id === t.config.ownerUserId && e.d.status === status && extra(e.d)))
  await presence('online')
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true } }))
  const focused = await presence('online', (d) => d.devices[0]?.channel_id === general.id)
  expect(focused.d.devices).toEqual([{ id: expect.any(String), name: 'iphone', channel_id: general.id, visible: true }])
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: false } }))
  await presence('idle')
  ws.close()
  await waitFor(async () => (await phone.json('/client/state')).presence[t.config.ownerUserId].status === 'offline')
})

test('settings are stored per scope, validated and broadcast', async () => {
  expect((await phone.fetch(`/client/notifications/${general.id}`, { method: 'PUT', json: { level: 'loud' } })).status).toBe(400)
  expect((await phone.fetch('/client/notifications/123', { method: 'PUT', json: { level: 'all' } })).status).toBe(404)
  await phone.json(`/client/notifications/${t.config.guildId}`, { method: 'PUT', json: { level: 'mentions' } })
  const saved = await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { muted_until: 99 } })
  expect(saved).toEqual({ scope_id: general.id, level: null, muted_until: 99 })
  const state = await phone.json('/client/notifications')
  expect(state.settings).toEqual({ [t.config.guildId]: { level: 'mentions', muted_until: null }, [general.id]: { level: null, muted_until: 99 } })
  expect(state.vapid_public_key).toBe(t.hub.notifications.keys.publicKey)
  await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { muted_until: null } })
  expect((await phone.json('/client/notifications')).settings[general.id]).toBeUndefined()
})

test('Web Push: mentions and needs-you reach the device, encrypted; levels, mutes and an open app hold them back', async () => {
  expect((await phone.fetch('/client/push', { method: 'PUT', json: { endpoint: 'https://evil.example/x', keys: { p256dh: browser.p256dh, auth: browser.auth } } })).status).toBe(400)
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/iphone`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  expect((await phone.json('/client/notifications')).push_subscribed).toBe(true)

  expect(await phone.json('/client/push/test', { method: 'POST' })).toEqual({ sent: 1, failed: 0 })
  expect(received.pop()!.payload.body).toBe('Notifications work on iphone.')

  const settle = async () => {
    await new Promise((r) => setTimeout(r, 150))
    await t.hub.notifications.flush()
  }
  const expectPush = async (kind: string) => {
    const got = await waitFor(() => received.shift())
    expect(got.payload.kind).toBe(kind)
    return got
  }

  // Default level: mentions only.
  await general.send('a plain progress message')
  const mention = await general.send(`<@${t.config.ownerUserId}> which database should I use?`)
  const got = await expectPush('mention')
  expect(got.payload).toMatchObject({ title: 'Desktop in #general', body: '@you which database should I use?', channel_id: general.id, message_id: mention.id, url: `/?channel=${general.id}&message=${mention.id}` })
  expect(got.headers['content-encoding']).toBe('aes128gcm')
  expect(got.headers['authorization']).toMatch(/^vapid t=/)
  expect(got.headers['urgency']).toBe('high')
  await settle()
  expect(received).toEqual([])

  // "All messages" on the channel.
  await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { level: 'all' } })
  await laterOn()
  await general.send({ content: 'a silent status line', flags: MessageFlags.SuppressNotifications })
  await general.send('now every message counts')
  expect((await expectPush('message')).payload.body).toBe('now every message counts')
  // Without its marks, and with names: an agent writes nearly every message this way.
  const vault = await bot.guilds.cache.first()!.channels.create({ name: 'vault' })
  const say = `**Done.** See \`run_all.ts\` and [the page](https://example.com/a) in <#${general.id}>, not <#${vault.id}>, says <@${t.config.botUserId}>`
  await laterOn()
  await general.send(say)
  expect((await expectPush('message')).payload.body).toBe('Done. See run_all.ts and the page in #general, not #vault, says @Kimaki')
  await laterOn()
  await general.send('```sh\npnpm test\n```')
  expect((await expectPush('message')).payload.body).toBe('pnpm test')
  // A channel he may not see is not named to him.
  const can = t.hub.access.can.bind(t.hub.access)
  t.hub.access.can = async (user, channel, perm) => channel !== vault.id && can(user, channel, perm)
  await laterOn()
  await general.send(say)
  expect((await expectPush('message')).payload.body).toContain('in #general, not #channel, says')
  t.hub.access.can = can
  // A time as it stands to now, whatever his clock is, and once where it is told twice; a role by its name.
  const role = await t.hub.twin.prisma.role.create({ data: { id: '990003', guildId: general.guild.id, name: 'Night crew', permissions: '0', position: 4 } as never })
  const at = Math.floor(Date.now() / 1000)
  await laterOn()
  await general.send(`The last copy is from <t:${at - 3 * 86400}:f>; retrying <t:${at + 7300}:R>, at <t:${at + 7300}:f> with <@&${role.id}>, <@&990004> and <t:8640000000002:R>`)
  expect((await expectPush('message')).payload.body).toBe('The last copy is from 3 days ago; retrying in 2 hours with @Night crew, @role and <t:8640000000002:R>')
  // A run's model by name, as the chat has it.
  await laterOn()
  await general.send('Tests pass\n-# *kimaki ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high*')
  expect((await expectPush('message')).payload.body).toContain('4% ⋅ Claude Opus 5.6 high')
  await laterOn()
  await general.send({ flags: 1 << 15, files: [{ attachment: Buffer.from('x'), name: 'zebra.png' }], components: [{ type: 12, items: [{ media: { url: 'attachment://zebra.png' } }] }] } as never)
  expect((await expectPush('message')).payload.body).toBe('Image')
  await settle()
  expect(received).toEqual([])

  // Muted: plain messages stop, mentions still come.
  await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { muted_until: Date.now() + 60_000 } })
  await laterOn()
  await general.send('muted chatter')
  await general.send(`<@${t.config.ownerUserId}> still reaches you`)
  expect((await expectPush('mention')).payload.body).toBe('@you still reaches you')

  // A lock screen shows the body to anyone: a spoiler's words are not in it.
  await laterOn()
  await general.send(`<@${t.config.ownerUserId}> the gate code is ||hunter2\nfor tonight|| ok`)
  expect((await expectPush('mention')).payload.body).toBe('@you the gate code is Spoiler ok')
  // Nor those of a box a bot sends as a spoiler, also when it is there that he is named.
  await laterOn()
  await general.send({ flags: 1 << 15, components: [{ type: 10, content: 'The gate' }, { type: 17, spoiler: true, components: [{ type: 10, content: `<@${t.config.ownerUserId}> hunter2` }] }] } as never)
  expect((await expectPush('mention')).payload.body).toBe('The gate Spoiler')
  // Nor the signed address of a file or a picture in it, which has the name in it, covered or not.
  const files = ['zebra-a.txt', 'zebra-b.png', 'zebra-c.txt'].map((name) => ({ attachment: Buffer.from('x'), name }))
  const shown = [{ type: 13, spoiler: true, file: { url: 'attachment://zebra-a.txt' } }, { type: 12, items: [{ spoiler: true, media: { url: 'attachment://zebra-b.png' } }] }, { type: 17, components: [{ type: 13, file: { url: 'attachment://zebra-c.txt' } }] }]
  await laterOn()
  await general.send({ flags: 1 << 15, files, components: [{ type: 10, content: `<@${t.config.ownerUserId}> look` }, ...shown] } as never)
  expect((await expectPush('mention')).payload.body).toBe('@you look')

  // A deferred reply notifies once, when the answer replaces "is thinking…".
  await bot.application!.commands.create({ name: 'slow', description: 'deferred' }, t.config.guildId)
  bot.once('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    await i.deferReply()
    await new Promise((r) => setTimeout(r, 150))
    await i.editReply(`<@${t.config.ownerUserId}> the slow answer`)
  })
  await laterOn()
  await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'slow' } })
  expect((await expectPush('mention')).payload.body).toBe('@you the slow answer')
  await settle()
  expect(received).toEqual([])

  // A session that starts waiting on the owner.
  const thread = await general.threads.create({ name: 'Pick a database' })
  await laterOn()
  t.hub.notifications.hubEvent('SESSION_STATE', { id: thread.id, title: 'Pick a database', machine: 'desktop', state: 'waiting', ask: { text: 'Postgres or SQLite?', messageId: '1' } })
  expect((await expectPush('needs_you')).payload).toMatchObject({ title: 'Needs you: Pick a database (Desktop)', body: 'Postgres or SQLite?', channel_id: thread.id })
  // One that only sent its buttons: the answers it offers.
  const buttons = await general.threads.create({ name: 'Restart' })
  t.hub.notifications.hubEvent('SESSION_STATE', { id: buttons.id, title: 'Restart', machine: 'desktop', state: 'waiting', ask: { text: '', messageId: '4', choices: ['Restart both', 'Not now'].map((label) => ({ customId: label, label, style: 1 })) } })
  expect((await expectPush('needs_you')).payload.body).toBe('Restart both or Not now')
  // Still waiting: no repeat.
  t.hub.notifications.hubEvent('SESSION_STATE', { id: thread.id, title: 'Pick a database', machine: 'desktop', state: 'waiting' })
  await settle()
  expect(received).toEqual([])
  // A question asked before this hub started (it was restarted since) is not told again when the
  // hub learns of it; one asked since is.
  const older = await general.threads.create({ name: 'Asked before the restart' })
  await laterOn()
  t.hub.notifications.hubEvent('SESSION_STATE', { id: older.id, title: 'Asked before the restart', machine: 'desktop', state: 'waiting', since: new Date(Date.now() - 3_600_000).toISOString(), ask: { text: 'Still open?', messageId: '2' } })
  await settle()
  expect(received).toEqual([])
  const newer = await general.threads.create({ name: 'Asked since' })
  t.hub.notifications.hubEvent('SESSION_STATE', { id: newer.id, title: 'Asked since', machine: 'desktop', state: 'waiting', since: new Date().toISOString(), ask: { text: 'And this?', messageId: '3' } })
  expect((await expectPush('needs_you')).payload).toMatchObject({ title: 'Needs you: Asked since (desktop)', channel_id: newer.id })

  // "Nothing" silences mentions too.
  await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { level: 'nothing', muted_until: null } })
  await general.send(`<@${t.config.ownerUserId}> nobody hears this`)
  await settle()
  expect(received).toEqual([])

  // An app window in front: it shows the mention itself, no push.
  await phone.json(`/client/notifications/${general.id}`, { method: 'PUT', json: { level: null } })
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: phone.origin, cookie: phone.cookie!, 'tailscale-user-login': LOGIN } })
  await new Promise((resolve) => ws.once('open', resolve))
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: general.id, visible: true } }))
  await waitFor(() => t.hub.events.reading(t.config.ownerUserId, general.id).size === 1)
  await laterOn()
  await general.send(`<@${t.config.ownerUserId}> you are looking already`)
  await settle()
  expect(received).toEqual([])
  ws.close()
  await waitFor(() => t.hub.presence.visibleDevices(t.config.ownerUserId).size === 0)

  // The browser dropped the subscription: the hub forgets it.
  gone = true
  await laterOn()
  await general.send(`<@${t.config.ownerUserId}> are you there?`)
  await waitFor(async () => !(await phone.json('/client/notifications')).push_subscribed)
  gone = false
}, 90_000)

// A phone lays an alert's title out from its first letter: a name from right to left would turn the whole line round.
test('a name in Hebrew or Arabic stands by itself in the title of an alert', async () => {
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/iphone`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  const abroad = await bot.guilds.cache.first()!.channels.create({ name: 'تقرير-المرفأ' })
  const sara = await t.hub.twin.createUser({ username: 'sara', globalName: 'שרה כהן' })
  await laterOn()
  received.length = 0
  await t.hub.twin.simulateUserMessage({ channelId: abroad.id, userId: sara, content: `<@${t.config.ownerUserId}> متى؟`, mentions: [{ id: t.config.ownerUserId } as never] })
  expect((await waitFor(() => received.shift())).payload).toMatchObject({ title: '\u200e\u2067שרה כהן\u2069 in \u200e#\u2067تقرير-المرفأ\u2069', body: '@you متى؟' })
  await phone.fetch('/client/push', { method: 'DELETE' })
})

test('of what a person writes in a row the first buzzes, and a moment later the newest with how many came; read by then, nothing more', async () => {
  const guild = t.config.guildId, { user } = await phone.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'kim' } })
  const { id: dm } = await phone.json('/client/dms', { method: 'POST', json: { user_id: user.id } })
  const file = (content_type: string, more = {}) => ({ id: String(Date.now()), filename: 'a.bin', content_type, url: 'https://example.com/a.bin', proxy_url: 'https://example.com/a.bin', size: 1, ...more })
  const said = (content: string, more: object = {}) => t.hub.twin.mirrorMessage({ id: generateSnowflake(), channelId: dm, authorId: user.id, content, timestamp: new Date(), ...more } as Parameters<typeof t.hub.twin.mirrorMessage>[0])
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/iphone`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  await laterOn()
  received.length = 0
  const next = async () => { const { payload } = await waitFor(() => received.shift()); return [payload.title, payload.body] }
  try {
    await said('are you there')
    for (let n = 2; n <= 4; n++) await said(`line ${n}`)
    await said('', { attachments: [file('audio/ogg', { duration_secs: 11.2 })], flags: 1 << 13 })
    expect(await next()).toEqual(['kim', 'are you there'])
    expect(await next()).toEqual(['kim', 'Voice message, 0:12 (and 3 more)'])
    await laterOn()
    expect(received).toEqual([])
    await said('one more thing')
    expect(await next()).toEqual(['kim', 'one more thing'])
    await said('and this')
    const last = (await t.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: dm }, orderBy: { id: 'desc' } })).id
    await phone.fetch('/client/read', { method: 'PUT', json: { read: { [dm]: last } } })
    await laterOn()
    expect(received).toEqual([])
  } finally { await phone.fetch('/client/push', { method: 'DELETE' }) }
}, 30_000)

// A time sync that sets the wall clock forward is not three seconds gone by (clock-step.test.ts).
test('a second mention at once does not buzz again when the wall clock is set forward', async () => {
  // The case above ended with the subscription dropped.
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/iphone`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  await laterOn()
  received.length = 0
  await general.send(`<@${t.config.ownerUserId}> the first of two`)
  expect((await waitFor(() => received.shift())).payload.body).toBe('@you the first of two')
  const back = wallClockForward(3500)
  try {
    await general.send(`<@${t.config.ownerUserId}> the second, a moment later`)
    await new Promise((r) => setTimeout(r, 300))
    await t.hub.notifications.flush()
    expect(received).toEqual([])
  } finally {
    back()
    await phone.fetch('/client/push', { method: 'DELETE' })
  }
})

test('a message that takes the place of its author\'s last, grown longer, is not told a second time', async () => {
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/iphone`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  await laterOn()
  received.length = 0
  const send = (content: string, id?: string) => t.hub.twin.simulateUserMessage({ channelId: general.id, userId: t.config.botUserId, content, mentions: [{ id: t.config.ownerUserId } as never], ...(id && { inPlaceOf: { id, check() {} } }) })
  const first = await send(`<@${t.config.ownerUserId}> the first half`)
  await waitFor(() => received.length === 1)
  await laterOn()
  await send(`<@${t.config.ownerUserId}> the first half and the rest`, first.id)
  await new Promise((r) => setTimeout(r, 300))
  await t.hub.notifications.flush()
  expect(received.map((r) => r.payload.message_id)).toEqual([first.id])
  await phone.fetch('/client/push', { method: 'DELETE' })
})

test('a deferral is forgotten when its reply is deleted or its token expires unanswered', async () => {
  const notes = new Notifications(t.hub, `${t.paths.vapid}.ttl`, { thinkingTtlMs: 1500 })
  // Finish restoring older deferrals before issuing the two live commands.
  await notes.start()
  const deferred: ChatInputCommandInteraction[] = []
  const listen = async (i: unknown) => {
    const command = i as ChatInputCommandInteraction
    if (!command.isChatInputCommand?.() || command.commandName !== 'stuck') return
    await command.deferReply()
    deferred.push(command)
  }
  bot.on('interactionCreate', listen)
  try {
    await bot.application!.commands.create({ name: 'stuck', description: 'never answers' }, t.config.guildId)
    await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'stuck' } })
    await waitFor(() => notes.unanswered === 1)
    // Never answered: gone once the interaction token would have expired.
    await waitFor(() => notes.unanswered === 0, { timeout: 5000 })
    await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'stuck' } })
    await waitFor(() => notes.unanswered === 1)
    await waitFor(() => deferred.length === 2)
    await deferred[1]!.deleteReply()
    await waitFor(() => notes.unanswered === 0, { timeout: 300 })
  } finally {
    bot.off('interactionCreate', listen)
    notes.stop()
  }
})

test('a deferral still thinking when the hub starts is known again, for as long as its token lasts', async () => {
  const deferred: ChatInputCommandInteraction[] = []
  const listen = async (i: unknown) => {
    const command = i as ChatInputCommandInteraction
    if (!command.isChatInputCommand?.() || command.commandName !== 'stuck') return
    await command.deferReply()
    deferred.push(command)
  }
  bot.on('interactionCreate', listen)
  // What a hub that starts now knows: nothing it saw, only what is stored.
  const started = async (thinkingTtlMs?: number) => {
    const notes = new Notifications(t.hub, `${t.paths.vapid}.started`, { thinkingTtlMs })
    await notes.start()
    return notes
  }
  const restarted: Notifications[] = []
  try {
    // Deferrals earlier tests left unanswered are put aside: a few seconds old, they would be inside the short token life used below.
    await t.hub.twin.prisma.interactionResponse.deleteMany({ where: { type: 5 } })
    // How long a start takes right now sets the margins below: about 50 ms idle, seconds on a busy machine.
    const before = Date.now()
    restarted.push(await started())
    const pace = Date.now() - before
    const others = restarted[0]!.unanswered
    await phone.json('/client/commands', { method: 'POST', json: { channelId: general.id, name: 'stuck' } })
    await waitFor(() => deferred.length === 1)
    const stored = () => t.hub.twin.prisma.interactionResponse.findFirst({ where: { type: 5, messageId: { not: null } } })
    await waitFor(async () => (await stored()) !== null)
    // The deferral is made 57 s old or less, so a hub with a 60 s token life finds it with `left` to go:
    // long enough for a start at this pace, and far from the 60 s a count from the start would give.
    const life = 60_000
    const left = 3000 + 5 * pace
    const made = new Date(Date.now() - (life - left))
    await t.hub.twin.prisma.interactionResponse.updateMany({ where: { type: 5, messageId: { not: null } }, data: { createdAt: made } })
    await t.hub.twin.prisma.message.update({ where: { id: (await stored())!.messageId! }, data: { timestamp: made } })
    const brief = await started(life)
    const briefAt = performance.now()
    restarted.push(await started(), brief)
    expect(restarted.map((notes) => notes.unanswered)).toEqual([others + 1, others + 1, 1])
    // The token's time counts from the deferral, not from the start: gone long before 60 s from the start have passed.
    await waitFor(() => brief.unanswered === 0, { timeout: left + 15_000 })
    expect(performance.now() - briefAt).toBeLessThan(life / 2)
    await deferred[0]!.editReply('answered after the restart')
    await waitFor(() => restarted[1]!.unanswered === others, { timeout: 15_000 })
    // Answered: nothing to know of at the next start.
    restarted.push(await started())
    expect(restarted[3]!.unanswered).toBe(others)
  } finally {
    bot.off('interactionCreate', listen)
    for (const notes of restarted) notes.stop()
  }
})

test('revoking a device removes its push subscription', async () => {
  const laptop = await pairedDevice(t.hub, 'laptop')
  await laptop.json('/client/push', { method: 'PUT', json: { endpoint: `${pushBase}/sub/laptop`, keys: { p256dh: browser.p256dh, auth: browser.auth } } })
  expect((await t.hub.store.pushSubscriptions()).map((s) => s.endpoint)).toContain(`${pushBase}/sub/laptop`)
  await t.hub.store.revokeDevice('laptop')
  expect((await t.hub.store.pushSubscriptions()).map((s) => s.endpoint)).not.toContain(`${pushBase}/sub/laptop`)
})

// The chat buzzed long enough ago to buzz again: its last alert is made older, and nobody waits three seconds for it.
async function laterOn() {
  await t.hub.notifications.flush()
  for (const last of t.hub.notifications['lastPush'].values()) last.at -= 3100
}
