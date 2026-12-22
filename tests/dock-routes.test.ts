// Dock's routes for this hub's own devices (src/dock-routes.ts), on a test hub started with VOCORUM_DOCK=1.
import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'
import type { Envelope } from '../src/dock.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let laptop: TestDevice
let desktop: TestDevice
let sam: TestDevice
const ids: Record<string, string> = {}

const nonce = () => crypto.randomBytes(16).toString('base64url')
const mail = (over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock: 'd1', kind: 'app', repair: 0, epoch: 3, to: 'group', nonce: nonce(), alert: true, body: crypto.randomBytes(256).toString('base64'), ...over })
const post = (device: TestDevice, path: string, json: unknown) => device.fetch(path, { method: 'POST', json })

beforeAll(async () => {
  process.env['VOCORUM_DOCK'] = '1'
  t = await startTestHub()
  laptop = await pairedDevice(t.hub, 'laptop')
  desktop = await pairedDevice(t.hub, 'desktop')
  const invite = await laptop.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'sam@example.com' })
  await t.hub.reload()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.com' })
  await sam.pair(invite.code)
  for (const d of await t.hub.store.listDevices()) ids[d.name] = d.id
  ids['sam'] = (await t.hub.store.listDevices()).find((d) => t.hub.userOf(d) === invite.user.id)!.id
  await t.hub.dock!.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
  await t.hub.dock!.addDevice('d1', ids['laptop']!)
  await t.hub.dock!.addDevice('d1', ids['desktop']!)
}, 60_000)

afterAll(async () => {
  delete process.env['VOCORUM_DOCK']
  await t.cleanup()
})

test('the hub names dock-v1 only to its owner, and only the owner reaches the routes', async () => {
  expect((await laptop.json('/client/state')).features).toContain('dock-v1')
  expect((await sam.json('/client/state')).features).not.toContain('dock-v1')
  expect((await sam.fetch('/client/docks')).status).toBe(403)
  expect(await laptop.json('/client/docks')).toEqual({ docks: [{ id: 'd1', role: 'sequencer', state: 'open', fault: null }], invites: [], key: t.hub.dockListener!.dockKey() })
  expect(t.hub.dockListener!.port).toBeGreaterThan(0)
})

test('a message from one device reaches the other and the peer line, never itself; the turn comes back as seen', async () => {
  const m = mail()
  expect((await post(laptop, '/client/docks/d1/mail', { envelope: m })).status).toBe(400)
  expect(await (await post(laptop, '/client/docks/d1/mail', { envelope: m, turn: 4 })).json()).toEqual({ stored: 1 })
  const own = await laptop.json('/client/docks/d1/mail')
  expect(own.items).toEqual([])
  expect(own.seen).toBe(4)
  const other = await desktop.json('/client/docks/d1/mail')
  expect(other.items.map((i: { nonce: string }) => i.nonce)).toEqual([m.nonce])
  expect(other.seen).toBe(0)
  // In the line, whether its first try was made by now or not.
  expect((await t.hub.dock!.db.execute('SELECT nonce FROM dock_outbox')).rows.map((o) => o['nonce'])).toContain(m.nonce)
  expect((await post(desktop, '/client/docks/d1/ack', { run: other.run, seq: other.items[0].seq, read: true, turn: 2 })).status).toBe(200)
  expect((await desktop.json('/client/docks/d1/mail')).items).toEqual([])
  expect((await desktop.json('/client/docks/d1/mail')).seen).toBe(2)
})

test('a device signed out leaves the dock at once', async () => {
  expect((await laptop.fetch(`/client/devices/${ids['desktop']}`, { method: 'DELETE' })).status).toBeLessThan(300)
  expect((await post(laptop, '/client/docks/d1/read', { nonces: [nonce()] })).status).toBe(200)
  expect(await t.hub.dock!.mail('d1', ids['desktop']!).then(() => 0, (e: { status: number }) => e.status)).toBe(404)
})

test('a Welcome goes beside a commit only for a signed-in device of the sender\'s own person', async () => {
  const framed = Buffer.alloc(256)
  framed.writeUInt32BE(3, 0)
  framed.write('add', 4)
  const commit = mail({ kind: 'commit', repair: 0, epoch: 1, alert: false, body: framed.toString('base64') })
  const welcome = (device: string) => ({ device, nonce: nonce(), body: framed.toString('base64') })
  expect((await post(laptop, '/client/docks/d1/mail', { envelope: commit, turn: 9, welcome: welcome(ids['sam']!) })).status).toBe(400)
  expect((await post(laptop, '/client/docks/d1/mail', { envelope: commit, turn: 9, welcome: welcome('nobody') })).status).toBe(400)
  const phone = await pairedDevice(t.hub, 'phone')
  for (const d of await t.hub.store.listDevices()) ids[d.name] = d.id
  expect(await (await post(laptop, '/client/docks/d1/mail', { envelope: commit, turn: 10, welcome: welcome(ids['phone']!) })).json()).toMatchObject({ accepted: true })
  expect((await phone.json('/client/docks/d1/mail')).items.map((i: { kind: string }) => i.kind)).toEqual(['welcome'])
})

test('what a device puts beside the envelope stays here: the other hub gets the named fields only', async () => {
  const m = { ...mail(), device: ids['laptop'], name: 'laptop' }
  expect((await post(laptop, '/client/docks/d1/mail', { envelope: m, turn: 11 })).status).toBe(200)
  const line = await t.hub.dock!.db.execute({ sql: 'SELECT envelope FROM dock_outbox WHERE nonce = ?', args: [m.nonce] })
  const { device: _device, name: _name, ...named } = m
  expect(JSON.parse(Buffer.from(line.rows[0]!['envelope'] as Uint8Array).toString())).toEqual(named)
})

// A fresh passkey for one dock act of this device.
async function passkey(device: TestDevice, json: Record<string, unknown>) {
  const { challengeId, options } = await device.json('/client/docks/passkey', { method: 'POST', json })
  return { challengeId, response: device.authenticator.authenticate(options, device.origin) }
}

test('the group of my own devices: made with the passkey, one per person, never deleted; inviting and accepting need it', async () => {
  const before = new Set((await t.hub.store.listDevices()).map((d) => d.id))
  const phone = await pairedDevice(t.hub, 'phone')
  const phoneId = (await t.hub.store.listDevices()).find((d) => !before.has(d.id))!.id
  const own = `self-${crypto.randomBytes(16).toString('base64url')}`
  // Without it, nobody invites.
  expect((await post(laptop, '/client/docks', { attempt: 'no-own', ...(await passkey(laptop, { for: 'invite' })) })).status).toBe(409)
  expect((await post(laptop, '/client/docks/own', { dock: own })).status).toBe(400)
  expect((await post(laptop, '/client/docks/own', { dock: 'not-self', ...(await passkey(laptop, { for: 'own' })) })).status).toBe(400)
  expect((await post(laptop, '/client/docks/own', { dock: own, ...(await passkey(laptop, { for: 'own' })) })).status).toBe(200)
  // A second while the laptop is signed in: refused; the phone is approved from the laptop instead.
  const again = await post(phone, '/client/docks/own', { dock: `self-${crypto.randomBytes(16).toString('base64url')}`, ...(await passkey(phone, { for: 'own' })) })
  expect([again.status, ((await again.json()) as { error: string }).error]).toEqual([409, 'Your devices have their group: approve this one from one of them'])
  expect((await post(phone, '/client/docks', { attempt: 'not-in-own', ...(await passkey(phone, { for: 'invite' })) })).status).toBe(403)
  expect((await laptop.fetch(`/client/docks/${own}`, { method: 'DELETE' })).status).toBe(403)
  // Its mail goes to the other devices of mine only, never to an outbox.
  await t.hub.dock!.addDevice(own, phoneId)
  expect((await laptop.fetch(`/client/docks/${own}/mail`, { method: 'POST', json: { envelope: { v: 1, dock: own, kind: 'app', repair: 0, epoch: 1, to: 'group', nonce: crypto.randomBytes(16).toString('base64url'), body: Buffer.alloc(256).toString('base64') }, turn: 900 } })).status).toBe(200)
  expect((await phone.json(`/client/docks/${own}/mail`)).items).toHaveLength(1)
  expect((await t.hub.dock!.db.execute({ sql: 'SELECT COUNT(*) AS n FROM dock_outbox WHERE dock = ?', args: [own] })).rows[0]!['n']).toBe(0)
})

test('inviting and accepting take a fresh passkey, each for its own act only', async () => {
  expect((await post(laptop, '/client/docks', { attempt: 'no-key' })).status).toBe(400)
  const forConfirm = await passkey(laptop, { for: 'accept', link: 'vocorum-dock://127.0.0.1:20001/1/AAAAAAAAAAAAAAAAAAAAAA#' + 'A'.repeat(43) + '.' + 'B'.repeat(43) })
  expect((await post(laptop, '/client/docks', { attempt: 'wrong-key', ...forConfirm })).status).toBe(400)
  const press = await passkey(laptop, { for: 'invite' })
  const made = await post(laptop, '/client/docks', { attempt: 'with-key', ...press })
  expect(made.status).toBe(200)
  const dock = ((await made.json()) as { dock: string }).dock
  // Used once: the same press again is refused.
  expect((await post(laptop, '/client/docks', { attempt: 'again', ...press })).status).toBe(400)
  expect((await laptop.fetch(`/client/docks/${dock}`, { method: 'DELETE' })).status).toBe(200)
  expect((await laptop.json('/client/docks')).invites).toEqual([])
})

test('a change confirmed with the passkey gets the hub signature over exactly that statement', async () => {
  const { confirmStatement } = await import('../src/dock-listener.ts')
  const statement = { dock: 'd1', repair: 0, epoch: 4, commit_hash: 'C'.repeat(43), action: 'add', devices: ['dev-b', 'dev-a'] }
  expect((await post(laptop, '/client/docks/confirm', statement)).status).toBe(400)
  const answer = await post(laptop, '/client/docks/confirm', { ...statement, ...(await passkey(laptop, { for: 'confirm', ...statement })) })
  expect(answer.status).toBe(200)
  const { signature } = (await answer.json()) as { signature: string }
  const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(t.hub.dockListener!['identity'].dockKey, 'base64').toString('base64url') }, format: 'jwk' })
  const text = confirmStatement('d1', 0, 4, 'C'.repeat(43), 'add', ['dev-a', 'dev-b'])
  expect(crypto.verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64'))).toBe(true)
  // A passkey given for one statement does not sign another.
  const other = { ...statement, action: 'remove' }
  expect((await post(laptop, '/client/docks/confirm', { ...other, ...(await passkey(laptop, { for: 'confirm', ...statement })) })).status).toBe(400)
  // Only a device in that dock.
  expect((await post(laptop, '/client/docks/confirm', { ...statement, dock: 'nope' })).status).toBe(404)
})

test('an invite gives a link to this hub, is listed without its token, and can be withdrawn; a link to itself is refused', async () => {
  const answer = await post(laptop, '/client/docks', { attempt: 'a-1', ...(await passkey(laptop, { for: 'invite' })) })
  const made = (await answer.json()) as { link: string; dock: string }
  expect(answer.status, JSON.stringify(made)).toBe(200)
  expect(made.link).toMatch(/^vocorum-dock:\/\/127\.0\.0\.1:\d+\/1\//)
  const listed = await laptop.json('/client/docks')
  expect(listed.invites.map((i: { dock: string }) => i.dock)).toEqual([made.dock])
  expect(JSON.stringify(listed)).not.toContain(made.link.split('.').pop())
  const toItself = await post(laptop, '/client/docks/accept', { link: made.link, ...(await passkey(laptop, { for: 'accept', link: made.link })) })
  expect([toItself.status, ((await toItself.json()) as { error: string }).error]).toEqual([400, 'This link is to this hub'])
  expect((await post(laptop, '/client/docks/accept', { link: 'https://example.com' })).status).toBe(400)
  expect((await laptop.fetch(`/client/docks/invites/${made.dock}`, { method: 'DELETE' })).status).toBe(200)
  expect((await laptop.json('/client/docks')).invites).toEqual([])
  expect((await sam.fetch('/client/docks', { method: 'POST', json: { attempt: 'x' } })).status).toBe(403)
})

test('one press for a whole action: the hub signs statements of that action, those devices and docks only', async () => {
  const statement = (epoch: number, over: Record<string, unknown> = {}) => ({ dock: 'd1', repair: 0, epoch, commit_hash: 'D'.repeat(43), action: 'add', devices: ['dev-x'], ...over })
  const act = { docks: ['d1'], action: 'add', devices: ['dev-x'] }
  expect((await post(laptop, '/client/docks/act', act)).status).toBe(400)
  expect((await post(laptop, '/client/docks/act', { ...act, docks: ['nope'], ...(await passkey(laptop, { for: 'act', ...act, docks: ['nope'] })) })).status).toBe(404)
  expect((await post(laptop, '/client/docks/act', { ...act, ...(await passkey(laptop, { for: 'act', ...act })) })).status).toBe(200)
  // The same action built again (a refused commit): another epoch and hash, no new press.
  for (const epoch of [5, 6]) expect((await post(laptop, '/client/docks/confirm', statement(epoch, { commit_hash: String(epoch).repeat(43) }))).status).toBe(200)
  // Inside that window: adding another device, adding one more, removing, and a repair each take their own press.
  for (const over of [{ devices: ['dev-y'] }, { devices: ['dev-x', 'dev-y'] }, { action: 'remove' }, { action: 'repair' }]) expect((await post(laptop, '/client/docks/confirm', statement(7, over))).status).toBe(400)
  // Not for another device of the same person, nor another dock.
  const tablet = await pairedDevice(t.hub, 'tablet')
  const tabletId = (await t.hub.store.listDevices()).find((d) => d.name === 'tablet')!.id
  await t.hub.dock!.addDevice('d1', tabletId)
  expect((await post(tablet, '/client/docks/confirm', statement(7))).status).toBe(400)
  await t.hub.dock!.createDock({ id: 'd2', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
  await t.hub.dock!.addDevice('d2', ids['laptop']!)
  expect((await post(laptop, '/client/docks/confirm', statement(1, { dock: 'd2' }))).status).toBe(400)
})

test('accepting names the whole link: a press for one link is not one for another with the same dock id', async () => {
  const fp = 'A'.repeat(43)
  const one = `vocorum-dock://127.0.0.1:20001/1/AAAAAAAAAAAAAAAAAAAAAA#${fp}.${'B'.repeat(43)}`
  const two = `vocorum-dock://127.0.0.1:20002/1/AAAAAAAAAAAAAAAAAAAAAA#${fp}.${'B'.repeat(43)}`
  const press = await passkey(laptop, { for: 'accept', link: one })
  expect((await post(laptop, '/client/docks/accept', { link: two, ...press })).status).toBe(400)
  // The press for the first link opens its window: a retry while the other hub does not answer takes no new one.
  const first = await post(laptop, '/client/docks/accept', { link: one, ...(await passkey(laptop, { for: 'accept', link: one })) })
  expect(first.status).toBe(502)
  const again = await post(laptop, '/client/docks/accept', { link: one })
  expect(again.status).toBe(502)
})

test('a mailbox that fails holds up no signing out, and no reload', async () => {
  const tablet = await pairedDevice(t.hub, 'tablet')
  for (const d of await t.hub.store.listDevices()) ids[d.name] = d.id
  const gone: string[] = []
  const cut = t.hub.disconnectDevice.bind(t.hub)
  t.hub.disconnectDevice = (id) => { gone.push(id); cut(id) }
  t.hub.dock!.close()
  expect((await laptop.fetch(`/client/devices/${ids['tablet']}`, { method: 'DELETE' })).status).toBe(200)
  expect(gone).toContain(ids['tablet'])
  expect((await tablet.fetch('/client/state')).status).toBe(401)
  gone.length = 0
  await t.hub.reload()
  expect(gone).toContain(ids['tablet'])
})
