// All fixtures, users, credentials and sockets belong to a fresh loopback hub.
// With VOCORUM_DEBUG=1 the hub's log says, for a message update, how many sockets it was written
// to and of which kind; and his recording keeps when each of his devices' sockets opened and
// closed: enough to tell afterwards whether an edit went out to a device, and nothing that names a
// person or holds a text.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Line = { tag: string; fields: Record<string, unknown>; raw: string }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let botToken = ''
const sockets: WebSocket[] = []
const lines: Line[] = []
const before = process.env['VOCORUM_DEBUG']

// The socket lines, as his recording keeps them (<root>/telemetry/<device>/<day>.hub.jsonl), oldest
// first, without the time and generation every kept line carries.
const stored = (): Line[] => {
  const dir = path.join(t.paths.root, 'telemetry')
  if (!fs.existsSync(dir)) return []
  const kept = fs.readdirSync(dir).flatMap((device) => fs.readdirSync(path.join(dir, device)).filter((f) => f.endsWith('.hub.jsonl')).flatMap((f) => fs.readFileSync(path.join(dir, device, f), 'utf8').split('\n').filter(Boolean)))
  return kept.map((raw) => JSON.parse(raw) as Record<string, unknown>).sort((a, b) => Number(a['at']) - Number(b['at'])).map((line) => {
    const { at: _at, gen: _gen, k, ...fields } = line
    return { tag: k === 'socket' ? '[socket]' : String(k), fields, raw: JSON.stringify(line) }
  })
}
const all = () => [...lines, ...stored()]
const of = (tag: string, phase?: string) => all().filter((l) => l.tag === tag && (!phase || l.fields['phase'] === phase))
const SECRET = 'a sentence nobody may read in a log'

async function open(device: TestDevice, app?: { version: string; platform: string }): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  sockets.push(ws)
  const got: Array<{ t?: string }> = []
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())))
  await waitFor(() => got.find((p) => p.t === 'HELLO'))
  if (app) ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, app } }))
  return ws
}
async function close(ws: WebSocket) {
  const n = of('[socket]', 'close').length
  ws.close(1000)
  await waitFor(() => of('[socket]', 'close').length > n)
}
async function chat(name: string): Promise<string> {
  return (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
}
const post = async (channel: string, content: string): Promise<string> => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id
const edit = (channel: string, id: string, content: string) => owner.fetch(`/client/channels/${channel}/messages/${id}`, { method: 'PATCH', json: { content } })
const updated = (id: string) => of('[message]', 'updated').filter((l) => l.fields['message'] === id)
// How many of the open sockets' devices have said which app they are (taken in when a device's
// first message is read).
const said = async () => {
  const apps = await t.hub.store.deviceApps()
  return t.hub.events.connections().filter((c) => apps.has(c.deviceId)).length
}

beforeAll(async () => {
  process.env['VOCORUM_DEBUG'] = '1'
  const keep = (write: (...args: unknown[]) => void) => (...args: unknown[]) => {
    const [tag, body] = args
    if ((tag === '[message]' || tag === '[socket]') && typeof body === 'string') lines.push({ tag, fields: JSON.parse(body), raw: body })
    else if (process.env['SHOW_HUB_LOG']) write(...args)
  }
  vi.spyOn(console, 'info').mockImplementation(keep(console.info.bind(console)))
  vi.spyOn(console, 'log').mockImplementation(keep(console.log.bind(console)))
  t = await startTestHub({ extensions: [] })
  await t.hub.telemetry.set(true)
  owner = await pairedDevice(t.hub, 'test-browser')
  const bot = await t.hub.store.addBot('test-worker')
  await t.hub.reload()
  botToken = `${bot.clientId}:${bot.secret}`
})

beforeEach(async () => {
  process.env['VOCORUM_DEBUG'] = '1'
  for (const ws of sockets.splice(0)) ws.close(1000)
  await waitFor(() => t.hub.events.connections().length === 0)
  await new Promise((resolve) => setTimeout(resolve, 50))
  lines.length = 0
  fs.rmSync(path.join(t.paths.root, 'telemetry'), { recursive: true, force: true })
})

afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await t?.cleanup()
  vi.restoreAllMocks()
  if (before === undefined) delete process.env['VOCORUM_DEBUG']
  else process.env['VOCORUM_DEBUG'] = before
})

test('a socket that opens and one that closes each leave one line, with the kind of device and how many are open', async () => {
  const first = await open(owner)
  await waitFor(() => of('[socket]', 'open').length === 1)
  expect(of('[socket]', 'open')[0]!.fields).toEqual({ phase: 'open', kind: 'web', open: 1 })

  const phone = await pairedDevice(t.hub, 'second-device')
  const second = await open(phone, { version: '1.2.3', platform: 'ios' })
  await waitFor(() => of('[socket]', 'open').length === 2)
  expect(of('[socket]', 'open')[1]!.fields['open']).toBe(2)

  await close(second)
  const closed = of('[socket]', 'close')
  expect(closed).toHaveLength(1)
  expect(Object.keys(closed[0]!.fields).sort()).toEqual(['code', 'kind', 'lasted', 'open', 'phase'])
  expect(closed[0]!.fields).toMatchObject({ phase: 'close', kind: 'ios', code: 1000, open: 1 })
  expect(typeof closed[0]!.fields['lasted']).toBe('number')
  await close(first)
  expect(of('[socket]', 'close')[1]!.fields).toMatchObject({ kind: 'web', open: 0 })
})

test('a message update leaves one line: the message, its chat, and the sockets it was written to by kind', async () => {
  const channel = await chat('trace-updates')
  const id = await post(channel, 'before')
  await open(owner)
  const phone = await pairedDevice(t.hub, 'third-device')
  await open(phone, { version: '1.2.3', platform: 'ios' })
  const tablet = await pairedDevice(t.hub, 'fourth-device')
  await open(tablet, { version: '1.2.3', platform: 'ios' })
  await waitFor(() => t.hub.events.connections().length === 3)
  await waitFor(async () => (await said()) === 2)

  expect((await edit(channel, id, SECRET)).status).toBe(200)
  await t.hub.events.flush()
  await waitFor(() => updated(id).length === 1)
  expect(updated(id)[0]!.fields).toEqual({ phase: 'updated', message: id, channel, sent: 3, to: { ios: 2, web: 1 } })
})

test('an edit by a bot is traced as a person\'s is, and an update the hub makes itself says so', async () => {
  const channel = await chat('trace-bot-and-hub')
  const id = await post(channel, 'before')
  await open(owner)
  const byBot = await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${id}`, { method: 'PATCH', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: SECRET }) })
  // A bot may only edit its own message: the hub refuses, and nothing went out.
  if (byBot.status !== 200) {
    const own = await (await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages`, { method: 'POST', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'from the bot' }) })).json() as { id: string }
    const again = await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${own.id}`, { method: 'PATCH', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: SECRET, components: [] }) })
    expect(again.status).toBe(200)
    await t.hub.events.flush()
    await waitFor(() => updated(own.id).length === 1)
    expect(updated(own.id)[0]!.fields).toEqual({ phase: 'updated', message: own.id, channel, sent: 1, to: { web: 1 } })
  } else {
    await t.hub.events.flush()
    await waitFor(() => updated(id).length === 1)
    expect(updated(id)[0]!.fields).toEqual({ phase: 'updated', message: id, channel, sent: 1, to: { web: 1 } })
  }

  t.hub.events.send('MESSAGE_UPDATE', { id, channel_id: channel, content: SECRET }, { channelId: channel })
  await waitFor(() => updated(id).some((l) => l.fields['by'] === 'hub'))
  expect(updated(id).find((l) => l.fields['by'] === 'hub')!.fields).toEqual({ phase: 'updated', by: 'hub', message: id, channel, sent: 1, to: { web: 1 } })
})

test('with no socket open the line says so', async () => {
  const channel = await chat('trace-nobody')
  const id = await post(channel, 'before')
  expect(t.hub.events.connections()).toHaveLength(0)
  expect((await edit(channel, id, 'after')).status).toBe(200)
  await t.hub.events.flush()
  await waitFor(() => updated(id).length === 1)
  expect(updated(id)[0]!.fields).toEqual({ phase: 'updated', message: id, channel, sent: 0, to: {} })
  const other = await post(channel, 'another')
  t.hub.events.send('MESSAGE_UPDATE', { id: other, channel_id: channel, content: 'again' }, { channelId: channel })
  await waitFor(() => updated(other).length === 1)
  expect(updated(other)[0]!.fields).toEqual({ phase: 'updated', by: 'hub', message: other, channel, sent: 0, to: {} })
})

test('no line holds a text, a name, a login or a word a device made up for itself', async () => {
  const channel = await chat('trace-nothing-private')
  const id = await post(channel, 'before')
  const odd = await pairedDevice(t.hub, 'a-device-name-of-his')
  const ws = await open(odd, { version: '1.2.3', platform: 'my-own-word' })
  await waitFor(() => of('[socket]', 'open').length === 1)
  await waitFor(async () => (await said()) === 1)
  const deviceId = t.hub.events.connections()[0]!.deviceId
  const userId = t.hub.events.connections()[0]!.userId
  expect((await edit(channel, id, SECRET)).status).toBe(200)
  await t.hub.events.flush()
  await waitFor(() => updated(id).length === 1)
  expect(updated(id)[0]!.fields['to']).toEqual({ web: 1 })
  await close(ws)
  const written = lines.map((l) => l.raw).join('\n')
  const kept = stored().map((l) => l.raw).join('\n')
  expect(lines.length).toBeGreaterThanOrEqual(1)
  expect(stored().length).toBeGreaterThanOrEqual(2)
  for (const word of [SECRET, 'sentence', 'my-own-word', 'a-device-name-of-his', LOGIN, 'owner@', deviceId, userId, 'trace-nothing-private']) expect(`${written}\n${kept}`).not.toContain(word)
  // The only ids in the log are the message and its chat, which it names already; none in what his
  // recording keeps of a socket (the device is the folder it is kept in).
  expect(kept).not.toMatch(/\d{15,20}/)
  const ids = new Set(written.match(/\d{15,20}/g) ?? [])
  expect([...ids].sort()).toEqual([id, channel].sort())
})

test('a message edited many times in a row gets one line at once, then one for the edits since, which tells of the last', async () => {
  const channel = await chat('trace-a-stream')
  const id = await post(channel, 'before')
  const again = () => t.hub.events.send('MESSAGE_UPDATE', { id, channel_id: channel, content: SECRET }, { channelId: channel })
  again()
  await waitFor(() => updated(id).length === 1)
  expect(updated(id)[0]!.fields).toEqual({ phase: 'updated', by: 'hub', message: id, channel, sent: 0, to: {} })
  for (let i = 0; i < 3; i++) again()
  // The last of the row goes out to a socket that has opened meanwhile: the line says that one.
  await open(owner)
  again()
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(updated(id)).toHaveLength(1)
  await waitFor(() => updated(id).length === 2)
  const { held, ...rest } = updated(id)[1]!.fields
  // The row also says what reached the fewest: here three of its edits went to no socket at all.
  expect(rest).toEqual({ phase: 'updated', by: 'hub', message: id, channel, sent: 1, to: { web: 1 }, merged: 4, least: 0, none: 3 })
  expect(held).toBeGreaterThan(0)
  expect(held).toBeLessThan(2600)
  // Another message is not held back by it, and when the row has ended the next edit is told at once.
  const other = await post(channel, 'another')
  t.hub.events.send('MESSAGE_UPDATE', { id: other, channel_id: channel, content: SECRET }, { channelId: channel })
  await waitFor(() => updated(other).length === 1)
  await new Promise((resolve) => setTimeout(resolve, 2300))
  expect(updated(id)).toHaveLength(2)
  again()
  await waitFor(() => updated(id).length === 3)
  expect(updated(id)[2]!.fields).not.toHaveProperty('merged')
})

test('the socket lines are not in the log: his recording keeps them, and erasing it takes them away', async () => {
  const ws = await open(owner)
  await close(ws)
  expect(lines.filter((l) => l.tag === '[socket]')).toEqual([])
  expect(of('[socket]').map((l) => l.fields['phase'])).toEqual(['open', 'close'])
  await t.hub.telemetry.erase()
  expect(of('[socket]')).toEqual([])
})

test('a socket of another member of the server leaves nothing in his recording', async () => {
  const { device } = await memberDevice(t.hub, 'trace-member')
  const theirs = await open(device)
  const shut = new Promise((resolve) => theirs.once('close', resolve))
  theirs.close(1000)
  await shut
  // His own socket after it: its two records are the only ones, and it was the only one open.
  await close(await open(owner))
  expect(of('[socket]').map((l) => [l.fields['phase'], l.fields['open']])).toEqual([['open', 1], ['close', 0]])
  expect(fs.readdirSync(path.join(t.paths.root, 'telemetry'))).toHaveLength(1)
  expect(lines.filter((l) => l.tag === '[socket]')).toEqual([])
})

test('a message line counts his own devices only: another person reached by the edit is in no count', async () => {
  const channel = await chat('trace-two-people')
  const id = await post(channel, 'before')
  const { device } = await memberDevice(t.hub, 'trace-reader')
  await open(device, { version: '1.2.3', platform: 'android' })
  await open(owner)
  await waitFor(() => t.hub.events.connections().length === 2)
  expect((await edit(channel, id, 'after')).status).toBe(200)
  await t.hub.events.flush()
  await waitFor(() => updated(id).length === 1)
  expect(updated(id)[0]!.fields).toEqual({ phase: 'updated', message: id, channel, sent: 1, to: { web: 1 } })
  expect(updated(id)[0]!.raw).not.toContain('android')
  // His own socket records count his own sockets open, not hers.
  expect(of('[socket]', 'open').at(-1)!.fields['open']).toBe(1)
})

test('a close says how long only when all of that time was recorded: not after a turning on, nor after an erase', async () => {
  await t.hub.telemetry.set(false)
  const before = await open(owner)
  await t.hub.telemetry.set(true)
  await close(before)
  expect(of('[socket]').map((l) => l.fields['phase'])).toEqual(['close'])
  expect(of('[socket]', 'close')[0]!.fields).not.toHaveProperty('lasted')

  const ws = await open(owner)
  await waitFor(() => of('[socket]', 'open').length === 1)
  await t.hub.telemetry.erase()
  await close(ws)
  expect(of('[socket]').map((l) => l.fields['phase'])).toEqual(['close'])
  expect(of('[socket]', 'close')[0]!.fields).not.toHaveProperty('lasted')

  // Recorded all along: it says.
  await close(await open(owner))
  expect(of('[socket]', 'close').at(-1)!.fields).toHaveProperty('lasted')
})

test('with his recording switch off, no socket line is written; a message update still is', async () => {
  const channel = await chat('trace-not-recording')
  const id = await post(channel, 'before')
  await t.hub.telemetry.set(false)
  try {
    const ws = await open(owner)
    expect((await edit(channel, id, 'after')).status).toBe(200)
    await waitFor(() => updated(id).length === 1)
    ws.close(1000)
    await waitFor(() => t.hub.events.connections().length === 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(of('[socket]')).toEqual([])
  } finally {
    await t.hub.telemetry.set(true)
  }
})

test('without VOCORUM_DEBUG nothing of this is written', async () => {
  const channel = await chat('trace-off')
  const id = await post(channel, 'before')
  delete process.env['VOCORUM_DEBUG']
  const ws = await open(owner)
  expect((await edit(channel, id, 'after')).status).toBe(200)
  await t.hub.events.flush()
  ws.close(1000)
  await waitFor(() => t.hub.events.connections().length === 0)
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(all()).toEqual([])
})
