// A message one computer's agent writes into another computer's channel says which computer wrote it, to the owner alone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, friend: TestDevice
const tokens: Record<string, string> = {}, projects: Record<string, string> = {}
const sockets: WebSocket[] = []

async function api(machine: string, path: string, json: unknown, method = 'POST') {
  const response = await fetch(`${t.hub.localUrl}/api/v10${path}`, { method, headers: { authorization: `Bot ${tokens[machine]}`, 'content-type': 'application/json' }, body: JSON.stringify(json) })
  expect(response.status, path).toBeLessThan(300)
  return await response.json() as { id: string }
}
async function heard(device: TestDevice) {
  const frames: Array<{ t: string; d: any }> = []
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  sockets.push(ws)
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  return frames
}
const listed = async (device: TestDevice, channel: string) => (await device.json(`/client/channels/${channel}/messages`)).messages as Array<{ id: string; posted_by?: string }>

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  friend = (await memberDevice(t.hub, 'robin')).device
  for (const machine of ['desk', 'laptop']) {
    const minted = await t.hub.store.addBot(machine)
    tokens[machine] = `${minted.clientId}:${minted.secret}`
  }
  await t.hub.reload()
  for (const machine of ['desk', 'laptop']) {
    const category = await api(machine, `/guilds/${t.config.guildId}/channels`, { name: `Kimaki ${machine}`, type: 4 })
    projects[machine] = (await api(machine, `/guilds/${t.config.guildId}/channels`, { name: `shop-${machine}`, type: 0, parent_id: category.id })).id
  }
}, 60_000)
afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await t.cleanup()
})

test('the owner sees which computer wrote it, at once, after an edit and in the list; a friend and a home message say nothing', async () => {
  const [mine, theirs] = [await heard(owner), await heard(friend)]
  const { id: thread } = await api('desk', `/channels/${projects['desk']}/threads`, { name: 'Till roll', type: 11 })
  const home = await api('desk', `/channels/${thread}/messages`, { content: 'Printed.' })
  const guest = await api('laptop', `/channels/${thread}/messages`, { content: 'How many are left?' })
  await api('laptop', `/channels/${thread}/messages/${guest.id}`, { content: 'How many rolls are left?' }, 'PATCH')
  const opening = await api('laptop', `/channels/${projects['desk']}/messages`, { content: 'A new thread begins here.' })
  const said = (frames: typeof mine, id: string) => frames.filter((f) => /^MESSAGE_(CREATE|UPDATE)$/.test(f.t) && f.d.id === id).map((f) => f.d.posted_by)
  await waitFor(() => [mine, theirs].every((frames) => said(frames, guest.id).length === 2 && said(frames, opening.id).length === 1))
  expect([said(mine, home.id), said(mine, guest.id), said(mine, opening.id)]).toEqual([[undefined], ['laptop', 'laptop'], ['laptop']])
  expect([...said(theirs, home.id), ...said(theirs, guest.id), ...said(theirs, opening.id)].filter(Boolean)).toEqual([])
  const by = (rows: Awaited<ReturnType<typeof listed>>) => Object.fromEntries(rows.map((m) => [m.id, m.posted_by]))
  expect(by(await listed(owner, thread))).toMatchObject({ [guest.id]: 'laptop', [home.id]: undefined })
  expect(JSON.stringify(await listed(friend, thread))).not.toContain('posted_by')
}, 30_000)

test('in a channel of nobody, the thread stays with the computer that works in it, whoever writes there', async () => {
  const feed = t.hub.sessions.activity, seq = { desk: 0, laptop: 0 }, epochs = { desk: feed.hello('desk'), laptop: feed.hello('laptop') }
  const runs = (machine: 'desk' | 'laptop', ...ids: string[]) => feed.report(machine, { epoch: epochs[machine], seq: ++seq[machine], threads: ids.map((id) => ({ id, running: true, workers: false, waiting: false })) })
  runs('desk')
  runs('laptop')
  const { id: lobby } = await api('desk', `/guilds/${t.config.guildId}/channels`, { name: 'lobby', type: 0 })
  // The laptop's agent begins it with a question; the desk's takes it and answers.
  const { id: thread } = await api('laptop', `/channels/${lobby}/threads`, { name: 'Till roll', type: 11 })
  await api('laptop', `/channels/${thread}/messages`, { content: 'How many are left?' })
  runs('desk', thread)
  const answer = await api('desk', `/channels/${thread}/messages`, { content: 'Four.' })
  runs('desk')
  const asked = [await api('laptop', `/channels/${thread}/messages`, { content: 'And at the back?' }), await api('laptop', `/channels/${thread}/messages`, { content: 'Hello?' })]
  expect((await t.hub.inbox.machineIn(thread)).machine).toBe('desk')
  const by = Object.fromEntries((await listed(owner, thread)).map((m) => [m.id, m.posted_by]))
  expect([by[answer.id], ...asked.map((m) => by[m.id])]).toEqual([undefined, 'laptop', 'laptop'])
}, 30_000)
