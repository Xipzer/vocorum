// With config.guests off nothing of a guest is there: one who was let in while it was on is refused at every way in,
// and so is whoever would make, share with or look as one. The ways are the program's own list.
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { GUEST_ROUTES } from '../src/guests.ts'
import { VIEW_HEADER } from '../src/guest-view.ts'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice, ws: WebSocket
let person: { id: string; code: string }, thread = '', message = '', file = '', pass = ''
const login = 'sam@example.org'
const heard: any[] = []
const say = (path: string, json: unknown) => owner.json(path, { method: 'POST', json })
const socket = (device: TestDevice, who: string) => new Promise<WebSocket | number>((resolve) => {
  const s = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': who } })
  s.once('open', () => resolve(s))
  s.once('unexpected-response', (_q, r) => resolve(r.statusCode!))
  s.once('error', () => {})
})

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub)
  const channel = (await say(`/client/guilds/${t.config.guildId}/channels`, { name: 'plans', type: 0 })).id
  const first = (await say(`/client/channels/${channel}/messages`, { content: 'begins' })).id
  thread = (await say(`/client/channels/${channel}/messages/${first}/threads`, { name: 'For Sam' })).id
  const form = new FormData()
  form.append('file', new Blob(['the plan'], { type: 'text/plain' }), 'plan.txt')
  const upload = (await owner.json('/client/uploads', { method: 'POST', body: form })).id
  message = (await say(`/client/channels/${thread}/messages`, { content: 'see this', attachmentIds: [upload] })).id
  person = (await say('/client/shares', { new_name: 'Sam', kind: 'thread', ids: [thread], from: 'start', files: true })).person
  await t.hub.store.setProfile(person.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await sam.pair(person.code)
  file = new URL((await sam.json(`/client/channels/${thread}/messages`)).messages.find((m: any) => m.id === message).attachments[0].url, sam.origin).pathname
  pass = (await say(`/client/people/${person.id}/view`, {})).pass
  ws = (await socket(sam, login)) as WebSocket
  ws.on('message', (data) => heard.push(JSON.parse(String(data))))
  // All of it works before.
  expect((await sam.fetch('/client/state')).status).toBe(200)
  expect((await sam.fetch(file)).status).toBe(200)
  expect((await owner.fetch('/client/state', { headers: { [VIEW_HEADER]: pass } })).status).toBe(200)
  t.config.guests = undefined
  t.hub.access.invalidate()
}, 60_000)

afterAll(async () => {
  ws?.terminate()
  await t?.cleanup()
})

test('every address on a guest\'s list says no', async () => {
  expect(GUEST_ROUTES.length).toBeGreaterThan(10)
  const his = (await t.hub.store.listDevices()).find((d) => d.userId === person.id)!.id
  const said = []
  for (const { method, path } of GUEST_ROUTES) {
    const at = path.replace(':mid', message).replace(':id', path.includes('/devices/') ? his : path.includes('/avatars/') ? t.config.ownerUserId : thread)
    said.push([method, path, (await sam.fetch(at, { method, ...(method !== 'GET' && { json: { name: 'x', channel_id: thread, message_id: message } }) })).status])
  }
  expect(said.filter(([, , status]) => status !== 404 && status !== 403 && status !== 401)).toEqual([])
})

test('no file, no live line, and the line that was open hears nothing', async () => {
  expect((await sam.fetch(file)).status).toBeGreaterThanOrEqual(400)
  expect(await socket(sam, login)).toBe(403)
  heard.length = 0
  await say(`/client/channels/${thread}/messages`, { content: 'nobody hears this' })
  await t.hub.events.flush()
  expect(heard.filter((e) => e.t !== 'ACCESS_CHANGED')).toEqual([])
})

test('no code and no sign-in leads further, and none is made', async () => {
  await sam.login().catch(() => {})
  expect((await sam.fetch('/client/state')).status).toBeGreaterThanOrEqual(400)
  const second = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await second.pair(await t.hub.store.createPairing('second', { userId: person.id })).catch(() => {})
  expect((await second.fetch('/client/state')).status).toBeGreaterThanOrEqual(400)
  expect((await owner.fetch(`/client/users/${person.id}/welcome`, { method: 'POST', json: {} })).status).toBeGreaterThanOrEqual(400)
  await expect(t.hub.guests.make('alex', 'Alex')).rejects.toThrow()
})

test('nobody shares or looks as one, also with a pass from before', async () => {
  expect((await owner.fetch('/client/state', { headers: { [VIEW_HEADER]: pass } })).status).toBe(404)
  for (const [method, path] of [['POST', `/client/people/${person.id}/view`], ['GET', `/client/people/${person.id}/shares`], ['POST', '/client/shares'], ['POST', '/client/shares/look']]) expect([path, (await owner.fetch(path!, { method, ...(method === 'POST' && { json: { kind: 'thread', ids: [thread] } }) })).status]).toEqual([path, 404])
  // The owner himself goes on as ever.
  expect((await owner.fetch('/client/state')).status).toBe(200)
})
