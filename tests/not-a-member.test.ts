// Someone who was removed: his app hears one certain word, on which it deletes what it kept; a browser gets a line to read.
// Where the hub is not certain who asks, the word is never said.
import type http from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TAGGED } from '../src/auth.ts'
import { readSecret } from '../src/config.ts'
import { TestDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub({ extensions: [] }) })
afterAll(async () => { await t.cleanup() })
const url = () => `http://127.0.0.1:${t.hub.port}`
const admin = (method: string, route: string, body?: unknown) => fetch(url() + route, { method, headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })

test('through a proxy: a removed person hears it, a browser gets the line, nobody else', async () => {
  const login = 'sam@example.org'
  const { code } = await (await admin('POST', '/admin/people', { username: 'sam', guilds: [t.config.guildId], tailscale_login: login })).json() as { code: string }
  const sam = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await sam.pair(code)
  expect((await sam.fetch('/client/state')).status).toBe(200)
  await admin('DELETE', '/admin/people/sam')
  for (const route of ['/client/state', '/client/auth/status']) {
    const refused = await sam.fetch(route)
    expect([refused.status, (await refused.json() as { reason?: string }).reason]).toEqual([403, 'not-a-member'])
  }
  const page = await fetch(`${url()}/`, { headers: { 'tailscale-user-login': login, accept: 'text/html,*/*' } })
  const text = await page.text()
  expect([page.status, page.headers.get('content-type')]).toEqual([403, 'text/html; charset=utf-8'])
  expect(text).toContain("You don't have access to this hub.")
  expect(text).not.toMatch(/<script|<link/)
  for (const headers of [{}, { 'tailscale-user-login': '' }, { 'tailscale-user-login': TAGGED }]) {
    const refused = await fetch(`${url()}/client/state`, { headers: headers as Record<string, string> })
    expect([refused.status, (await refused.json() as { reason?: string }).reason]).toEqual([403, undefined])
  }
})

test('on the private listener: only for an account Tailscale names, and pairing stays open', async () => {
  const hub = t.hub as unknown as { privateListener: unknown }
  const named = (req: http.IncomingMessage) => String(req.headers['x-test-peer'])
  const lou = new TestDevice(t.hub, { 'tailscale-user-login': 'lou@example.org' })
  await lou.pair((await (await admin('POST', '/admin/people', { username: 'lou', guilds: [t.config.guildId], tailscale_login: 'lou@example.org' })).json() as { code: string }).code)
  const before = hub.privateListener
  hub.privateListener = { owns: () => true, fromHere: () => false, config: { address: '127.0.0.1', names: [], port: 0 }, port: 0, appOrigins: [], checkPeer: async () => false, unknownLogin: (req: http.IncomingMessage) => (named(req) === 'unknown' ? null : named(req)) }
  try {
    const ask = async (peer: string, route: string, cookie = '') => { const r = await fetch(url() + route, { headers: { 'x-test-peer': peer, cookie } }); return [r.status, ((await r.json().catch(() => ({}))) as { reason?: string }).reason] }
    expect(await ask('sam@example.org', '/client/state')).toEqual([403, 'not-a-member'])
    expect(await ask('unknown', '/client/state')).toEqual([403, undefined])
    expect(await ask(TAGGED, '/client/state')).toEqual([403, undefined])
    // Answered there, not refused: his app hears it all the same.
    expect(await ask('sam@example.org', '/client/auth/status')).toEqual([200, 'not-a-member'])
    for (const peer of ['unknown', TAGGED]) expect(await ask(peer, '/client/auth/status')).toEqual([403, undefined])
    expect(await ask('work@example.com', '/client/auth/status', lou.cookie!)).toEqual([200, undefined])
  } finally {
    hub.privateListener = before
  }
})

test('a device that is still signed in, on another Tailscale account for now, is refused and never told to delete', async () => {
  const login = 'kim@example.org'
  const { code } = await (await admin('POST', '/admin/people', { username: 'kim', guilds: [t.config.guildId], tailscale_login: login })).json() as { code: string }
  const kim = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await kim.pair(code)
  const ask = async (as: string) => { const r = await fetch(`${url()}/client/state`, { headers: { cookie: kim.cookie!, 'tailscale-user-login': as } }); return [r.status, (await r.json() as { reason?: string }).reason] }
  expect(await ask('work@example.com')).toEqual([403, undefined])
  expect(await ask(login)).toEqual([200, undefined])
  await admin('DELETE', '/admin/people/kim')
  expect(await ask('work@example.com')).toEqual([403, 'not-a-member'])
})
