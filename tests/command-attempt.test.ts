// A slash command sent with the app's attempt id runs once for that person: the same attempt again
// (after a lost answer, a reload or a restart of the hub) is given the first run's interaction, the
// same attempt twice at once is one run, and a changed command under it is refused. A new attempt,
// or none, runs as before. Nothing of one person's attempt is given to anyone else.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Packet = { op?: number; t?: string; d?: Record<string, any> }
type Answer = { interactionId: string; acknowledged: boolean; type: number | null; data: any }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, ada: TestDevice
let adaId = '', general = '', token = ''
const adaLogin = 'ada@example.test'
let gateway: WebSocket | undefined
const runs: Packet[] = []
let answerDelayMs = 0

async function connect() {
  gateway?.terminate()
  const seen: Packet[] = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  gateway = socket
  socket.on('message', (raw) => {
    const p = JSON.parse(raw.toString()) as Packet
    if (p.op === 10) socket.send(JSON.stringify({ op: 2, d: { token, intents: 513, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (p.op !== 0) return
    seen.push(p)
    if (p.t !== 'INTERACTION_CREATE' || p.d!['type'] !== 2) return
    runs.push(p)
    const content = `run ${runs.length} by ${p.d!['member']?.user?.id ?? p.d!['user']?.id}`
    const port = t.hub.port
    setTimeout(() => void fetch(`http://127.0.0.1:${port}/api/v10/interactions/${p.d!['id']}/${p.d!['token']}/callback`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ type: 4, data: { content } }) }), answerDelayMs)
  })
  await waitFor(() => seen.find((p) => p.t === 'GUILD_CREATE'))
}

// The same browser, on the hub as it runs now: its session cookie is kept in the hub's database.
function again(device: TestDevice, headers?: Record<string, string>) {
  const next = new TestDevice(t.hub, headers)
  next.cookie = device.cookie
  return next
}

async function restart() {
  gateway?.terminate()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
  owner = again(owner)
  ada = again(ada, { 'tailscale-user-login': adaLogin })
  await connect()
}

const run = (by: TestDevice, body: Record<string, unknown>) => by.fetch('/client/commands', { method: 'POST', json: { channelId: general, name: 'note', ...body } })
const answer = async (response: Response | Promise<Response>) => (await (await response).json()) as Answer
const text = (value: string) => [{ name: 'text', type: 3, value }]

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'ada_sample' } })
  adaId = invite.user.id
  await t.hub.store.setProfile(adaId, { tailscaleLogin: adaLogin })
  const bot = await t.hub.store.addBot('sample-worker')
  token = `${bot.clientId}:${bot.secret}`
  await t.hub.reload()
  ada = new TestDevice(t.hub, { 'tailscale-user-login': adaLogin })
  await ada.pair(invite.code)
  general = (await owner.json('/client/state')).channels.find((c: { name: string; guild_id: string }) => c.name === 'general' && c.guild_id === t.config.guildId).id
  await connect()
})

afterAll(async () => {
  gateway?.terminate()
  await t?.cleanup()
})

test('the same attempt after a restart of the hub is given the first run, and the bot ran it once', async () => {
  const before = runs.length
  const body = { options: text('first'), attempt: 'attempt-restart-1' }
  const first = await run(owner, body)
  expect(first.status).toBe(200)
  const given = await answer(first)
  expect(given).toMatchObject({ acknowledged: true, type: 4 })
  expect(given.data.content).toBe(`run ${before + 1} by ${t.config.ownerUserId}`)

  await restart()
  const second = await run(owner, body)
  expect(second.status).toBe(200)
  expect(await answer(second)).toEqual(given)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.length).toBe(before + 1)
})

test('a new attempt runs again', async () => {
  const before = runs.length
  const one = await answer(run(owner, { options: text('same text'), attempt: 'attempt-new-1' }))
  const two = await answer(run(owner, { options: text('same text'), attempt: 'attempt-new-2' }))
  expect(two.interactionId).not.toBe(one.interactionId)
  expect(runs.length).toBe(before + 2)
})

test('no attempt: each send runs, as before', async () => {
  const before = runs.length
  const one = await answer(run(owner, { options: text('plain') }))
  const two = await answer(run(owner, { options: text('plain') }))
  expect(one.acknowledged && two.acknowledged).toBe(true)
  expect(two.interactionId).not.toBe(one.interactionId)
  expect(runs.length).toBe(before + 2)
})

test('the same attempt twice at once runs once, and both are given that run', async () => {
  const before = runs.length
  answerDelayMs = 400
  try {
    const body = { options: text('together'), attempt: 'attempt-together-1' }
    const [a, b] = await Promise.all([run(owner, body), run(owner, body)])
    expect([a.status, b.status]).toEqual([200, 200])
    const [x, y] = [await answer(a), await answer(b)]
    expect(x.acknowledged).toBe(true)
    expect(y).toEqual(x)
  } finally {
    answerDelayMs = 0
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.length).toBe(before + 1)
})

test('a changed command under the same attempt is refused, and nothing runs', async () => {
  const first = await answer(run(owner, { options: text('original'), attempt: 'attempt-changed-1' }))
  const before = runs.length
  const changed = await run(owner, { options: text('edited'), attempt: 'attempt-changed-1' })
  expect(changed.status).toBe(409)
  expect(await changed.text()).not.toContain(first.data.content)
  const elsewhere = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'attempt-elsewhere' } })).id
  expect((await owner.fetch('/client/commands', { method: 'POST', json: { channelId: elsewhere, name: 'note', options: text('original'), attempt: 'attempt-changed-1' } })).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.length).toBe(before)
})

test('the same file sent again under the same attempt is the same command; another file is not', async () => {
  const upload = async (bytes: string) => {
    const form = new FormData()
    form.append('file', new Blob([bytes]), 'sample.txt')
    return ((await (await owner.fetch('/client/uploads', { method: 'POST', body: form })).json()) as { id: string }).id
  }
  const file = (id: string) => [{ name: 'file', type: 11, value: id }]
  const first = await answer(run(owner, { options: file(await upload('sample bytes')), attempt: 'attempt-file-1' }))
  const before = runs.length
  // The app uploads the kept file again when it runs a reviewed attempt: a new id, the same bytes.
  const same = await run(owner, { options: file(await upload('sample bytes')), attempt: 'attempt-file-1' })
  expect(same.status).toBe(200)
  expect(await answer(same)).toEqual(first)
  expect((await run(owner, { options: file(await upload('other bytes!')), attempt: 'attempt-file-1' })).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.length).toBe(before)
})

test('an attempt is forgotten after its retention: the same attempt then runs again', async () => {
  const body = { options: text('old'), attempt: 'attempt-expiry-1' }
  const first = await answer(run(owner, body))
  await t.hub.store.db.execute({ sql: 'UPDATE command_attempts SET created_at = ? WHERE attempt = ?', args: [Date.now() - 8 * 24 * 60 * 60_000, 'attempt-expiry-1'] })
  const before = runs.length
  const later = await answer(run(owner, body))
  expect(later.acknowledged).toBe(true)
  expect(later.interactionId).not.toBe(first.interactionId)
  expect(runs.length).toBe(before + 1)
})

test('another person with the same attempt id runs their own command and is never given the first one', async () => {
  const body = { options: text('mine'), attempt: 'attempt-person-1' }
  const mine = await answer(run(owner, body))
  const before = runs.length
  const theirs = await run(ada, body)
  expect(theirs.status).toBe(200)
  const own = await answer(theirs)
  expect(own.interactionId).not.toBe(mine.interactionId)
  expect(own.data.content).toBe(`run ${before + 1} by ${adaId}`)
  expect(runs.length).toBe(before + 1)
  // Each is given back their own.
  expect(await answer(run(owner, body))).toEqual(mine)
  expect(await answer(run(ada, body))).toEqual(own)
  expect(runs.length).toBe(before + 1)
})

test('a person who lost the channel is refused as for any command, and is not given the stored run', async () => {
  const room = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'attempt-room' } })).id
  const body = { channelId: room, name: 'note', options: text('in the room'), attempt: 'attempt-access-1' }
  const first = await answer(ada.fetch('/client/commands', { method: 'POST', json: body }))
  expect(first.acknowledged).toBe(true)
  await owner.json(`/client/channels/${room}/permissions/${adaId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(1n << 10n) } })
  const before = runs.length
  const refused = await ada.fetch('/client/commands', { method: 'POST', json: body })
  expect(refused.status).toBe(404)
  expect(await refused.text()).not.toContain(first.data.content)
  expect(runs.length).toBe(before)
})

test('an attempt the hub took but stopped before it knew the interaction is not run again', async () => {
  const body = { options: text('cut short'), attempt: 'attempt-cut-1' }
  await answer(run(owner, body))
  await t.hub.store.db.execute({ sql: 'UPDATE command_attempts SET interaction_id = NULL WHERE attempt = ?', args: ['attempt-cut-1'] })
  await restart()
  const before = runs.length
  const retry = await run(owner, body)
  expect(retry.status).toBe(409)
  expect(await retry.text()).toContain('may have run')
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.length).toBe(before)
})

test('an attempt sent while no bot was connected runs when sent again unchanged once a bot is back', async () => {
  const before = runs.length
  const body = { options: text('nobody home'), attempt: 'attempt-offline-1' }
  gateway?.terminate()
  await new Promise((resolve) => setTimeout(resolve, 300))
  const missed = await answer(run(owner, body))
  expect(missed.acknowledged).toBe(false)
  await connect()
  const retry = await answer(run(owner, body))
  expect(retry).toMatchObject({ acknowledged: true, type: 4 })
  expect(retry.interactionId).not.toBe(missed.interactionId)
  expect(runs.length).toBe(before + 1)
  // Delivered now: the same attempt again is given that run, not a third.
  expect(await answer(run(owner, body))).toEqual(retry)
  expect(runs.length).toBe(before + 1)
})

test('an attempt that is not a short string is refused', async () => {
  expect((await run(owner, { options: text('x'), attempt: 7 })).status).toBe(400)
  expect((await run(owner, { options: text('x'), attempt: 'a'.repeat(101) })).status).toBe(400)
})
