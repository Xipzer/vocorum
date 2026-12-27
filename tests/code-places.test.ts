// A code or link for several people or devices: a number of places, each taken once, each by a person or a device of its own.
import fs from 'node:fs'
import type http from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { backup, restore } from '../src/backup.ts'
import { hubPaths, initHub, readSecret } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { openSqlite } from '../src/sqlite.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub, owner: TestDevice, G: string
beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  // As Tailscale says it: whose device it is, also of accounts nobody here has yet.
  const login = (req: http.IncomingMessage) => String(req.headers['tailscale-user-login'] ?? '')
  Object.assign(hub.privateListener!, {
    owns: (req: http.IncomingMessage) => login(req) !== '', fromHere: () => false, unknownLogin: login,
    checkPeer: async (req: http.IncomingMessage) => hub.tailscaleLogins.has(login(req)) && login(req),
  })
  owner = await pairedDevice(hub, 'desk')
  G = config.guildId
}, 60_000)
afterAll(async () => {
  await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const make = (json: unknown, device = owner) => device.json('/client/devices/pair', { method: 'POST', json })
const invite = (json: unknown, device = owner) => device.json(`/client/guilds/${G}/invites`, { method: 'POST', json })
const look = (id: string, device = owner) => device.json(`/client/codes/${id}`)
const end = (id: string, device = owner) => device.fetch(`/client/codes/${id}`, { method: 'DELETE' })
// `login`: somebody else's own account in the private network, where he is not the owner.
let friends = 0
const comes = async (code: string, login?: string) => {
  const device = new TestDevice(hub, login ? { 'tailscale-user-login': login } : undefined)
  await device.pair(code)
  return { device, me: (await device.json('/client/state')).me.id as string }
}
const friend = (code: string) => comes(code, `friend${++friends}@example.test`)
const refused = (code: string, words: RegExp, as: (code: string) => Promise<unknown> = comes) => expect(as(code)).rejects.toThrow(words)

test('an invite for several that nobody used does not stop the clearing of people who never came', async () => {
  // First here: a used one for the same server would hide it.
  const made = await invite({ places: 2 })
  await end(made.id)
  await expect(hub.community.forgetNeverCame()).resolves.toBe(0)
})

test('a code for three devices lets in three of his own, each to be signed out alone, and no fourth', async () => {
  const made = await make({ places: 3 })
  expect(made).toMatchObject({ places: 3, taken: [], id: expect.stringMatching(/^[0-9a-f]{32}$/) })
  // It signs in as him: scanned or typed, never a link to send.
  expect(made.link).toBeNull()
  const all = [await comes(made.code), await comes(made.code)]
  expect(await look(made.id)).toMatchObject({ places: 3, open: true, taken: [{ name: expect.any(String) }, {}] })
  all.push(await comes(made.code))
  await refused(made.code, /already used/)
  const { taken, open } = await look(made.id)
  expect([taken.length, open, new Set(taken.map((d: { id: string }) => d.id)).size]).toEqual([3, false, 3])
  expect(new Set(all.map((d) => d.me))).toEqual(new Set([(await owner.json('/client/state')).me.id]))
  // Each says where it was let in, also those before the last.
  const devices = (await owner.json('/client/devices')).devices as Array<{ id: string; added_on?: unknown }>
  expect(taken.every((d: { id: string }) => devices.find((x) => x.id === d.id)?.added_on)).toBe(true)
  await hub.store.revokeDevice(taken[1].id)
  expect((await all[1]!.device.fetch('/client/state')).status).not.toBe(200)
  expect((await all[0]!.device.fetch('/client/state')).status).toBe(200)
})

test('eight at once on two places: two are in', async () => {
  const made = await make({ places: 2 })
  const came = await Promise.allSettled(Array.from({ length: 8 }, () => comes(made.code)))
  expect(came.filter((c) => c.status === 'fulfilled')).toHaveLength(2)
  expect((await look(made.id)).taken).toHaveLength(2)
})

test('one place where nothing is said; anything but 1 to 10 is refused', async () => {
  const made = await make({})
  expect(made.places).toBe(1)
  await comes(made.code)
  await refused(made.code, /already used/)
  for (const places of [0, 11, 1.5, '3', null]) expect((await owner.fetch('/client/devices/pair', { method: 'POST', json: { places } })).status).toBe(400)
  expect((await owner.fetch(`/client/guilds/${G}/invites`, { method: 'POST', json: { username: 'sam', places: 2 } })).status).toBe(400)
})

test('one press ends the rest, and who is in stays in', async () => {
  const made = await make({ places: 5 })
  const first = await comes(made.code)
  expect((await end(made.id)).status).toBe(200)
  await refused(made.code, /expired/)
  expect((await first.device.fetch('/client/state')).status).toBe(200)
  expect(await look(made.id)).toMatchObject({ open: false, places: 5, taken: [{}] })
})

test('an invite for three: three new people, none of them the owner or each other', async () => {
  const made = await invite({ places: 3 })
  expect(made.user).toBeUndefined()
  // What is sent opens without the app too.
  expect([made.link, made.link.length < 210]).toEqual([made.ways.link, true])
  const came = await Promise.all([friend(made.code), friend(made.code), friend(made.code)])
  const people = came.map((c) => c.me), me = (await owner.json('/client/state')).me.id
  expect(new Set([...people, me]).size).toBe(4)
  await refused(made.code, /already used/, friend)
  const { taken } = await look(made.id)
  expect(new Set(taken.map((p: { id: string }) => p.id))).toEqual(new Set(people))
  expect(new Set(taken.map((p: { name: string }) => p.name)).size).toBe(3)
  // One account takes one place, and one that is somebody's here takes none.
  const more = await invite({ places: 3 })
  await refused(more.code, /belongs to someone else/, (code) => comes(code, 'friend1@example.test'))
  await refused(more.code, /belongs to someone else/)
  expect((await look(more.id)).taken).toEqual([])
  // In that server, with nothing more than anybody there.
  const access = await hub.access.guild(people[0]!, G)
  expect([access!.owner, access!.perms & P.ADMINISTRATOR, access!.perms & P.MANAGE_GUILD]).toEqual([false, 0n, 0n])
  // The hub does not know what they are called: the page asks, once.
  expect((await came[0]!.device.json('/client/state')).nameless).toBe(true)
  await came[0]!.device.json('/client/me', { method: 'PATCH', json: { global_name: 'Sam' } })
  expect((await came[0]!.device.json('/client/state')).nameless).toBeUndefined()
  expect((await look(made.id)).taken.map((p: { name: string }) => p.name)).toContain('Sam')
  // The username follows, once, and never takes another's.
  await came[1]!.device.json('/client/me', { method: 'PATCH', json: { global_name: 'Sám' } })
  await came[0]!.device.json('/client/me', { method: 'PATCH', json: { global_name: 'Samuel' } })
  const called = async (id: string) => (await hub.twin.prisma.user.findUnique({ where: { id } }))!.username
  expect([await called(people[0]!), await called(people[1]!)]).toEqual(['sam', 'sam2'])
})

test('an invite is as good as who made it, and no other person sees or ends a code', async () => {
  const kay = await memberDevice(hub, 'kay'), rob = await memberDevice(hub, 'rob')
  const role = await hub.twin.createRole({ guildId: G, name: 'hosts', permissions: String(P.MANAGE_GUILD) })
  const roles = (roles: string[]) => owner.json(`/client/guilds/${G}/members/${kay.userId}/roles`, { method: 'PUT', json: { roles } })
  await roles([role.id])
  const made = await invite({ places: 4 }, kay.device)
  await friend(made.code)
  for (const other of [rob.device]) {
    expect((await other.fetch(`/client/codes/${made.id}`)).status).toBe(404)
    expect((await end(made.id, other)).status).toBe(404)
  }
  // Who manages the server sees those that are open, whoever made them; nobody else does.
  const open = (device: TestDevice) => device.fetch(`/client/guilds/${G}/invites`)
  expect(((await (await open(owner)).json()) as any[]).map((i: { id: string }) => i.id)).toContain(made.id)
  expect((await open(rob.device)).status).toBe(403)
  const mine = await make({ places: 2 })
  expect(((await (await open(owner)).json()) as any[]).map((i: { id: string }) => i.id)).not.toContain(mine.id)
  expect((await kay.device.fetch(`/client/codes/${mine.id}`)).status).toBe(404)
  await roles([])
  await refused(made.code, /invite has ended/, friend)
  expect((await look(made.id)).taken).toHaveLength(1)
  await roles([role.id])
  const again = await invite({ places: 4 }, kay.device)
  await hub.store.revokeDevice((await hub.store.listDevices()).find((d) => d.userId === kay.userId && !d.revokedAt)!.id)
  await refused(again.code, /expired|ended/, friend)
})

test('the id opens nothing, and the hub keeps no code', async () => {
  const made = await make({ places: 2 }), open = await invite({ places: 2 })
  await refused(made.id.slice(0, 10), /Unknown|code/)
  const kept = JSON.stringify((await hub.store.db.execute('SELECT * FROM pairings')).rows)
  for (const code of [made.code, open.code]) expect(kept).not.toContain(code)
})

test('what an agent asked for, and a backup, hold nothing that lets anybody in', async () => {
  const admin = async (method: string, json?: unknown) => (await fetch(`http://127.0.0.1:${hub.port}/admin/requests`, { method, headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}) })).json() as Promise<any>
  const { id, summary } = await admin('POST', { method: 'POST', route: `/client/guilds/${G}/invites`, body: { places: 4 }, reason: 'sample', origin: 'fixture' })
  expect(summary).toMatch(/^Invite up to 4 new people, whoever opens the link, to /)
  const { challengeId, options } = await owner.json(`/client/requests/${id}/approve/options`, { method: 'POST', json: {} })
  await owner.json(`/client/requests/${id}/approve`, { method: 'POST', json: { challengeId, response: owner.authenticator.authenticate(options, owner.origin) } })
  const answer = await owner.json('/client/requests'), mine = (answer.requests ?? answer).find((r: { id: string }) => r.id === id).result
  expect(mine.link).toContain(mine.code)
  const seen = JSON.stringify(await admin('GET'))
  expect(seen).toContain(id)
  expect(seen).not.toContain(mine.code)
  const open = await make({ places: 3 }), to = `${t.paths.root}-copy`, back = `${t.paths.root}-back`
  try {
    await backup(t.paths, to)
    for (const file of fs.readdirSync(to, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()))
      for (const code of [mine.code, open.code]) expect(fs.readFileSync(`${file.parentPath}/${file.name}`).includes(code), file.name).toBe(false)
    // Here it still opens; in a hub made from the copy it does not, also by its sum.
    await friend(mine.code)
    await restore(hubPaths(back), to)
    const rows = (await openSqlite(`file:${back}/hub.db`).execute('SELECT max(expires_at) AS until FROM pairings WHERE used_at IS NULL')).rows
    expect(Number(rows[0]!['until'])).toBe(0)
  } finally {
    for (const dir of [to, back]) fs.rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
