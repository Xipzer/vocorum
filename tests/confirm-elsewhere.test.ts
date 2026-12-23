// A device with nothing to confirm with (an app paired without a key behind Touch ID or Windows Hello, a browser
// without a passkey) is told where its person can confirm instead, and one press asks for it there.
import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { readSecret } from '../src/config.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub, type TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice, bare: TestDevice, other: TestDevice
const open: WebSocket[] = []
const APPS = { key: '', none: '' }
const names = (s: { confirm_on: Array<{ name: string }> }) => s.confirm_on.map((d) => d.name).sort()

async function app(name: string, approval: boolean) {
  const raw = (k: crypto.KeyObject) => (k.export({ format: 'der', type: 'spki' }) as Buffer)
  const publicKey = raw(crypto.generateKeyPairSync('ed25519').publicKey).subarray(-32).toString('base64url')
  const approvalKey = approval ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }) : null
  const r = await fetch(`${t.hub.localUrl}/client/auth/app/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': LOGIN }, body: JSON.stringify({ code: await t.hub.store.createPairing(name), publicKey, ...(approvalKey && { approvalKey: Buffer.concat([Buffer.from([4]), Buffer.from(approvalKey.x!, 'base64url'), Buffer.from(approvalKey.y!, 'base64url')]).toString('base64url') }) }) })
  expect(r.status, await r.clone().text()).toBe(200)
  return ((await r.json()) as { device: { id: string } }).device.id
}
async function window(device: TestDevice, takes = ['confirm-here']) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  open.push(ws)
  const got: Array<{ t: string; d: any }> = []
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
  await waitFor(() => got.some((f) => f.t === 'HELLO'))
  const focus = async (visible: boolean) => { ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible, takes } })); ws.ping(); await new Promise((r) => ws.once('pong', r)) }
  await focus(true)
  return { ws, focus, asked: () => got.filter((f) => f.t === 'CONFIRM_HERE').map((f) => f.d), on: () => got.filter((f) => f.t === 'CONFIRM_ON').map((f) => f.d) }
}
const request = async () => {
  const r = await fetch(`http://127.0.0.1:${t.hub.port}/admin/requests`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: 'sam' }, reason: 'Help', origin: 'test' }) })
  return (await r.json()) as { id: string; summary: string }
}
const ask = async (from: TestDevice, url: unknown) => {
  const r = await from.fetch('/client/confirm/elsewhere', { method: 'POST', json: { url } })
  return { status: r.status, body: (await r.json()) as any }
}
const settle = () => new Promise((r) => setTimeout(r, 80))
const forget = () => (t.hub.settings.elsewhere as unknown as { asked: Map<string, number[]> }).asked.clear()

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  bare = await pairedDevice(t.hub, 'Big screen')
  const { device } = await bare.json('/client/state')
  await t.hub.store.db.execute({ sql: 'DELETE FROM credentials WHERE device_id = ?', args: [device.id] })
  other = (await memberDevice(t.hub, 'robin')).device
}, 60_000)
afterAll(async () => { for (const ws of open) ws.terminate(); await t?.cleanup() })

test('with no device that can confirm, that is said, and nothing is sent', async () => {
  expect((await bare.json('/client/state')).confirm_on).toEqual([])
  expect(await ask(bare, `#/requests/${(await request()).id}`)).toMatchObject({ status: 409, body: { error: 'No other device of yours can confirm this' } })
})

test('each device knows which of his can confirm: a passkey or an app\'s own key, never an app without one, a signed-out device or another person\'s', async () => {
  const w = await window(bare)
  phone = await pairedDevice(t.hub, 'iPhone')
  APPS.key = await app('iPad', true)
  APPS.none = await app('Old laptop', false)
  const state = await bare.json('/client/state')
  expect(names(state)).toEqual(['iPad', 'iPhone'])
  expect(state.confirm_on.some((d: { id: string }) => d.id === state.device.id)).toBe(false)
  expect((await phone.json('/client/state')).confirm_on.map((d: { name: string }) => d.name)).toContain('iPhone')
  expect(names(await other.json('/client/state'))).toEqual(['robin'])
  // Told at once where the page stands open, so the button is right without a reload.
  await waitFor(() => w.on().at(-1)?.devices.length === 2)
  await t.hub.store.revokeDevice(APPS.key)
  await waitFor(() => w.on().at(-1)?.devices.length === 1)
  expect(names(await bare.json('/client/state'))).toEqual(['iPhone'])
  w.ws.terminate()
})

test('one press asks on the device that can: in front at once, else when he opens the app there, and only while it waits', async () => {
  const r = await request(), url = `#/requests/${r.id}`
  const here = await window(phone), robin = await window(other), mine = await window(bare)
  expect(await ask(bare, url)).toEqual({ status: 200, body: { devices: [expect.objectContaining({ name: 'iPhone', how: 'shown' })] } })
  await waitFor(() => here.asked().length === 1)
  expect(here.asked()[0]).toEqual({ from: { name: 'Big screen', platform: null }, url, kind: 'request', title: r.summary })
  // Behind another app: an alert or a wait, and it is there when he comes back, once.
  await here.focus(false)
  expect((await ask(bare, url)).body.devices[0].how).toBe('waits')
  await settle()
  expect(here.asked()).toHaveLength(1)
  await here.focus(true)
  await waitFor(() => here.asked().length === 2)
  await here.focus(true)
  // Decided meanwhile: nothing any more.
  await here.focus(false)
  await ask(bare, url)
  await bare.fetch(`/client/requests/${r.id}/deny`, { method: 'POST', json: {} })
  await here.focus(true)
  await settle()
  expect(here.asked()).toHaveLength(2)
  expect((await ask(bare, url)).status).toBe(404)
  // Too long ago.
  forget()
  await here.focus(false)
  await ask(bare, '#/x/terminal')
  const later = performance.now() + 11 * 60_000, clock = vi.spyOn(performance, 'now').mockImplementation(() => later)
  await here.focus(true)
  await settle()
  clock.mockRestore()
  expect(here.asked()).toHaveLength(2)
  expect([robin.asked(), mine.asked()]).toEqual([[], []])
  for (const w of [here, robin, mine]) w.ws.terminate()
})

test('a page opened on one device is asked for on no other; a request opened there still waits on the rest', async () => {
  forget()
  const pad = await pairedDevice(t.hub, 'iPad'), r = await request(), url = `#/requests/${r.id}`
  const here = await window(phone), there = await window(pad)
  await here.focus(false); await there.focus(false)
  const opened = async (d: TestDevice, u: string) => (await d.fetch('/client/confirm/opened', { method: 'POST', json: { url: u } })).json()
  await ask(bare, '#/x/terminal')
  // The one that asked comes to the page again (a reload): the others still have it.
  expect(await opened(bare, '#/x/terminal')).toEqual({ waited: false })
  expect(await opened(phone, '#/x/terminal')).toEqual({ waited: true })
  await there.focus(true); await there.focus(false)
  await ask(bare, url)
  // Another person opening the same address changes nothing for him.
  expect(await opened(other, url)).toEqual({ waited: false })
  expect(await opened(phone, url)).toEqual({ waited: true })
  await here.focus(true); await there.focus(true)
  await waitFor(() => there.asked().length === 1)
  await settle()
  expect([here.asked().length, there.asked()[0].url]).toEqual([0, url])
  expect((await phone.fetch('/client/confirm/opened', { method: 'POST', json: { url: 'https://example.test/' } })).status).toBe(400)
  for (const w of [here, there]) w.ws.terminate()
  await t.hub.store.revokeDevice('iPad')
})

test('only the places that need a confirm, and a request only by the hub\'s owner', async () => {
  forget()
  const r = await request()
  for (const url of ['#/c/12', 'https://example.test/', '#/requests/../x', '#/x/usage', 7, null, 'constructor']) expect((await ask(bare, url)).status, String(url)).toBe(400)
  expect((await ask(other, `#/requests/${r.id}`)).status).toBe(403)
  expect((await ask(bare, '#/settings/secrets')).body.devices).toHaveLength(1)
  // The asking itself opens no way in: approving still takes the key of the device that approves.
  const { challengeId } = (await (await bare.fetch(`/client/requests/${r.id}/approve/options`, { method: 'POST', json: {} })).json()) as any
  expect((await bare.fetch(`/client/requests/${r.id}/approve`, { method: 'POST', json: { challengeId, response: {} } })).status).toBeGreaterThanOrEqual(400)
})

test('an app that lost its key says so of itself alone: it is offered no more, his others are, and no word gives it back', async () => {
  const one = await app('Lost', true), two = await app('Keeps', true)
  const { token } = await t.hub.store.createSession(one, 60_000, 'bearer')
  const said = (path: string, method: string, json?: unknown) => fetch(`${t.hub.localUrl}${path}`, { method, headers: { 'tailscale-user-login': LOGIN, authorization: `Bearer ${token}`, ...(json !== undefined && { 'content-type': 'application/json' }) }, ...(json !== undefined && { body: JSON.stringify(json) }) })
  const on = async () => names(await (await said('/client/state', 'GET')).json() as never)
  expect(await t.hub.store.confirmers([one, two])).toEqual(new Set([one, two]))
  expect(await (await said('/client/devices/current/approval-key', 'DELETE')).json()).toEqual({ approves: false })
  expect(await t.hub.store.confirmers([one, two])).toEqual(new Set([two]))
  expect(await on()).toContain('Keeps')
  for (const method of ['PUT', 'POST', 'PATCH']) await said('/client/devices/current/approval-key', method, { approvalKey: 'x' })
  expect((await said(`/client/devices/${two}/approval-key`, 'DELETE')).status).toBe(404)
  expect(await t.hub.store.confirmers([one, two])).toEqual(new Set([two]))
})
