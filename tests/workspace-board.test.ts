// What a hub still holds of Boards (src/workspace-board.ts): a document each, a message that is no part of
// the chat, a file for the thread's readers alone. No new one can be made.
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src/index'
import { P } from '../src/access.ts'
import { Hub } from '../src/hub.ts'
import { BOARD_FILE, BOARD_UPLOAD } from '../src/workspace-board.ts'
import { LOGIN, TestDevice, memberDevice, oldBoard, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Item = { id: string; kind: string; title: string; v: number; machine: string; updated_at: string; seen_v: number | null; versions: Array<{ v: number; url: string }> }
type Row = { id: string; board_carrier?: true }
const machine = 'fixture-publisher'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, parent: TextChannel, socket: WebSocket
const frames: Array<{ t: string; d: Row }> = []
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  bot = client as Client<true>
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'sample-project', type: ChannelType.GuildText })
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
}, 55_000)
afterAll(async () => { socket?.terminate(); await bot?.destroy(); await t?.cleanup() })

const items = async (thread: string) => (await owner.json(`/client/threads/${thread}/workspace`)).items as Item[]
const text = async (item: Item) => (await owner.fetch(item.versions.at(-1)!.url)).text()
const messages = async (thread: string) => (await owner.json(`/client/channels/${thread}/messages?limit=50`)).messages as Row[]
const panels = async (thread: string) => {
  const { rows } = await t.hub.store.db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'panel%'")
  const counts = await Promise.all(rows.map((r) => t.hub.store.db.execute({ sql: `SELECT count(*) AS n FROM ${String(r['name'])} WHERE thread=?`, args: [thread] })))
  return counts.reduce((n, r) => n + Number(r.rows[0]!['n']), 0)
}
async function boarded(name: string, board: Parameters<typeof oldBoard>[2] = {}) {
  const th = await parent.threads.create({ name })
  const plain = await th.send('Working on it.')
  const carrier = await th.send(`<@${t.config.ownerUserId}> Board updated`)
  await oldBoard(t.hub, carrier, { machine, ...board })
  return { th, plain, carrier }
}

test('a Board is a document of its Workspace: its text, title, date, blocks as Markdown with the live ones and the choice made', async () => {
  const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
  const { th, carrier } = await boarded('document', { title: 'Field notes', markdown: 'First.' })
  const step = (label: string) => fence('step', { id: 'now', label, state: 'running' })
  await t.hub.store.db.batch([
    { sql: 'INSERT INTO panel_blocks VALUES(?,2,?,?,?)', args: [th.id, 'now', step('Testing'), '2026-12-02T10:00:00.000Z'] },
    { sql: 'INSERT INTO panel_choices VALUES(?,2,?,?,?,?)', args: [th.id, 'ask', 'ship', '1', '2026-12-02T10:00:00.000Z'] },
    { sql: 'INSERT INTO panel_seen VALUES(?,?,2)', args: [(await owner.json('/client/state')).device.id, th.id] },
  ])
  await oldBoard(t.hub, carrier, { machine, v: 2, title: 'Later', at: '2026-12-02T09:00:00.000Z', attachment: `8${carrier.id}`, markdown: [step('Reading'), fence('status', { items: [{ label: 'Tests', value: 'green' }] }), fence('actions', { id: 'ask', prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it.' }, { id: 'hold', label: 'Hold', send: 'Hold it.' }] })].join('\n') })
  const [item, ...rest] = await items(th.id)
  expect(rest).toEqual([])
  expect(item).toMatchObject({ id: 'board', kind: 'doc', title: 'Later', v: 2, machine, seen_v: 2, updated_at: '2026-12-02T09:00:00.000Z' })
  expect(await text(item!)).toBe('**Testing**: Running\n\n- **Tests**: green\n\nShip it?\n\n- Ship (chosen)\n- Hold')
})

test('its message is no part of the chat: history and a live edit say so, the thread keeps its last message, the inbox and search leave it out', async () => {
  const { th, plain, carrier } = await boarded('carrier')
  const rows = new Map((await messages(th.id)).map((m) => [m.id, m]))
  expect(rows.get(carrier.id)?.board_carrier).toBe(true)
  expect(rows.get(plain.id)?.board_carrier).toBeUndefined()
  const row = (await owner.json('/client/state')).threads.find((c: Row) => c.id === th.id)
  expect(row).toMatchObject({ last_message_id: plain.id, message_count: 1 })
  await plain.edit('Still working on it.')
  await carrier.edit('Board updated again')
  const live = (id: string) => frames.find((f) => f.t === 'MESSAGE_UPDATE' && f.d.id === id)
  await waitFor(() => live(carrier.id))
  expect(live(carrier.id)!.d.board_carrier).toBe(true)
  expect(live(plain.id)!.d.board_carrier).toBeUndefined()
})

test('it goes with its thread, file and rows; its message, which no chat shows, takes nothing with it', async () => {
  const file = generateSnowflake()
  await t.hub.attachments.save({ id: file, filename: BOARD_FILE, contentType: 'text/markdown', data: Buffer.from('Local evidence'), uploadedBy: BOARD_UPLOAD })
  const { th, plain, carrier } = await boarded('goes with its thread', { attachment: file })
  const kept = path.join(t.hub.options.paths.attachments, file, BOARD_FILE)
  const before = await items(th.id)
  expect(before).toHaveLength(1)
  for (const message of [plain, carrier]) {
    await message.delete()
    await t.hub.events.flush()
    expect((await items(th.id)).map((i) => i.title)).toEqual(before.map((i) => i.title))
    expect(fs.existsSync(kept)).toBe(true)
  }
  expect(t.hub.boards.carriers([carrier.id]).size).toBe(0)
  expect((await owner.fetch(`/attachments/${file}/${BOARD_FILE}`)).status).toBe(200)
  await th.delete()
  await t.hub.events.flush()
  expect(await panels(th.id)).toBe(0)
  expect(fs.existsSync(kept)).toBe(false)
  expect(await t.hub.store.getAttachment(file)).toBeNull()
})

test('its file opens for who may read the thread, and for the bots of that server', async () => {
  const file = generateSnowflake()
  await t.hub.attachments.save({ id: file, filename: BOARD_FILE, contentType: 'text/markdown', data: Buffer.from('Local evidence'), uploadedBy: BOARD_UPLOAD })
  await boarded('file', { attachment: file })
  const url = `/attachments/${file}/${BOARD_FILE}`
  expect((await owner.fetch(url)).status).toBe(200)
  expect((await fetch(`${t.hub.localUrl}${url}`, { headers: { authorization: `Bot ${token}` } })).status).toBe(200)
  const { device: member, userId } = await memberDevice(t.hub, 'reader')
  expect((await member.fetch(url)).status).toBe(200)
  await owner.json(`/client/channels/${parent.id}/permissions/${userId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
  await waitFor(async () => (await member.fetch(url)).status === 404)
  expect((await owner.fetch(url)).status).toBe(200)
})

test('closed by its agent it does not come back, and an item its agent published under the same name is the agent\'s', async () => {
  const { th } = await boarded('closed')
  const item = (method: string, init: RequestInit = {}) => fetch(`${t.hub.localUrl}/hub/workspace/${th.id}/items/board`, { method, ...init, headers: { authorization: `Bot ${token}`, ...init.headers } })
  expect((await item('DELETE')).status).toBe(200)
  await t.hub.boards.documents()
  expect(await items(th.id)).toEqual([])
  const other = await parent.threads.create({ name: 'own item' })
  await other.send('Working on it.')
  const put = await fetch(`${t.hub.localUrl}/hub/workspace/${other.id}/items/board`, { method: 'PUT', body: 'Mine.', headers: { authorization: `Bot ${token}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Mine' } })
  expect(put.status).toBe(200)
  const carrier = await other.send('Board updated')
  await oldBoard(t.hub, carrier, { machine })
  expect((await items(other.id)).map((i) => [i.title, i.v])).toEqual([['Mine', 1]])
  await carrier.delete()
  await t.hub.events.flush()
  expect((await items(other.id)).map((i) => i.title)).toEqual(['Mine'])
})

test('a hub that stopped before the note of a document was written makes it once, at the next start', async () => {
  const db = t.hub.store.db, real = db.batch.bind(db)
  const cut = vi.spyOn(db, 'batch').mockImplementation(async (q, mode) => { if (JSON.stringify(q).includes('INSERT INTO panel_documents')) throw new Error('the computer went off'); return real(q, mode) })
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { th } = await boarded('cut')
  cut.mockRestore()
  expect(said).toHaveBeenCalled()
  said.mockRestore()
  expect(await items(th.id)).toEqual([])
  await t.hub.boards.documents()
  await t.hub.boards.documents()
  expect((await items(th.id)).map((i) => i.v)).toEqual([1])
})

test('a Board kept by rules that knew less is masked by those of today', async () => {
  const { th } = await boarded('masked', { markdown: `Key: sk-${'b'.repeat(32)}` })
  expect(await text((await items(th.id))[0]!)).toBe('Key: [redacted]')
})

test('no new one: the old addresses are gone, and a file of that name is a file in an ordinary message', async () => {
  const { th } = await boarded('no new one')
  for (const [method, url] of [['GET', ''], ['POST', '/board/seen'], ['POST', '/board/actions']] as const) expect((await owner.fetch(`/client/threads/${th.id}/panels${url}`, { method, ...(method === 'POST' && { json: { v: 1 } }) })).status, url).toBe(404)
  expect((await fetch(`${t.hub.localUrl}/api/v10/channels/${th.id}/board/blocks/now`, { method: 'PUT', body: '{}', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' } })).status).toBe(404)
  const sent = await th.send({ content: 'My notes', files: [{ name: BOARD_FILE, attachment: Buffer.from('---\npanel: board\ntitle: New\nv: 9\n---\nNew.') }] })
  await t.hub.events.flush()
  const row = (await messages(th.id)).find((m) => m.id === sent.id) as Row & { attachments: Array<{ url: string }> }
  expect(row.board_carrier).toBeUndefined()
  expect(await (await owner.fetch(row.attachments[0]!.url)).text()).toContain('New.')
  expect((await items(th.id)).filter((i) => i.id === 'board').map((i) => i.title)).toEqual(['Status'])
})

test('after a restart it is all as before', async () => {
  const { th, carrier } = await boarded('restart'), cookie = owner.cookie
  // Its address is signed anew each time.
  const listed = async () => (await items(th.id)).map(({ versions, ...item }) => ({ ...item, versions: versions.map(({ url, ...v }) => ({ ...v, path: url.split('?')[0] })) }))
  const before = await listed()
  socket.terminate()
  await bot.destroy()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, extensions: [] })
  await t.hub.start()
  owner = new TestDevice(t.hub)
  owner.cookie = cookie
  expect(await listed()).toEqual(before)
  expect((await messages(th.id)).find((m) => m.id === carrier.id)?.board_carrier).toBe(true)
}, 30_000)
