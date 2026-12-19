// A roster change in a thread everyone in the channel may read is told to every connected reader
// (thread-roster-readers.test.ts), and each is checked against their permission view. Joining or
// leaving such a thread changes nobody's access, so those views stay cached: the change costs a
// lookup per connected person, not a rebuild of everyone's view. Only a private thread, where
// membership is access, starts the views again.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const guild = () => `/client/guilds/${t.config.guildId}`

async function peer(username: string) {
  const { user, code } = await owner.json(`${guild()}/invites`, { method: 'POST', json: { username } })
  const login = `${username}@example.test`
  await t.hub.store.setProfile(user.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(code)
  return { id: user.id as string, device }
}

// A connected window of this person, recording the events it is sent.
function connect(userId: string) {
  const frames: Array<{ t: string; d: unknown }> = []
  const socket = { readyState: 1, OPEN: 1, send: (text: string) => frames.push(JSON.parse(text)), close() {}, terminate() {}, ping() {}, on() {}, once() {} }
  const sockets = t.hub.events['sockets'] as unknown as Map<object, object>
  sockets.set(socket, { sequence: 0, deviceId: `window-${userId}`, userId, name: 'window', kind: 'app', channelId: null, visible: true, live: null, typing: null, takes: new Set() })
  return frames
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
}, 60_000)

afterAll(() => t?.cleanup())

test('joining a thread anyone in its channel may read tells every reader without rebuilding their permission views', async () => {
  const people = [await peer('first'), await peer('second'), await peer('third'), await peer('fourth')]
  const { id: parent } = await owner.json(`${guild()}/channels`, { method: 'POST', json: { name: 'roster_cost' } })
  const start = await owner.json(`/client/channels/${parent}/messages`, { method: 'POST', json: { content: 'Starter' } })
  const { id } = await owner.json(`/client/channels/${parent}/messages/${start.id}/threads`, { method: 'POST', json: { name: 'Open plans' } })
  const windows = people.map((p) => connect(p.id))
  const told = () => windows.filter((frames) => frames.some((f) => f.t === 'THREAD_ROSTER_CHANGED' && (f.d as { id: string }).id === id)).length
  // Settle: every connected person's view is built once.
  await t.hub.events['queue']
  for (const p of people) await t.hub.access.view(p.id)
  const views = t.hub.access['views'] as Map<string, unknown>
  const built = vi.spyOn(views, 'set')
  await people[0]!.device.json(`/client/channels/${id}/thread-members/@me`, { method: 'PUT' })
  await waitFor(() => told() === people.length)
  await t.hub.events['queue']
  expect(built).not.toHaveBeenCalled()
  built.mockRestore()
})

test('someone the gateway adds to a private thread sees it at once', async () => {
  const added = await peer('added')
  const { id: parent } = await owner.json(`${guild()}/channels`, { method: 'POST', json: { name: 'roster_private' } })
  const start = await owner.json(`/client/channels/${parent}/messages`, { method: 'POST', json: { content: 'Starter' } })
  const { id } = await owner.json(`/client/channels/${parent}/messages/${start.id}/threads`, { method: 'POST', json: { name: 'Quiet plans' } })
  await t.hub.twin.prisma.channel.update({ where: { id }, data: { type: 12 } })
  t.hub.access.invalidate()
  expect(await t.hub.access.can(added.id, id, 0n)).toBe(false)
  await t.hub.twin.simulateThreadMember({ channelId: id, userId: added.id, joined: true })
  await waitFor(async () => await t.hub.access.can(added.id, id, 0n))
})
