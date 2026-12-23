// View as (src/guest-view.ts): the owner sees what a guest sees, through the guest's own door, and only reads.

import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { VIEW_MS } from '../src/guest-view.ts'
import { TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice
let id = '', thread = '', hidden = '', file = '', pass = ''
const post = (channel: string, content: string, more: object = {}) => owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, ...more } })
const seen = (address: string, init: any = {}, by = owner, with_ = pass) => by.fetch(address, { ...init, headers: { ...init.headers, 'x-vocorum-view': with_ } })
const view = async () => (await owner.json(`/client/people/${id}/view`, { method: 'POST' })).pass as string
const window = (d: TestDevice, login: string, frames: any[], first?: unknown, route = '/client/events?view=1') => new Promise<WebSocket>((resolve) => {
  const s = new WebSocket(`ws://127.0.0.1:${t.hub.port}${route}`, { headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': login } })
  s.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  s.once('open', () => { if (first) s.send(JSON.stringify(first)); resolve(s) })
})
const over = (s: WebSocket) => new Promise<number>((r) => s.once('close', r))

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub)
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'kimaki', type: 0 } })).id
  hidden = (await post(channel, 'not shared quillfern')).id
  thread = (await owner.json(`/client/channels/${channel}/messages/${(await post(channel, 'starts')).id}/threads`, { method: 'POST', json: { name: 'work' } })).id
  const form = new FormData()
  form.append('file', new Blob(['plan']), 'plan.txt')
  file = (await owner.json('/client/uploads', { method: 'POST', body: form })).id
  await post(thread, 'with a file', { attachmentIds: [file] })
  const { person } = await owner.json('/client/shares', { method: 'POST', json: { new_name: 'Sam', kind: 'thread', ids: [thread], from: 'start', files: false } })
  id = person.id
  await t.hub.store.setProfile(id, { tailscaleLogin: 'sam@example.org' })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' })
  await sam.pair(person.code)
  pass = await view()
}, 60_000)

afterAll(() => t?.cleanup())

test('it answers what the guest\'s own device is answered', async () => {
  const his = await sam.json('/client/state'), mine = await (await seen('/client/state')).json() as any
  expect([mine.device.name, his.device.name]).toEqual(['', expect.stringMatching(/./)])
  for (const s of [his, mine]) for (const key of ['device', 'notifications']) delete s[key]
  expect(mine).toEqual(his)
  expect(mine.guest).toBe(true)
  expect(mine.features).toEqual(['guests-v1'])
  const messages = `/client/channels/${thread}/messages`
  expect(await (await seen(messages)).json()).toEqual(await sam.json(messages))
  // His own rights are not mixed in: neither a file that was not shared nor anything else of his.
  for (const address of [`/attachments/${file}`, `/client/channels/${hidden}/messages`, '/client/machines', '/client/people', `/client/people/${id}/shares`, '/client/settings']) expect([address, (await seen(address)).status >= 400]).toEqual([address, true])
  const all = await owner.json(messages), at = all.messages.find((m: any) => m.attachments.length).attachments[0].url.replace(/^https?:..[^/]*/, '')
  expect([at, (await owner.fetch(at.split('?')[0])).status]).toEqual([at, 200])
  expect((await seen(at)).status).toBeGreaterThanOrEqual(400)
})

test('it only reads: no other method anywhere, and nothing of the guest\'s is touched', async () => {
  const before = await t.hub.store.readState(id)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const address of ['/client/read', `/client/channels/${thread}/messages`, '/client/auth/logout', '/client/devices/x', `/client/people/${id}/view`, '/share', '/w/x', '/anything']) {
    expect([method, address, (await seen(address, { method, json: { read: { [thread]: hidden } } })).status]).toEqual([method, address, 403])
  }
  expect(await t.hub.store.readState(id)).toEqual(before)
  expect((await owner.fetch('/client/state')).status).toBe(200)
})

test('a pass is good for the device that asked, and one that is over is refused and never answered as the owner', async () => {
  const kim = await memberDevice(t.hub, 'kim')
  expect((await kim.device.fetch(`/client/people/${id}/view`, { method: 'POST' })).status).toBe(404)
  expect((await owner.fetch(`/client/people/${kim.userId}/view`, { method: 'POST' })).status).toBe(404)
  const second = await pairedDevice(t.hub, 'second')
  for (const d of [kim.device, sam, second]) expect((await seen('/client/state', {}, d)).status).toBe(410)
  for (const bad of ['', 'x', `${pass}x`]) for (const address of ['/client/state', `/attachments/${file}`]) expect((await seen(address, {}, owner, bad)).status).toBe(410)
  const real = performance.now.bind(performance)
  let on = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + on)
  // Each use gives it the whole time again.
  for (const _ of [1, 2, 3]) {
    // A minute to spare: on a busy machine the lines above alone take more than a second.
    on += VIEW_MS - 60_000
    expect((await seen('/client/state')).status).toBe(200)
  }
  on += VIEW_MS + 1000
  expect((await seen('/client/state')).status).toBe(410)
  clock.mockRestore()
  pass = await view()
})

test('its window hears what he hears after it named the pass, and is nobody\'s presence', async () => {
  const frames: any[] = [], quiet: any[] = []
  const w = await window(owner, owner.tailscaleLogin, frames, { op: 'view', d: { pass } })
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  w.send(JSON.stringify({ op: 'focus', d: { channel_id: thread, visible: true, app: { version: '9.9.9' } } }))
  const none = await window(owner, owner.tailscaleLogin, quiet)
  const m = await post(thread, 'now')
  await post(hidden, 'x').catch(() => {})
  await waitFor(() => frames.some((f) => f.d?.id === m.id))
  expect(quiet).toEqual([])
  expect(new Set(frames.map((f) => f.t))).toEqual(new Set(['HELLO', 'ACCESS_CHANGED', 'MESSAGE_CREATE', ...frames.some((f) => f.t === 'THREAD_UPDATE') ? ['THREAD_UPDATE'] : []]))
  // Not there: neither for who is here, nor for whether he needs an alert, nor among his devices.
  expect(t.hub.events.connections().filter((c) => c.userId === id)).toEqual([])
  expect(t.hub.events.reading(id, thread).size).toBe(0)
  expect((await owner.json(`/client/people/${id}/shares`)).devices).toHaveLength(1)
  // Whoever names no pass, or a wrong one, gets no window, and not his own either.
  none.send(JSON.stringify({ op: 'focus', d: { channel_id: thread } }))
  expect(await over(none)).toBe(4003)
  expect(quiet).toEqual([])
  const wrong = await window(owner, owner.tailscaleLogin, quiet, { op: 'view', d: { pass: 'x' } })
  expect(await over(wrong)).toBe(4003)
  expect(quiet).toEqual([])
  const closed = over(w)
  await owner.json(`/client/people/${id}/end`, { method: 'POST' })
  await t.hub.events.endExpired()
  expect(await closed).toBe(4001)
  expect((await seen('/client/state')).status).toBe(410)
  await owner.json(`/client/people/${id}/end/undo`, { method: 'POST' })
  pass = await view()
})

test('it ends with his sign-out, also a window that is open', async () => {
  const d = await pairedDevice(t.hub, 'third')
  const own = (await d.json(`/client/people/${id}/view`, { method: 'POST' })).pass
  const w = await window(d, d.tailscaleLogin, [], { op: 'view', d: { pass: own } })
  await waitFor(async () => (await seen('/client/state', {}, d, own)).status === 200)
  await new Promise((r) => setTimeout(r, 100))
  const closed = over(w)
  await d.fetch('/client/auth/logout', { method: 'POST' })
  expect(await closed).toBe(4001)
  expect((await seen('/client/state', {}, d, own)).status).toBe(401)
})

test('its page may draw nothing by an address of this hub but the app\'s own files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-page-'))
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>app</p>')
  ;(t.hub.api as any).webDir = dir
  const policy = async (address: string) => Object.fromEntries((await owner.fetch(address)).headers.get('content-security-policy')!.split('; ').map((l) => [l.split(' ')[0]!, l.split(' ').slice(1)]))
  const own = await policy('/'), as = await policy(`/view-as/${id}`)
  expect(own['img-src']).toContain("'self'")
  for (const what of ['img-src', 'media-src', 'worker-src', 'frame-src']) {
    expect(as[what]).not.toContain("'self'")
    // Of this hub only the app's own files; of other hosts what the page may show everywhere, to the letter.
    const theirs = (own[what] ?? []).filter((s) => s.startsWith('https://'))
    for (const source of theirs) expect(as[what]).toContain(source)
    for (const source of as[what]!.filter((s) => s.startsWith('http') && !theirs.includes(s))) expect(new URL(source).pathname).toMatch(/^\/(assets\/|emoji\/|icons\/|icon|favicon)/)
  }
  expect(as['script-src']).toEqual(own['script-src'])
  fs.rmSync(dir, { recursive: true })
})
