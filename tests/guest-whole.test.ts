// A guest from his first sign-in to the end of it, over a restart of the hub in each step (R170): what he has, what the
// owner sees in View as, a phone he lost, a share that was stopped, and access that is ended.

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type http from 'node:http'
import WebSocket from 'ws'
import { GUEST_ROUTES } from '../src/guests.ts'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
const LOGIN = 'toni@example.org'
const c = (path: string, method = 'POST', json: unknown = {}) => owner.json(path, method === 'GET' ? {} : { method, json })
const upload = async (name: string) => {
  const form = new FormData()
  form.append('file', new Blob([`words of ${name}`]), name)
  return (await owner.json('/client/uploads', { method: 'POST', body: form })).id as string
}
// The same browser at the hub as it runs now.
const again = (d: TestDevice) => {
  const now = new TestDevice(t.hub, { 'tailscale-user-login': d.tailscaleLogin })
  return Object.assign(now, { cookie: d.cookie, authenticator: d.authenticator })
}
async function restart(...devices: TestDevice[]) {
  const { port } = t.hub
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port, webDir: t.hub.options.webDir, extensions: [] })
  await t.hub.start()
  // `fetch` may still hold a connection of the hub before: once an answer has come, it has seen those end.
  await waitFor(() => fetch(`${t.hub.localUrl}/`).then((r) => r.arrayBuffer()).then(() => true, () => false))
  owner = again(owner)
  return devices.map(again)
}
const open = (d: TestDevice, into: any[]) => new Promise<WebSocket>((resolve) => {
  const s = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': d.tailscaleLogin } })
  s.on('message', (data) => into.push(JSON.parse(String(data))))
  s.once('open', () => resolve(s))
})
/** All a device is told of the hub, without what is the device's own. */
async function all(ask: (path: string) => Promise<Response>, places: string[]) {
  const state = (await (await ask('/client/state')).json()) as any
  for (const key of ['device', 'notifications', 'history', 'read']) delete state[key]
  const said = []
  for (const id of places) said.push([id, await ask(`/client/channels/${id}/messages`).then(async (r) => (r.ok ? ((await r.json()) as any).messages : r.status))])
  return JSON.parse(JSON.stringify({ state, said }).replaceAll(t.origin(), 'hub').replaceAll(t.hub.localUrl, 'hub'))
}
const toni = { id: '', code: '', share: '', before: '', since: '', work: '', other: '', plans: '' }
let phone: TestDevice

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub)
  toni.plans = (await c(`/client/guilds/${t.config.guildId}/channels`, 'POST', { name: 'plans', type: 0 })).id
  const thread = async (name: string) => (await c(`/client/channels/${toni.plans}/messages/${(await c(`/client/channels/${toni.plans}/messages`, 'POST', { content: `starts ${name}` })).id}/threads`, 'POST', { name })).id as string
  toni.work = await thread('work')
  toni.other = await thread('other quillfern')
  toni.before = await upload('before.txt')
  await c(`/client/channels/${toni.work}/messages`, 'POST', { content: 'before quillfern', attachmentIds: [toni.before] })
  const made = await c('/client/shares', 'POST', { new_name: 'Toni', kind: 'thread', ids: [toni.work], from: 'now', files: true })
  Object.assign(toni, { id: made.person.id, code: made.person.code, share: made.shares[0] })
  await t.hub.store.setProfile(toni.id, { tailscaleLogin: LOGIN })
}, 60_000)
afterAll(() => t?.cleanup())

test('a code from before a restart lets him in; he has what was said since, its file, and nothing else', async () => {
  await restart()
  await t.hub.refreshLogins()
  phone = new TestDevice(t.hub, { 'tailscale-user-login': LOGIN })
  await phone.pair(toni.code)
  toni.since = await upload('since.txt')
  await c(`/client/channels/${toni.work}/messages`, 'POST', { content: 'said since, password: Hunter-22-xy', attachmentIds: [toni.since] })
  const has = await all((p) => phone.fetch(p), [toni.work, toni.other, toni.plans])
  expect(has.said.map(([, m]: any) => (Array.isArray(m) ? m.map((x) => x.content.split(',')[0]) : m))).toEqual([['said since'], 404, 404])
  expect(JSON.stringify(has)).not.toMatch(/quillfern|Hunter-22/)
  expect([(await phone.fetch(`/attachments/${toni.since}/since.txt`)).status, (await phone.fetch(`/attachments/${toni.before}/before.txt`)).status]).toEqual([200, 404])
})

test('after a restart he has the same to the letter, View as shows the same, and a view from before is over', async () => {
  const places = [toni.work, toni.other, toni.plans]
  const was = await all((p) => phone.fetch(p), places)
  const before = (await c(`/client/people/${toni.id}/view`)).pass
  ;[phone] = await restart(phone) as [TestDevice]
  expect(await all((p) => phone.fetch(p), places)).toEqual(was)
  const seen = (pass: string) => (p: string) => owner.fetch(p, { headers: { 'x-vocorum-view': pass } })
  expect((await seen(before)('/client/state')).status).toBe(410)
  const { pass } = await c(`/client/people/${toni.id}/view`)
  expect(await all(seen(pass), places)).toEqual(was)
})

test('he lost his phone: a new code shuts it out of everything at once, and his next one has the same', async () => {
  const places = [toni.work, toni.other]
  const was = await all((p) => phone.fetch(p), places)
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: 'https://fcm.googleapis.com/fcm/send/lost', keys: { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) } } })
  expect((await t.hub.store.pushSubscriptions()).some((s) => s.endpoint.endsWith('/lost'))).toBe(true)
  const lost: any[] = [], line = await open(phone, lost), closed = new Promise((r) => line.once('close', r))
  expect((await owner.fetch(`/client/users/${toni.id}/welcome`, { method: 'POST', json: {} })).status).toBe(409)
  expect((await phone.fetch('/client/state')).status).toBe(200)
  const { code } = await c(`/client/users/${toni.id}/welcome`, 'POST', { again: true })
  await closed
  const heard = lost.length
  await c(`/client/channels/${toni.work}/messages`, 'POST', { content: 'for his next phone' })
  const [found] = await restart(phone) as [TestDevice]
  for (const { method, path } of GUEST_ROUTES) expect([path, (await found.fetch(path.replace(':mid', toni.work).replace(':id', toni.work), { method, ...(method !== 'GET' && { json: {} }) })).status]).toEqual([path, 401])
  expect((await found.fetch(`/attachments/${toni.since}/since.txt`)).status).toBeGreaterThanOrEqual(401)
  await expect(found.login()).rejects.toThrow(/403/)
  await expect(found.pair(toni.code)).rejects.toThrow()
  expect(lost.length).toBe(heard)
  expect((await t.hub.store.pushSubscriptions()).filter((s) => s.endpoint.endsWith('/lost'))).toEqual([])
  const next = new TestDevice(t.hub, { 'tailscale-user-login': LOGIN })
  await next.pair(code)
  const has = await all((p) => next.fetch(p), places)
  expect(has.said[0][1].map((m: any) => m.id).slice(0, -1)).toEqual(was.said[0][1].map((m: any) => m.id))
  expect(has.said[1]).toEqual(was.said[1])
  // Once more, and the code he had is void.
  await expect(new TestDevice(t.hub, { 'tailscale-user-login': LOGIN }).pair(code)).rejects.toThrow()
  phone = next
})

test('stopped stays stopped over a restart, an Undo from before it is too late, and ended stays ended', async () => {
  const { undo } = await c(`/client/shares/${toni.share}`, 'DELETE')
  ;[phone] = await restart(phone) as [TestDevice]
  expect(await owner.fetch(`/client/shares/undo/${undo}`, { method: 'POST', json: {} }).then((r) => r.status)).toBe(410)
  const state = await phone.json('/client/state')
  expect([state.guest, state.threads, state.frames, state.guilds]).toEqual([true, [], [], []])
  for (const p of [`/client/channels/${toni.work}/messages`, `/attachments/${toni.since}/since.txt`]) expect([p, (await phone.fetch(p)).status]).toEqual([p, 404])
  await c('/client/shares', 'POST', { user_id: toni.id, kind: 'thread', ids: [toni.work], from: 'now', files: false })
  expect((await phone.json('/client/state')).threads).toHaveLength(1)
  await c(`/client/people/${toni.id}/end`)
  ;[phone] = await restart(phone) as [TestDevice]
  expect([[401, 403].includes((await phone.fetch('/client/state')).status), t.hub.guests.is(toni.id), t.hub.guests.here(toni.id), t.hub.guests.of(toni.id)]).toEqual([true, true, false, []])
})

test('whatever stands at the switch but yes is no', async () => {
  const { person } = await c('/client/shares', 'POST', { new_name: 'Kim', kind: 'thread', ids: [toni.work], from: 'start', files: true })
  await t.hub.store.setProfile(person.id, { tailscaleLogin: 'kim@example.org' })
  await t.hub.refreshLogins()
  const kim = new TestDevice(t.hub, { 'tailscale-user-login': 'kim@example.org' })
  await kim.pair(person.code)
  expect((await kim.fetch('/client/state')).status).toBe(200)
  try {
    for (const said of ['true', 1, 'yes', {}, null, undefined, false]) {
      ;(t.config as { guests?: unknown }).guests = said
      expect([said, (await kim.fetch('/client/state')).status, (await owner.fetch('/client/shares/readers')).status]).toEqual([said, 404, 404])
    }
  } finally { t.config.guests = true }
  expect((await kim.fetch('/client/state')).status).toBe(200)
})

test('at the hub\'s own address, from a Tailscale account it has never seen: the code ties that account to him, and no other gets in with his', async () => {
  // As friends.test.ts: the account a request comes from is named in a header, as Tailscale's whois names it in real life.
  const unknown = new WeakMap<http.IncomingMessage, string>(), hub = t.hub as unknown as { privateListener: unknown }
  hub.privateListener = {
    owns: (req: http.IncomingMessage) => req.headers['tailscale-user-login'] !== undefined, fromHere: () => false,
    config: { address: '127.0.0.1', names: [], port: 0 }, port: 0, appOrigins: [],
    checkPeer: async (req: http.IncomingMessage) => {
      const login = String(req.headers['tailscale-user-login'])
      if (t.hub.tailscaleLogins.has(login)) return login
      unknown.set(req, login)
      return false
    },
    unknownLogin: (req: http.IncomingMessage) => unknown.get(req) ?? null, pairingLinks: () => ({}), pause: async () => {}, stop: async () => {},
  }
  try {
    const { person } = await c('/client/shares', 'POST', { new_name: 'Lou', kind: 'thread', ids: [toni.work], from: 'start', files: false })
    const from = (login: string) => new TestDevice(t.hub, { 'tailscale-user-login': login })
    const lou = from('lou@example.org')
    expect([(await lou.fetch('/client/auth/status')).status, (await lou.fetch('/client/state')).status]).toEqual([200, 403])
    await lou.pair(person.code)
    expect((await t.hub.store.profiles())[person.id]?.tailscaleLogin).toBe('lou@example.org')
    const state = await lou.json('/client/state')
    expect([state.guest, state.threads.map((x: any) => x.name)]).toEqual([true, ['work']])
    expect((await lou.fetch(`/client/channels/${toni.other}/messages`)).status).toBe(404)
    // His next code in other hands: refused before it is spent, so it still works for him.
    const { code } = await c(`/client/users/${person.id}/welcome`, 'POST', { again: true })
    await expect(from('eve@example.org').pair(code)).rejects.toThrow(/403/)
    expect((await from('eve@example.org').fetch('/client/state')).status).toBe(403)
    const next = from('lou@example.org')
    await next.pair(code)
    // Ended: his account is forgotten too.
    await c(`/client/people/${person.id}/end`)
    expect([t.hub.tailscaleLogins.has('lou@example.org'), (await next.fetch('/client/state')).status]).toEqual([false, 403])
  } finally { hub.privateListener = null }
})
