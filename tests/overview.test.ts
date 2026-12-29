// The Overview API: session state derived from a real discord.js bot's
// messages, machine health from its gateway session, and read state shared
// by every device.

import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, pairedDevice, startTestHub, waitFor, TestDevice } from './helpers.ts'
import { P } from '../src/access.ts'
import { startDemoBot } from './demo-bot.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let phone: TestDevice
let laptop: TestDevice

beforeAll(async () => {
  t = await startTestHub()
  demo = await startDemoBot(t.hub)
  phone = await pairedDevice(t.hub, 'phone')
  laptop = await pairedDevice(t.hub, 'laptop')
}, 30_000)

afterAll(async () => {
  await demo?.stop()
  await t?.cleanup()
})

type Overview = { machines: Array<{ name: string; online: boolean | null; waiting: number }>; sessions: Array<{ id: string; title: string; state: string; machine: string | null; ask?: { choices?: Array<{ label: string }> } }> }

test('a session asking the owner shows as waiting, with its machine online', async () => {
  const overview = await waitFor(async () => {
    const value = await phone.json<Overview>('/client/overview')
    return value.sessions.find((s) => s.id === demo.thread.id)?.state === 'waiting' ? value : null
  })
  const session = overview.sessions.find((s) => s.id === demo.thread.id)!
  expect(session.title).toBe('Fix footer on short turns')
  expect(session.ask?.choices).toBeUndefined() // a select is not mirrored, only all-button asks
  const machine = overview.machines.find((m) => m.name === session.machine)
  expect(machine?.online).toBe(true)
  expect(machine?.waiting).toBe(1)
})

test('the owner answering moves the session to busy', async () => {
  await phone.json(`/client/channels/${demo.thread.id}/messages`, { method: 'POST', json: { content: 'Use rebase' } })
  await waitFor(async () => (await phone.json<Overview>('/client/overview')).sessions.find((s) => s.id === demo.thread.id)?.state !== 'waiting')
})

test('read state is shared by devices and only moves forward', async () => {
  const id = demo.thread.id
  await phone.fetch('/client/read', { method: 'PUT', json: { read: { [id]: '200' } } })
  await laptop.fetch('/client/read', { method: 'PUT', json: { read: { [id]: '100' } } })
  const state = await laptop.json<{ read: Record<string, string> }>('/client/state')
  expect(state.read[id]).toBe('200')
})

test('mark unread moves the position back; the other devices follow', async () => {
  const id = demo.thread.id
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: laptop.origin, cookie: laptop.cookie!, 'tailscale-user-login': LOGIN } })
  const acks: Array<{ channel_id: string; message_id: string; manual: boolean }> = []
  ws.on('message', (raw) => {
    const event = JSON.parse(String(raw))
    if (event.t === 'MESSAGE_ACK') acks.push(event.d)
  })
  await new Promise((resolve) => ws.once('open', resolve))
  await phone.fetch('/client/read', { method: 'PUT', json: { read: { [id]: '300' } } })
  expect(await waitFor(() => acks.find((a) => a.message_id === '300'))).toMatchObject({ channel_id: id, manual: false })
  await phone.fetch('/client/read', { method: 'PUT', json: { unread: { [id]: '250' } } })
  expect(await waitFor(() => acks.find((a) => a.manual))).toEqual({ channel_id: id, message_id: '249', manual: true, none: true })
  expect((await laptop.json<{ read: Record<string, string> }>('/client/state')).read[id]).toBe('249')
  ws.close()
})

test('favourites round trip', async () => {
  await phone.fetch(`/client/favourites/${demo.thread.id}`, { method: 'PUT' })
  expect((await laptop.json<{ favourites: string[] }>('/client/state')).favourites).toEqual([demo.thread.id])
  await phone.fetch(`/client/favourites/${demo.thread.id}`, { method: 'DELETE' })
  expect((await laptop.json<{ favourites: string[] }>('/client/state')).favourites).toEqual([])
})

test('a shared machine counts only the threads its viewer can read, including after revocation', async () => {
  const starter = await demo.website.send('A shared task')
  const shared = await starter.startThread({ name: 'shared task' })
  await shared.send('Done')
  const login = 'reader@example.com'
  const invite = await phone.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.reload()
  const reader = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await reader.pair(invite.code)
  const visible = await waitFor(async () => {
    const overview = await reader.json<Overview>('/client/overview')
    return overview.sessions.some((s) => s.id === shared.id) && overview.sessions.some((s) => s.id === demo.thread.id) ? overview : null
  })
  const machine = visible.sessions.find((s) => s.id === shared.id)!.machine
  expect(machine).toBeTruthy()
  expect(visible.sessions.find((s) => s.id === demo.thread.id)?.machine).toBe(machine)
  await phone.json(`/client/channels/${demo.kimaki.id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' } })
  await phone.json(`/client/channels/${demo.thread.id}/messages`, { method: 'POST', json: { content: 'Another task' } })
  await waitFor(() => t.hub.sessions.summaryOf(demo.thread.id)?.state === 'busy')
  const restricted = await reader.json<Overview>('/client/overview')
  expect(restricted.sessions.some((s) => s.id === demo.thread.id)).toBe(false)
  expect(restricted.machines.find((m) => m.name === machine)).toMatchObject({ running: 0, waiting: 0, failed: 0 })
  expect((await phone.json<Overview>('/client/overview')).machines.find((m) => m.name === machine)).toMatchObject({ running: 1 })
})
