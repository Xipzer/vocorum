// A person's own words on their profile (src/bio.ts): kept by the hub, sent with the person to whoever may see them and
// to nobody else, in the backup with the rest, and still there after a while on a hub from before it.
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { backup } from '../src/backup.ts'
import { BIO_MAX, bioText } from '../src/bio.ts'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const LOGIN_OF = { alex: 'alex@example.com', sam: 'sam@example.com' }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, alex: TestDevice, sam: TestDevice
const seen: Record<'alex' | 'sam', Array<{ t: string; d: any }>> = { alex: [], sam: [] }
const sockets: WebSocket[] = []

const join = async (name: 'alex' | 'sam', guild: string) => {
  const invite = await owner.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: name } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: LOGIN_OF[name] })
  await t.hub.reload()
  const device = new TestDevice(t.hub, { 'tailscale-user-login': LOGIN_OF[name] })
  await device.pair(invite.code)
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': LOGIN_OF[name] } })
  sockets.push(ws)
  ws.on('message', (data) => seen[name].push(JSON.parse(String(data))))
  await new Promise((done) => ws.once('open', done))
  return device
}
const write = (bio: unknown) => owner.fetch('/client/me', { method: 'PATCH', json: { bio } })
const inState = async (device: TestDevice) => (await device.json('/client/state')).users.find((u: { id: string }) => u.id === t.config.ownerUserId)

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'laptop')
  alex = await join('alex', t.config.guildId)
  // Sam shares no server with the owner's other people; the owner is in both, so may be seen by both.
  sam = await join('sam', (await owner.json('/client/guilds', { method: 'POST', json: { name: 'Harbour' } })).id)
}, 60_000)
afterAll(async () => {
  for (const ws of sockets) ws.close()
  await t.cleanup()
})

test('the words are kept as written: line breaks stay, what would hide or turn round goes', () => {
  expect(bioText('  Boats.\r\nhttps://example.com \n\n\n\nMore\tboats  ')).toBe('Boats.\nhttps://example.com\n\nMore boats')
  expect(bioText('a\u0000b\u202Ec\u2066d\u0085e\u2028f')).toBe('abcdef')
  expect(bioText('\u{1F469}\u200D\u{1F680} שלום')).toBe('\u{1F469}\u200D\u{1F680} שלום')
  expect(bioText(' \n ')).toBe('')
  // A megabyte from somebody else's device must not hold the hub.
  for (const long of [' '.repeat(1e6) + 'x', ('\n'.repeat(2) + ' ').repeat(3e5) + 'x', '\n'.repeat(1e6) + 'x']) {
    const began = performance.now()
    expect(bioText(long)).toBe('x')
    expect(performance.now() - began).toBeLessThan(1000)
  }
})

test('his own, for those who may see him, with the person and at once', async () => {
  expect((await owner.json('/client/state')).features).toContain('bio')
  expect(await inState(alex)).not.toHaveProperty('bio')
  const said = await write('I look after the harbour page.\nhttps://example.com/harbour')
  expect(((await said.json()) as { user: { bio: string } }).user.bio).toBe('I look after the harbour page.\nhttps://example.com/harbour')
  for (const name of ['alex', 'sam'] as const) await waitFor(() => seen[name].find((e) => e.t === 'USER_UPDATE' && e.d.id === t.config.ownerUserId && e.d.bio?.startsWith('I look after')))
  for (const device of [owner, alex, sam]) expect((await inState(device)).bio).toBe('I look after the harbour page.\nhttps://example.com/harbour')
})

test('the words of someone he shares no server with reach nobody', async () => {
  const alexId = (await alex.json('/client/me')).user.id
  seen.sam.length = 0
  await alex.json('/client/me', { method: 'PATCH', json: { bio: 'Only for the first server' } })
  await waitFor(async () => (await owner.json('/client/state')).users.find((u: { id: string }) => u.id === alexId)?.bio === 'Only for the first server')
  expect(JSON.stringify(await sam.json('/client/state'))).not.toContain('Only for the first server')
  expect(JSON.stringify(seen.sam)).not.toContain('Only for the first server')
})

test('too long, or no words at all: refused and unchanged; nobody writes for another; markup stays text', async () => {
  const before = (await inState(owner)).bio
  for (const bio of ['x'.repeat(BIO_MAX + 1), 7, ['a'], { text: 'a' }]) expect((await write(bio)).status).toBe(400)
  expect((await inState(owner)).bio).toBe(before)
  await alex.json('/client/me', { method: 'PATCH', json: { id: t.config.ownerUserId, user_id: t.config.ownerUserId, bio: 'mine' } })
  expect((await inState(owner)).bio).toBe(before)
  expect((await write('x'.repeat(BIO_MAX))).status).toBe(200)
  await write('<b onclick="x()">hello</b>')
  expect((await inState(alex)).bio).toBe('<b onclick="x()">hello</b>')
})

test('it is in a backup, outlives a restart and a while on an older hub, and goes when it is emptied', async () => {
  await write('Still here')
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'bio-'))
  await backup(t.paths, path.join(copy, 'b'))
  const saved = new DatabaseSync(path.join(copy, 'b', 'hub.db'), { readOnly: true })
  expect(saved.prepare('SELECT bio FROM profiles WHERE user_id = ?').get(t.config.ownerUserId)).toEqual({ bio: 'Still here' })
  saved.close()
  fs.rmSync(copy, { recursive: true, force: true })
  await t.hub.stop()
  // What a hub from before it does to the table: it names its own columns.
  const db = new DatabaseSync(path.join(t.paths.root, 'hub.db'))
  db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(t.config.ownerUserId)
  db.prepare('UPDATE profiles SET color = ?, status = ? WHERE user_id = ?').run(0x336699, 'idle', t.config.ownerUserId)
  expect(db.prepare('SELECT user_id, color, show_presence, show_activity, tailscale_login, status, custom_status, custom_status_expires FROM profiles WHERE user_id = ?').get(t.config.ownerUserId)).toMatchObject({ color: 0x336699 })
  db.close()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0 })
  await t.hub.start()
  expect(await t.hub.store.profiles().then((p) => p[t.config.ownerUserId])).toMatchObject({ bio: 'Still here', color: 0x336699, status: 'idle' })
  await t.hub.store.setProfile(t.config.ownerUserId, { bio: null })
  expect((await t.hub.store.profiles())[t.config.ownerUserId]!.bio).toBeNull()
}, 60_000)
