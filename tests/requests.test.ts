// Requests: an agent files a change through the local admin API; nothing
// happens until the owner approves it on a paired device with a fresh passkey
// assertion, and then it runs through the normal permission checks.

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { readSecret } from '../src/config.ts'
import { pairedDevice, startTestHub, wallClockForward, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let admin: (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-phone')
  const token = readSecret(t.paths.adminToken)
  admin = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${t.hub.port}${route}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
})

afterAll(() => t?.cleanup())

test('a delayed confirmation cannot reverse a denial or outlive its authority', async () => {
  for (const change of ['deny', 'expire', 'owner'] as const) {
    const created = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: `sample${change}` }, reason: 'sample', origin: 'fixture' })
    const id = created.json.id
    const wait = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const login = t.hub.auth.login.bind(t.hub.auth)
    const mock = vi.spyOn(t.hub.auth, 'login').mockImplementationOnce(async (...args) => {
      const result = await login(...args)
      entered.resolve()
      await wait.promise
      return result
    })
    const authority = vi.spyOn(t.hub.access, 'isHubOwner')
    try {
      const approval = approve(owner, id)
      await entered.promise
      if (change === 'deny') expect((await owner.fetch(`/client/requests/${id}/deny`, { method: 'POST', json: {} })).status).toBe(200)
      if (change === 'expire') await t.hub.store.db.execute({ sql: 'UPDATE change_requests SET expires_at = 0 WHERE id = ?', args: [id] })
      if (change === 'owner') authority.mockReturnValue(false)
      wait.resolve()
      expect.soft((await approval).status, change).toBe(change === 'owner' ? 403 : 409)
      expect.soft(await t.hub.twin.prisma.user.count({ where: { username: `sample${change}` } })).toBe(0)
    } finally { wait.resolve(); mock.mockRestore(); authority.mockRestore() }
  }
})

async function approve(device: TestDevice, id: string) {
  const { challengeId, options } = await device.json(`/client/requests/${id}/approve/options`, { method: 'POST', json: {} })
  return device.fetch(`/client/requests/${id}/approve`, { method: 'POST', json: { challengeId, response: device.authenticator.authenticate(options, device.origin) } })
}

// The person's own device, on the Tailscale account the owner let in for them.
async function deviceOf(username: string) {
  const { TestDevice } = await import('./helpers.ts')
  const login = `${username}@example.test`
  await t.hub.store.setProfile((await t.hub.twin.prisma.user.findFirstOrThrow({ where: { username } })).id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  return new TestDevice(t.hub, { 'tailscale-user-login': login })
}

test('a request changes nothing until the owner approves it with a passkey', async () => {
  const created = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: 'sam' }, reason: 'Sam helps with the docs', origin: 'agent session test' })
  expect(created.status).toBe(200)
  expect(created.json).toMatchObject({ status: 'pending', kind: 'invite a person', origin: 'agent session test', summary: `Invite a new person, sam, to ${t.config.guildName}` })
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'sam' } })).toBeNull()
  const { requests } = await owner.json('/client/requests')
  expect(requests.map((r: { id: string }) => r.id)).toContain(created.json.id)

  // Without a fresh assertion for this request: refused.
  const stale = await owner.fetch(`/client/requests/${created.json.id}/approve`, { method: 'POST', json: { challengeId: 'nope' } })
  expect(stale.status).toBe(400)

  const res = await approve(owner, created.json.id)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { result: { code: string } }
  expect(body.result.code).toMatch(/^[A-Z0-9]{10}$/)
  expect(await t.hub.twin.prisma.user.findFirst({ where: { username: 'sam' } })).not.toBeNull()
  // Decided once.
  expect((await approve(owner, created.json.id).catch(() => null))?.status ?? 409).not.toBe(200)
  const [row] = (await admin('GET', '/admin/requests')).json.requests
  expect(row.status).toBe('approved')

  // The code for the card: on the owner's devices while it can be used, never to the CLI (an
  // agent could pair as sam), and gone everywhere once used.
  expect(row.result).toMatchObject({ code: null, pairing: 'ready' })
  const card = () => owner.json('/client/requests').then((r: { requests: Array<{ id: string; result: { code: string | null; pairing: string } }> }) => r.requests.find((x) => x.id === created.json.id)!.result)
  expect(await card()).toMatchObject({ code: body.result.code, pairing: 'ready' })
  await (await deviceOf('sam')).pair(body.result.code)
  expect(await card()).toMatchObject({ code: null, pairing: 'used' })
  const stored = await t.hub.store.db.execute({ sql: 'SELECT result FROM change_requests WHERE id = ?', args: [created.json.id] })
  expect(String(stored.rows[0]!['result'])).not.toContain(body.result.code)
})

// A time sync that sets the wall clock forward is not time gone by (clock-step.test.ts).
test('a passkey confirm keeps its five minutes when the wall clock is set forward', async () => {
  const created = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: 'clockstep' }, reason: 'sample', origin: 'fixture' })
  const { challengeId, options } = await owner.json(`/client/requests/${created.json.id}/approve/options`, { method: 'POST', json: {} })
  const back = wallClockForward(6 * 60_000)
  try {
    const res = await owner.fetch(`/client/requests/${created.json.id}/approve`, { method: 'POST', json: { challengeId, response: owner.authenticator.authenticate(options, owner.origin) } })
    expect(res.status).toBe(200)
  } finally {
    back()
  }
  expect(await t.hub.twin.prisma.user.count({ where: { username: 'clockstep' } })).toBe(1)
})

test('only allowed changes can be requested, and only the owner decides', async () => {
  expect((await admin('POST', '/admin/requests', { method: 'POST', route: '/client/devices/pair', body: {} })).status).toBe(400)
  expect((await admin('POST', '/admin/requests', { method: 'POST', route: '/client/services/x/restart' })).status).toBe(400)
  const created = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: 'robin' } })
  // A person invited earlier signs in and tries to approve.
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'alex' } })
  const alex = await deviceOf('alex')
  await alex.pair(invite.code)
  expect((await alex.fetch('/client/requests')).status).toBe(403)
  expect((await alex.fetch(`/client/requests/${created.json.id}/approve/options`, { method: 'POST', json: {} })).status).toBe(403)
  expect((await admin('POST', `/admin/requests/${created.json.id}/deny`, {})).status).toBe(200)
  expect((await approve(owner, created.json.id).catch(() => ({ status: 409 }))).status).not.toBe(200)
})

test('admin routes stay off the network: a proxied request is refused', async () => {
  const token = readSecret(t.paths.adminToken)
  const res = await fetch(`http://127.0.0.1:${t.hub.port}/admin/requests`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': 'x@example.com' } })
  expect(res.status).toBe(403)
})

const proposal = async (name: string) => (await admin('POST', '/admin/requests', { method: 'PATCH', route: `/client/guilds/${t.config.guildId}`, body: { name } })).json.id as string

test('two owners race one approval and one reversal; repeats cannot mint more reversals', async () => {
  const second = await pairedDevice(t.hub, 'second-owner')
  const id = await proposal('Race fixture')
  const race = async (target: string) => (await Promise.all([approve(owner,target),approve(second,target)])).map(r=>r.status).sort()
  expect(await race(id)).toEqual([200,409])
  const undo = (device: TestDevice) => device.fetch(`/client/requests/${id}/undo`,{method:'POST',json:{}})
  const responses = await Promise.all([undo(owner),undo(second)])
  const ids = await Promise.all(responses.map(async r=>(await r.json() as {id:string}).id))
  expect(new Set(ids).size).toBe(1)
  expect(await race(ids[0]!)).toEqual([200,409])
  expect((await undo(second)).status).toBe(409)
})

test('retry cannot move a confirmation to the adjacent item or reuse it',async()=>{
  const a=await proposal('First fixture'), b=await proposal('Adjacent fixture')
  const {challengeId,options}=await owner.json(`/client/requests/${a}/approve/options`,{method:'POST',json:{}})
  const json={challengeId,response:owner.authenticator.authenticate(options,owner.origin)}
  for(const target of [b,a]) expect((await owner.fetch(`/client/requests/${target}/approve`,{method:'POST',json})).status).toBe(400)
  for(const target of [a,b])expect((await admin('POST',`/admin/requests/${target}/deny`,{})).status).toBe(200)
})

for(const change of ['expiry','rights','challenge']) test(`recheck ${change} after preparing the reversal snapshot`,async()=>{
  const id=await proposal(`Guard ${change}`)
  const access=vi.spyOn(t.hub.access,'isHubOwner'), now=vi.spyOn(performance,'now')
  const snapshot=vi.spyOn(t.hub.requests as unknown as {snapshot:()=>Promise<null>},'snapshot').mockImplementationOnce(async()=>{
    if(change==='expiry')await t.hub.store.db.execute({sql:'UPDATE change_requests SET expires_at=0 WHERE id=?',args:[id]})
    if(change==='rights')access.mockReturnValue(false)
    if(change==='challenge')now.mockReturnValue(performance.now()+301000)
    return null
  })
  const before=t.hub.guilds.find(g=>g.id===t.config.guildId)?.name
  try {
    expect((await approve(owner,id)).status).toBe(change==='expiry'?409:change==='rights'?403:400)
    expect(t.hub.guilds.find(g=>g.id===t.config.guildId)?.name).toBe(before)
  }finally{snapshot.mockRestore();access.mockRestore();now.mockRestore()}
})

test('an approved change can be undone, through a new request', async () => {
  const role = await owner.json(`/client/guilds/${t.config.guildId}/roles`, { method: 'POST', json: { name: 'docs' } })
  const sam = (await t.hub.twin.prisma.user.findFirst({ where: { username: 'sam' } }))!
  const give = await admin('POST', '/admin/requests', { method: 'PUT', route: `/client/guilds/${t.config.guildId}/members/${sam.id}/roles`, body: { roles: [role.id] } })
  expect(give.json.summary).toContain('shell')
  expect((await approve(owner, give.json.id)).status).toBe(200)
  const roles = async () => JSON.parse((await t.hub.twin.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId: t.config.guildId, userId: sam.id } } }))!.roles)
  expect(await roles()).toEqual([role.id])
  const undo = await admin('POST', `/admin/requests/${give.json.id}/undo`, { origin: 'cli' })
  expect(undo.json).toMatchObject({ status: 'pending', summary: expect.stringMatching(/^Undo: /) })
  expect(await roles()).toEqual([role.id])
  expect((await approve(owner, undo.json.id)).status).toBe(200)
  expect(await roles()).toEqual([])
  // A denied request has nothing to undo.
  const denied = await admin('POST', '/admin/requests', { method: 'PATCH', route: `/client/guilds/${t.config.guildId}`, body: { name: 'Renamed' } })
  await admin('POST', `/admin/requests/${denied.json.id}/deny`, {})
  expect((await admin('POST', `/admin/requests/${denied.json.id}/undo`, {})).status).toBe(409)
})

test('approving with a passkey makes no new session', async () => {
  const count = async () => Number((await t.hub.store.db.execute('SELECT count(*) AS n FROM sessions')).rows[0]!['n'])
  const before = await count()
  const created = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/roles`, body: { name: 'step-up-check' } })
  expect((await approve(owner, created.json.id)).status).toBe(200)
  expect(await count()).toBe(before)
})

test('one that ran out while the owner was away says so until he puts it away; one he could have answered does not', async () => {
  const DAY = 86_400_000, today = Math.floor(Date.now() / DAY), { db } = t.hub.store
  const file = async (username: string, ranOut: number) => {
    const { json } = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username }, reason: 'She asked' })
    await db.execute({ sql: 'UPDATE change_requests SET created_at = ?, expires_at = ? WHERE id = ?', args: [(ranOut - 1) * DAY + 1000, ranOut * DAY + 1000, json.id] })
    return json.id as string
  }
  // There until six days ago, and again today.
  await db.execute('DELETE FROM days_there')
  for (const day of [today - 9, today - 8, today - 7, today - 6, today]) await db.execute({ sql: 'INSERT INTO days_there (day) VALUES (?)', args: [day] })
  await t.hub.daysThere.start()
  const seen = await file('answered-late', today - 6), missed = await file('while-away', today - 3)
  const list = async () => ((await owner.json('/client/requests')).requests as Array<{ id: string; status: string; missed?: boolean }>).filter((r) => r.id === seen || r.id === missed)
  expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: missed, status: 'expired', missed: true }), expect.not.objectContaining({ missed: true })]))
  expect((await owner.fetch(`/client/requests/${missed}/approve/options`, { method: 'POST', json: {} })).status).toBe(409)
  expect((await owner.json(`/client/requests/${missed}/dismiss`, { method: 'POST', json: {} })).missed).toBeUndefined()
  expect((await list()).some((r) => r.missed)).toBe(false)
})
