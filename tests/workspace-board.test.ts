// All publishers, files and readers belong to the disposable loopback hub.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { Client, ChannelType, GatewayIntentBits, type TextChannel } from 'discord.js'
import WebSocket from 'ws'
import { beforeAll, afterAll, expect, onTestFinished, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { Hub } from '../src/hub.ts'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { ACTION_FAILED_MS, BLOCK_BYTES, BOARD_BLOCKS, BOARD_BYTES, BOARD_TOTAL_BYTES, actionCustomId, blockOf, parseActionId, parseBlock, readBoard, splitBoard } from '../src/board-blocks.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Version = { v: number; title: string; markdown: string; updated_at: string }
type Frame = { t: string; d: { thread_id?: string; slot?: string; v?: number; id?: string } }
const login = 'reader@example.test', machine = 'fixture-publisher'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, tablet: TestDevice, member: TestDevice, memberId: string
let bot: Client<true>, token: string, peer: string, parent: TextChannel
const sockets: WebSocket[] = []
const ownerFrames: Frame[] = [], memberFrames: Frame[] = [], botFrames: string[] = []
const route = (id: string) => `/client/threads/${id}/panels`
const view = (id: string, device = owner) => device.json(route(id))
const seen = (id: string, v: unknown, device = owner) => device.fetch(`${route(id)}/board/seen`, { method: 'POST', json: { v } })
const document = (v: number, body = `## Now\nSample revision ${v}.`, title = 'Field notes') => `---\npanel: board\ntitle: ${title}\nv: ${v}\n---\n${body}`
const file = (text: string) => ({ name: BOARD_FILE, attachment: Buffer.from(text) })
const filePath = (uri: string) => { const url = new URL(uri); return url.pathname + url.search }
const versions = (frames: Frame[], thread: string) => frames.filter(f => f.t === 'PANEL_UPDATE' && f.d.thread_id === thread).map(f => f.d.v)
async function publish(id: string, text: string, mid?: string, credential = token) {
  const form = new FormData(); form.set('payload_json', JSON.stringify({ content: 'Board updated', attachments: [{ id: 0, filename: BOARD_FILE }] }))
  form.set('files[0]', new Blob([text], { type: 'text/markdown' }), BOARD_FILE)
  return fetch(`${t.hub.localUrl}/api/v10/channels/${id}/messages${mid ? '/'+mid : ''}`, { method: mid ? 'PATCH' : 'POST', headers: { authorization: `Bot ${credential}` }, body: form })
}
async function listen(device: TestDevice, identity: string, frames: Frame[]) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': identity } })
  sockets.push(ws); ws.on('message', raw => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some(f => f.t === 'HELLO'))
}
async function closeClients() {
  await Promise.all(sockets.splice(0).map(async s => { const done = once(s, 'close'); s.close(); await done }))
  if (bot) await bot.destroy()
  await t.hub.events.flush()
}
beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture')); vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] }); owner = await pairedDevice(t.hub); tablet = await pairedDevice(t.hub, 'tablet')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } }); memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer'); token = `${one.clientId}:${one.secret}`; peer = `${two.clientId}:${two.secret}`
  await t.hub.reload(); member = new TestDevice(t.hub, { 'tailscale-user-login': login }); await member.pair(invite.code)
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  client.on('raw', p => { if (p.t === 'PANEL_UPDATE') botFrames.push(p.t) })
  const ready = once(client, 'clientReady'); await client.login(token); await ready; bot = client as Client<true>
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'sample-project', type: ChannelType.GuildText })
  await Promise.all([listen(owner, LOGIN, ownerFrames), listen(member, login, memberFrames)])
})
afterAll(async () => { try { if (t) { await closeClients(); await t.cleanup() } } finally { vi.unstubAllEnvs() } })

test('a real thread bot edits one carrier; storage, events and seen cursors survive idempotent delivery', async () => {
  const th = await parent.threads.create({ name: 'field-notes' }), id = th.id
  expect(await view(id)).toEqual({ board: null, seen_version: null })
  const first = await th.send({ content: 'Board updated', files: [file(document(1))] })
  const originalFile = filePath(first.attachments.first()!.url)
  const retryCreate = await publish(id, document(1)); expect(retryCreate.status).toBe(200); expect(await retryCreate.json()).toMatchObject({ id: first.id })
  const tokenLike = 'sk-' + 'a'.repeat(32), raw = 'material-only-in-the-fixture'
  const body = `## Now\n${tokenLike}\n-----BEGIN PRIVATE KEY-----\n${raw}\n-----END PRIVATE KEY-----\n  API_TOKEN="fixture value with spaces"\nDone.`
  const edited = await first.edit({ content: 'Board updated again', attachments: [], files: [file(document(2, body, tokenLike))] })
  expect(edited.id).toBe(first.id)
  const safe = '## Now\n[redacted]\n[redacted]\n  API_TOKEN="[redacted]"\nDone.'
  const s = await view(id, member); expect(s.board).toMatchObject({ thread_id: id, message_id: first.id, machine, versions: [{ v: 1 }, { v: 2, title: '[redacted]', markdown: safe }] })
  expect(s.board.versions[1].updated_at).toBe(edited.editedAt!.toISOString()); expect(s.seen_version).toBeNull()
  const url = edited.attachments.first()!.url; expect((await fetch(url)).status).toBe(404)
  const download = await member.fetch(filePath(url)); expect(download.status).toBe(200); expect(download.headers.get('cache-control')).toBe('no-store')
  const bytes = await download.text(); expect(bytes).toContain(safe); expect(bytes).not.toContain(tokenLike); expect(bytes).not.toContain(raw)
  await waitFor(() => versions(memberFrames, id).length === 2)
  const frame = memberFrames.find(f => f.t === 'PANEL_UPDATE' && f.d.thread_id === id)!
  expect(frame.d).toEqual({ thread_id: id, slot: 'board', v: 1 })
  expect((await seen(id, 2)).status).toBe(204); expect((await seen(id, 1)).status).toBe(204)
  expect((await view(id)).seen_version).toBe(2); expect((await view(id, tablet)).seen_version).toBeNull()
  expect((await seen(id, 3)).status).toBe(409); expect((await seen(id, '2')).status).toBe(400)
  const replay = await publish(id, document(2, body, tokenLike), first.id)
  expect(replay.status).toBe(200); expect(await replay.json()).toMatchObject({ id: first.id })
  expect((await publish(id, document(2, 'Conflicting version'), first.id)).status).toBe(409)
  expect((await publish(id, document(1), first.id)).status).toBe(409)
  expect((await publish(id, document(3))).status).toBe(409)
  for (let v = 3; v <= 23; v++) expect((await publish(id, document(v), first.id)).status).toBe(200)
  const last = await view(id); expect(last.board.versions.map((v: Version) => v.v)).toEqual(Array.from({ length: 20 }, (_, i) => i+4))
  expect(last.seen_version).toBe(2); expect((await seen(id, 3)).status).toBe(409)
  expect((await owner.fetch(originalFile)).status).toBe(404)
  expect((await t.hub.store.db.execute("SELECT count(*) AS n FROM attachments WHERE uploaded_by='panel:board'")).rows[0]?.n).toBe(20)
  await waitFor(() => versions(ownerFrames, id).includes(23)); expect(versions(ownerFrames, id)).toEqual(Array.from({ length: 23 }, (_, i) => i+1))
  expect(botFrames).toEqual([])
})

test('denied readers get no snapshot, seen write or update; archive and lock preserve read-only history', async () => {
  const channel = await parent.guild.channels.create({ name: 'scoped-project', type: ChannelType.GuildText }); const th = await channel.threads.create({ name: 'scoped-thread' }), id = th.id
  await th.send('Existing publisher.'); const msg = await th.send({ files: [file(document(1))] }); await waitFor(() => versions(memberFrames, id).includes(1))
  await owner.json(`/client/channels/${channel.id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
  expect((await member.fetch(route(id))).status).toBe(404); expect((await seen(id, 1, member)).status).toBe(404)
  expect((await member.fetch(filePath(msg.attachments.first()!.url))).status).toBe(404)
  expect((await new TestDevice(t.hub).fetch(route(id))).status).toBe(401); expect((await owner.fetch(route(channel.id))).status).toBe(404)
  await msg.edit({ attachments: [], files: [file(document(2))] }); await waitFor(() => versions(ownerFrames, id).includes(2))
  await th.setArchived(true); expect((await publish(id, document(3), msg.id)).status).toBe(403); expect((await view(id)).board.versions.at(-1).v).toBe(2)
  await th.setArchived(false); await th.setLocked(true); expect((await publish(id, document(3), msg.id)).status).toBe(403); expect((await seen(id, 2)).status).toBe(204)
  expect((await fetch(`${t.hub.localUrl}/api/v10/channels/${id}/messages/${msg.id}`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })).status).toBe(403)
  expect(versions(memberFrames, id)).toEqual([1])
})

test("a board is kept wherever the machine's bot may post, also in a channel hidden from the bot's own user; readers still need their own rights", async () => {
  const guildId = t.config.guildId
  const hidden = (await t.hub.twin.simulateChannelCreate({ guildId, type: 0, name: 'private-project' })).id
  await owner.json(`/client/channels/${hidden}/permissions/${guildId}`, { method: 'PUT', json: { type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  const thread = (await t.hub.twin.simulateChannelCreate({ guildId, parentId: hidden, type: 11, name: 'private-notes' })).id
  expect(await t.hub.access.can(bot.user.id, thread, P.VIEW_CHANNEL)).toBe(false)
  // A plain message from the bot is accepted there, so its board is too.
  expect((await fetch(`${t.hub.localUrl}/api/v10/channels/${thread}/messages`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Working here.' }) })).status).toBe(200)
  const posted = await publish(thread, document(1)); expect(posted.status).toBe(200)
  expect((await view(thread)).board).toMatchObject({ machine, versions: [{ v: 1 }] })
  // The bot reads its board file back; a person without the channel reads neither.
  const boardFile = filePath(((await posted.json()) as { attachments: Array<{ url: string }> }).attachments[0]!.url)
  expect((await fetch(`${t.hub.localUrl}${boardFile}`, { headers: { authorization: `Bot ${token}` } })).status).toBe(200)
  expect((await member.fetch(route(thread))).status).toBe(404); expect((await member.fetch(boardFile)).status).toBe(404)
  // Still one writer: another machine's bot cannot take it over.
  expect((await publish(thread, document(2), undefined, peer)).status).toBe(403)
})

test("a machine publishes a board in a mirrored thread of its own session with its own credential", async () => {
  const guild = '960000000000000001', project = '960000000000000011', thread = '960000000000000021', discordBot = '960000000000000031'
  const mirror = (path: string, body: unknown, credential = token) => fetch(`${t.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  // The machine copies its Discord server, a project channel and a session thread its Discord bot started.
  expect((await mirror(`/guilds/${guild}`, { name: 'Sample server' })).status).toBe(200)
  expect((await mirror('/machine-bot', { discord_user_id: discordBot, name: 'Fixture' })).status).toBe(200)
  expect((await mirror(`/channels/${project}`, { guild_id: guild, type: 0, name: 'sample-project' })).status).toBe(200)
  expect((await mirror(`/channels/${thread}`, { guild_id: guild, parent_id: project, type: 11, name: 'session', owner_id: discordBot })).status).toBe(200)
  expect((await mirror('/messages/960000000000000041', { channel_id: thread, author: { id: discordBot, username: 'fixture', bot: true }, content: 'Working on it.', timestamp: new Date().toISOString() })).status).toBe(200)
  const posted = await publish(thread, document(1)); expect(posted.status).toBe(200)
  expect((await t.hub.store.db.execute({ sql: 'SELECT machine,v FROM panels WHERE thread=?', args: [thread] })).rows[0]).toMatchObject({ machine, v: 1 })
  expect((await publish(thread, document(2), ((await posted.json()) as { id: string }).id)).status).toBe(200)
  // A machine that has not joined that server posts nothing there, a board included, and reads no board file there.
  expect((await publish(thread, document(3), undefined, peer)).status).toBe(403)
  const boardFile = (await t.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: thread, attachments: { contains: BOARD_FILE } } })).attachments
  const fileUrl = filePath((JSON.parse(boardFile) as Array<{ url: string }>)[0]!.url)
  expect((await fetch(`${t.hub.localUrl}${fileUrl}`, { headers: { authorization: `Bot ${token}` } })).status).toBe(200)
  expect((await fetch(`${t.hub.localUrl}${fileUrl}`, { headers: { authorization: `Bot ${peer}` } })).status).toBe(404)
})

test('two registered machines with one visible bot cannot take over each other’s carrier', async () => {
  const th = await parent.threads.create({ name: 'single-writer' }), id = th.id
  const api = `${t.hub.localUrl}/api/v10/channels/${id}/messages`
  const res = await Promise.all([publish(id, document(1)), publish(id, document(1), undefined, peer)])
  expect(res.map(r => r.status).sort()).toEqual([200,403]); const winner = res.findIndex(r => r.ok), carrier = (await res[winner]!.json() as { id: string }).id
  expect((await publish(id, document(2), carrier, winner === 0 ? peer : token)).status).toBe(403)
  expect((await fetch(`${api}/${carrier}`, { method: 'DELETE', headers: { authorization: `Bot ${winner === 0 ? peer : token}` } })).status).toBe(403)
  expect((await view(id)).board.versions).toHaveLength(1)
})

test('validates local UTF-8 bytes and the byte limit; ordinary files and external-looking metadata do not publish', async () => {
  const th = await parent.threads.create({ name: 'local-files' }), id = th.id; await th.send('Publisher present.')
  await th.send({ files: [{ name: 'notes.md', attachment: Buffer.from(document(1)) }] }); expect((await view(id)).board).toBeNull()
  expect((await publish(id, document(1, 'é'.repeat(BOARD_BYTES / 2)))).status).toBe(413)
  expect((await publish(id, '---\npanel: draft\nv: 1\ntitle: Notes\n---\nDraft')).status).toBe(400)
  const api = `${t.hub.localUrl}/api/v10/channels/${id}/messages`
  await fetch(api, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ attachments: [{ id: '123', filename: BOARD_FILE, url: 'https://example.invalid/board.panel.md' }] }) })
  expect(await view(id)).toEqual({ board: null, seen_version: null })
  const exact = document(1, '').padEnd(BOARD_BYTES, 'x')
  expect((await publish(id, exact + 'x')).status).toBe(413)
  const msg = await th.send({ files: [file(exact)] }); await seen(id, 1)
  await msg.delete(); await waitFor(async () => (await view(id)).board === null); expect((await view(id)).seen_version).toBeNull()
})

test('a board file is refused by where it goes before its text is read: not a thread, a closed thread, another writer', async () => {
  // Text that is no board: once read, the answer is 400. Read for the writer only.
  const unread = 'no header, so no board'
  const files = async () => Number((await t.hub.store.db.execute(`SELECT count(*) AS n FROM attachments WHERE filename='${BOARD_FILE}'`)).rows[0]!.n)
  const th = await parent.threads.create({ name: 'refused-early' }), id = th.id
  await th.send({ content: 'Board updated', files: [file(document(1))] })
  const closed = await parent.threads.create({ name: 'refused-closed' })
  await t.hub.twin.prisma.channel.update({ where: { id: closed.id }, data: { locked: true } })
  const kept = await files()
  const refused = async (res: Response, message: string) => { expect(res.status).toBe(403); expect(await res.json()).toEqual({ message }) }
  await refused(await publish(parent.id, unread), 'Boards belong to threads')
  await refused(await publish(closed.id, unread), 'Thread is closed')
  await refused(await publish(id, unread, undefined, peer), 'Board belongs to another bot')
  expect((await publish(id, unread)).status).toBe(400)
  expect(await files()).toBe(kept)
  expect((await view(id)).board.versions).toHaveLength(1)
})

const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n```'
const messages = async (id: string) => (await owner.json(`/client/channels/${id}/messages`)).messages as Array<{ id: string; content: string; board_carrier?: true }>

test('the first accepted machine and bot keep the board; other writers are refused and their other messages pass untouched', async () => {
  const th = await parent.threads.create({ name: 'writer-rule' }), id = th.id
  const carrier = await th.send({ content: 'Board updated', files: [file(document(1))] })
  const api = `${t.hub.localUrl}/api/v10/channels/${id}/messages`
  const peerSays = await fetch(api, { method: 'POST', headers: { authorization: `Bot ${peer}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Peer progress note' }) })
  expect(peerSays.status).toBe(200); const note = await peerSays.json() as { id: string; content: string; attachments: unknown[] }
  expect(note).toMatchObject({ content: 'Peer progress note', attachments: [] })
  expect((await publish(id, document(2, fence('step', { label: 'Taken over' })), carrier.id, peer)).status).toBe(403)
  expect((await publish(id, document(2), undefined, peer)).status).toBe(403)
  expect((await publish(id, document(2))).status).toBe(409)
  const s = await view(id); expect(s.board).toMatchObject({ message_id: carrier.id, machine, versions: [{ v: 1 }] })
  const listed = await messages(id)
  expect(listed.find(m => m.id === note.id)).toMatchObject({ content: 'Peer progress note' }); expect(listed.find(m => m.id === note.id)?.board_carrier).toBeUndefined()
})

test('only the accepted carrier is hidden from the chat, live and in history; a mere board.panel.md file is not', async () => {
  const th = await parent.threads.create({ name: 'carrier-flag' }), id = th.id
  const plain = await th.send('Working on it.')
  const carrier = await th.send({ content: 'Board updated', files: [file(document(1))] })
  await waitFor(() => ownerFrames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === carrier.id))
  const live = (mid: string, t = 'MESSAGE_CREATE') => ownerFrames.find(f => f.t === t && f.d.id === mid)?.d as { board_carrier?: true } | undefined
  expect(live(carrier.id)?.board_carrier).toBe(true); expect(live(plain.id)?.board_carrier).toBeUndefined()
  // A person's upload of a file with the same name, in the same thread, is an ordinary message.
  const form = new FormData(); form.append('file', new Blob([document(9)], { type: 'text/markdown' }), BOARD_FILE)
  const up = await owner.json('/client/uploads', { method: 'POST', body: form })
  const human = await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'My notes', attachmentIds: [up.id] } })
  // The same bot's first board in another thread is that thread's carrier, and only there.
  const other = await parent.threads.create({ name: 'carrier-other' })
  const stray = await other.send({ content: 'Board updated', files: [file(document(1))] })
  await waitFor(() => ownerFrames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === human.id))
  expect(live(human.id)?.board_carrier).toBeUndefined()
  const byId = new Map((await messages(id)).map(m => [m.id, m]))
  expect(byId.get(carrier.id)?.board_carrier).toBe(true)
  expect(byId.get(plain.id)?.board_carrier).toBeUndefined(); expect(byId.get(human.id)?.board_carrier).toBeUndefined()
  expect((await view(id)).board.message_id).toBe(carrier.id)
  // An edit keeps it hidden; clearing the board makes it an ordinary message again.
  await carrier.edit({ content: 'Board updated', attachments: [], files: [file(document(2))] })
  await waitFor(() => !!live(carrier.id, 'MESSAGE_UPDATE')); expect(live(carrier.id, 'MESSAGE_UPDATE')?.board_carrier).toBe(true)
  ownerFrames.splice(0, ownerFrames.length, ...ownerFrames.filter(f => !(f.t === 'MESSAGE_UPDATE' && f.d.id === carrier.id)))
  await carrier.edit({ content: 'Board cleared', attachments: [] })
  await waitFor(() => !!live(carrier.id, 'MESSAGE_UPDATE')); expect(live(carrier.id, 'MESSAGE_UPDATE')?.board_carrier).toBeUndefined()
  expect((await messages(id)).find(m => m.id === carrier.id)?.board_carrier).toBeUndefined()
  expect((await messages(other.id)).find(m => m.id === stray.id)?.board_carrier).toBe(true)
})

test('blocks are validated and masked on publish; invalid ones stay text and never refuse the board', async () => {
  const th = await parent.threads.create({ name: 'typed-blocks' }), id = th.id
  const token = 'ghp_' + 'b'.repeat(36)
  const body = ['## Now', fence('step', { id: 'now', label: 'Running tests', started: '2026-11-28T10:00:00Z' }), '## Changes',
    fence('diff', { path: '.env.example', patch: `@@ -1 +1 @@\n-GITHUB_TOKEN=${token}\n+GITHUB_TOKEN=` }),
    fence('preview', { title: 'Site', url: 'javascript:alert(document.cookie)' }), fence('status', '{"items": [}')].join('\n')
  const msg = await th.send({ content: 'Board updated', files: [file(document(1, body))] })
  const md = (await view(id)).board.versions[0].markdown as string
  expect(md).not.toContain(token)
  const parts = splitBoard(md).filter(p => p.fence).map(p => parseBlock(p.fence!.kind, p.fence!.body))
  expect(parts.map(p => ('block' in p ? p.block.kind : 'text'))).toEqual(['step', 'diff', 'text', 'text'])
  expect(parts[1]).toMatchObject({ block: { redacted: true, patch: '@@ -1 +1 @@\n-GITHUB_TOKEN=[redacted]\n+GITHUB_TOKEN=' } })
  const download = await (await member.fetch(filePath(msg.attachments.first()!.url))).text()
  expect(download).not.toContain(token); expect(download).toContain(md)
})

test("files a block names are resolved on the hub: the newest of that name posted by the board's bot, wherever it is in the history, and never another author's", async () => {
  const th = await parent.threads.create({ name: 'named-files' }), id = th.id
  const png = (n: number) => Buffer.from(`89504e470d0a1a0a0${n}`, 'hex')
  const idOf = (m: { attachments: { first(): { id: string } | undefined } }) => m.attachments.first()!.id
  const early = await th.send({ content: 'Screenshot', files: [{ name: 'desk.png', attachment: png(1) }, { name: 'full.patch', attachment: Buffer.from('+a') }] })
  // More messages than one page of the chat holds between the file and the board.
  await t.hub.twin.prisma.message.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ id: String(BigInt(early.id) + BigInt(i + 1)), channelId: id, authorId: bot.user.id, timestamp: new Date(early.createdTimestamp + i + 1), content: `Progress note ${i}` })) })
  const board = (v: number) => document(v, [fence('image', { file: 'desk.png', alt: 'Desktop' }), fence('preview', { title: 'Site', shots: ['desk.png', 'phone.png'] }),
    fence('diff', { path: 'a.ts', add: 1, file: 'full.patch' }), fence('log', { id: 'log', lines: ['one'] }), fence('tests', { passed: 1, failed: 0, file: 'report.txt' })].join('\n'))
  const carrier = await th.send({ content: 'Board updated', files: [file(board(1))] })
  const files = async (device = owner) => (await view(id, device)).board.files as Record<string, { id: string; filename: string; url: string }>
  expect(Object.keys(await files()).sort()).toEqual(['desk.png', 'full.patch'])
  expect((await files())['desk.png']).toMatchObject({ id: idOf(early), filename: 'desk.png' })
  // The link is relative, like a message's, and opens for a reader of the thread.
  const link = (await files(member))['desk.png']!.url
  expect(link.startsWith('/attachments/')).toBe(true); expect((await member.fetch(link)).status).toBe(200)
  // A person's file of the same name, and a copied message that claims the bot as its author, are not the agent's.
  const form = new FormData(); form.append('file', new Blob([png(2)], { type: 'image/png' }), 'desk.png')
  const up = await owner.json('/client/uploads', { method: 'POST', body: form })
  await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'My own picture', attachmentIds: [up.id] } })
  const copy = new FormData()
  copy.append('payload_json', JSON.stringify({ channel_id: id, author: { id: bot.user.id, username: 'copy', bot: true }, content: 'copied', timestamp: new Date().toISOString(), attachments: [{ id: '970000000000000002', filename: 'desk.png', content_type: 'image/png', url: 'https://cdn.discordapp.com/x/desk.png' }] }))
  copy.append('files[0]', new Blob([png(3)], { type: 'image/png' }), 'desk.png')
  expect((await fetch(`${t.hub.localUrl}/hub/mirror/messages/970000000000000001`, { method: 'PUT', headers: { authorization: `Bot ${peer}` }, body: copy })).status).toBe(200)
  expect((await files())['desk.png']!.id).toBe(idOf(early))
  // The agent posts the file again, and one a live block names: readers are told, and the newest wins.
  const told = () => versions(ownerFrames, id).length
  let before = told()
  const again = await th.send({ content: 'New screenshot', files: [{ name: 'desk.png', attachment: png(4) }, { name: 'phone.png', attachment: png(5) }] })
  await waitFor(() => told() > before)
  expect((await files())['desk.png']!.id).toBe(idOf(again)); expect(Object.keys(await files()).sort()).toEqual(['desk.png', 'full.patch', 'phone.png'])
  const logFile = await th.send({ files: [{ name: 'build.log', attachment: Buffer.from('log') }] })
  expect((await put(id, 'log', { v: 1, block: { kind: 'log', id: 'log', lines: ['two'], file: 'build.log' } })).status).toBe(200)
  expect((await files())['build.log']!.id).toBe(idOf(logFile))
  // Deleted, the newest is gone and the one before it is used again; the board file is never a named file.
  before = told(); await again.delete(); await waitFor(() => told() > before)
  expect((await files())['desk.png']!.id).toBe(idOf(early)); expect((await files())['phone.png']).toBeUndefined()
  expect((await publish(id, document(2, fence('diff', { path: 'a.ts', add: 1, file: BOARD_FILE })), carrier.id)).status).toBe(200)
  expect((await files())[BOARD_FILE]).toBeUndefined(); expect(Object.keys(await files()).sort()).toEqual(['desk.png', 'full.patch'])
})

test('a board that names many files costs one read of the messages, not one for each name', async () => {
  const th = await parent.threads.create({ name: 'many-named-files' }), id = th.id
  const names = Array.from({ length: 60 }, (_, n) => `shot-${n}.png`)
  // Ten files to a message, as Discord allows; the last ten names have no file.
  for (let i = 0; i < 50; i += 10) await th.send({ content: 'Screenshots', files: names.slice(i, i + 10).map((name, n) => ({ name, attachment: Buffer.from(`89504e470d0a1a0a${(i + n).toString(16).padStart(2, '0')}`, 'hex') })) })
  const previews = Array.from({ length: 20 }, (_, n) => fence('preview', { title: `Walk ${n}`, shots: names.slice(n * 3, n * 3 + 3) }))
  await th.send({ content: 'Board updated', files: [file(document(1, previews.join('\n')))] })
  const lookups = vi.spyOn(t.hub.boards as unknown as { authorFiles: () => Promise<unknown[]> }, 'authorFiles'), queries = vi.spyOn(t.hub.store.db, 'execute')
  try {
    const board = (await view(id)).board as { files: Record<string, { filename: string }> }
    expect(Object.keys(board.files).sort()).toEqual(names.slice(0, 50).sort())
    expect(lookups).toHaveBeenCalledTimes(1)
    expect(queries.mock.calls.filter(([q]) => typeof q === 'object' && q.sql.includes('uploaded_by'))).toHaveLength(1)
    // A board that names nothing reads no messages at all.
    const plain = await parent.threads.create({ name: 'no-named-files' }); await plain.send({ files: [file(document(1))] })
    lookups.mockClear(); expect((await view(plain.id)).board.files).toEqual({}); expect(lookups).not.toHaveBeenCalled()
  } finally { lookups.mockRestore(); queries.mockRestore() }
})

test('1 MiB per version, and the versions kept per thread fit 16 MiB in total', async () => {
  expect([BOARD_BYTES, BOARD_TOTAL_BYTES]).toEqual([1024 * 1024, 16 * 1024 * 1024])
  const th = await parent.threads.create({ name: 'byte-budget' }), id = th.id
  const big = (v: number) => document(v, '').padEnd(BOARD_BYTES - 64, String(v % 10))
  const msg = await th.send({ files: [file(big(1))] })
  for (let v = 2; v <= 20; v++) expect((await publish(id, big(v), msg.id)).status).toBe(200)
  const kept = (await view(id)).board.versions as Version[]
  const total = kept.reduce((n, r) => n + Buffer.byteLength(r.title) + Buffer.byteLength(r.markdown), 0)
  // Sixteen boards near 1 MiB fit; the oldest four go, though 20 versions would be kept by count.
  expect(total).toBeLessThanOrEqual(BOARD_TOTAL_BYTES); expect(kept.map(r => r.v)).toEqual(Array.from({ length: 16 }, (_, i) => i + 5))
  const files = await t.hub.store.db.execute({ sql: 'SELECT count(*) AS n FROM panel_versions p JOIN attachments a ON a.id=p.attachment WHERE p.thread=?', args: [id] })
  expect(files.rows[0]?.n).toBe(16)
  const all = await t.hub.store.db.execute({ sql: "SELECT count(*) AS n FROM attachments WHERE uploaded_by='panel:board' AND id NOT IN (SELECT attachment FROM panel_versions)" })
  expect(all.rows[0]?.n).toBe(0)
  // A small version after big ones keeps the count rule too.
  expect((await publish(id, document(21), msg.id)).status).toBe(200)
  expect((await view(id)).board.versions.map((r: Version) => r.v)).toEqual(Array.from({ length: 17 }, (_, i) => i + 5))
})

test('a carrier is not news: no unread, mention, inbox entry or push, and the thread keeps its place', async () => {
  const ownerId = t.config.ownerUserId
  const deliver = vi.spyOn(t.hub.notifications, 'deliver')
  const pushed = () => deliver.mock.calls.map(c => c[2].message_id)
  const state = async (id: string) => {
    const s = await owner.json('/client/state') as { threads: Array<{ id: string; last_message_id: string | null }>; mentions: Record<string, number>; read?: Record<string, string> }
    return { last: s.threads.find(x => x.id === id)?.last_message_id ?? null, mentions: s.mentions[id] ?? 0 }
  }
  const settle = async () => { await t.hub.events.flush(); await t.hub.search.flush(); await t.hub.notifications.flush(); await t.hub.sessions.recompute(id) }
  const th = await parent.threads.create({ name: 'quiet-carrier' }), id = th.id
  const plain = await th.send('Working on it.')
  await owner.fetch('/client/read', { method: 'PUT', json: { read: { [id]: plain.id } } })
  await settle()
  const before = { ...(await state(id)) }; expect(before).toEqual({ last: plain.id, mentions: 0 })
  const summary = JSON.stringify(t.hub.sessions.list().find(x => x.id === id))
  // Even a carrier that names the owner stays quiet; a control message that does is not.
  const carrier = await th.send({ content: `<@${ownerId}> Board updated`, files: [file(document(1))] })
  await waitFor(() => ownerFrames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === carrier.id)); await settle()
  expect(await state(id)).toEqual(before)
  expect((await t.hub.twin.prisma.channel.findUnique({ where: { id } }))?.lastMessageId).toBe(plain.id)
  // The Overview orders by the session's state and time, and shows a finished one by its last message: all unchanged.
  expect(JSON.stringify(t.hub.sessions.list().find(x => x.id === id))).toBe(summary)
  expect(t.hub.sessions.list().find(x => x.id === id)?.lastMessageId).toBe(plain.id)
  const overview = await owner.json('/client/overview') as { sessions: Array<{ id: string; lastMessageId: string | null }> }
  expect(overview.sessions.find(x => x.id === id)?.lastMessageId).toBe(plain.id)
  const inbox = await owner.json(`/client/inbox?channel_id=${id}`) as { mentions: Array<{ message: { id: string } }> }
  expect(inbox.mentions.map(m => m.message.id)).not.toContain(carrier.id)
  expect(pushed()).not.toContain(carrier.id)
  // Updating the board edits the carrier: still quiet.
  await carrier.edit({ content: `<@${ownerId}> Board updated again`, attachments: [], files: [file(document(2))] }); await settle()
  expect(await state(id)).toEqual(before); expect(pushed()).not.toContain(carrier.id)
  // The next chat message is news as usual.
  const ping = await th.send(`<@${ownerId}> Ready for review.`)
  await waitFor(() => ownerFrames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === ping.id)); await settle()
  expect(await state(id)).toEqual({ last: ping.id, mentions: 1 })
  expect((await owner.json(`/client/inbox?channel_id=${id}`) as { mentions: Array<{ message: { id: string } }> }).mentions.map(m => m.message.id)).toEqual([ping.id])
  expect(pushed()).toContain(ping.id)
  // A board published into a thread with no other message leaves it without a last message.
  const empty = await parent.threads.create({ name: 'quiet-first' })
  const first = await empty.send({ content: 'Board updated', files: [file(document(1))] })
  await waitFor(() => ownerFrames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === first.id)); await t.hub.events.flush()
  expect((await t.hub.twin.prisma.channel.findUnique({ where: { id: empty.id } }))?.lastMessageId).toBeNull()
  deliver.mockRestore()
})

const put = (thread: string, id: string, body: unknown, credential = token) => fetch(`${t.hub.localUrl}/api/v10/channels/${thread}/board/blocks/${id}`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })
const liveBoard = (v: number, extra = '') => document(v, ['## Now', fence('step', { id: 'now', label: 'Reading', started: '2026-11-28T10:00:00Z' }), fence('status', { id: 'st', items: [{ label: 'Branch', value: 'main' }] }),
  fence('actions', { id: 'ask', prompt: 'Ship it?', options: [{ id: 'yes', label: 'Ship', send: 'Ship it.', style: 'primary' }, { id: 'no', label: 'Not yet', send: 'Hold on.', style: 'danger' }] }), '## Log', fence('log', { id: 'log', lines: ['one'] }), extra].join('\n'))

test('a partial update replaces one live block of the latest version: writer only, same kind, validated, masked and capped, no new version', async () => {
  const th = await parent.threads.create({ name: 'live-blocks' }), id = th.id
  const carrier = await th.send({ content: 'Board updated', files: [file(liveBoard(1))] })
  const before = await view(id), files = async () => (await t.hub.store.db.execute("SELECT count(*) AS n FROM attachments WHERE uploaded_by='panel:board'")).rows[0]?.n
  const filesBefore = await files(), twinBefore = await t.hub.twin.prisma.message.findUnique({ where: { id: carrier.id } })
  // Paced under the rate limit (four a second), which counts every request of the writer.
  const paced = async (...args: Parameters<typeof put>) => { await new Promise(r => setTimeout(r, 300)); return put(...args) }
  const step = (label: string, extra = {}) => ({ v: 1, block: { kind: 'step', id: 'now', label, started: '2026-11-28T10:00:00Z', ...extra } })
  // Only the board's writer: another registered machine is refused, and so is a thread without a board.
  expect((await paced(id, 'now', step('Taken over'), peer)).status).toBe(403)
  const bare = await parent.threads.create({ name: 'no-board' }); await bare.send('Publisher present.')
  expect((await paced(bare.id, 'now', step('x'))).status).toBe(404)
  // Unknown id, a kind change, a kind that is not live, a stale version, an id that differs.
  expect((await paced(id, 'missing', { v: 1, block: { kind: 'step', id: 'missing', label: 'x' } })).status).toBe(404)
  const changed = await paced(id, 'now', { v: 1, block: { kind: 'log', id: 'now', lines: ['x'] } }); expect(changed.status).toBe(409); expect(((await changed.json()) as { message: string }).message).toMatch(/is a step block; publish/)
  expect((await paced(id, 'st', { v: 1, block: { kind: 'status', id: 'st', items: [{ label: 'a', value: 'b' }] } })).status).toBe(400)
  expect((await paced(id, 'now', { ...step('x'), v: 2 })).status).toBe(409)
  expect((await paced(id, 'now', { v: 1, block: { kind: 'step', id: 'other', label: 'x' } })).status).toBe(400)
  // Validated like a publish (invalid is refused here: there is no text to fall back to).
  const invalid = await paced(id, 'now', step('x'.repeat(121))); expect(invalid.status).toBe(400); expect(((await invalid.json()) as { message: string }).message).toMatch(/longer than 120/)
  expect((await paced(id, 'now', '{"v":1,"block":')).status).toBe(400)
  // Masked like a publish: escaped and plain secrets are caught, and the block is marked.
  const secret = 'sk-' + 'q'.repeat(32)
  const masked = await paced(id, 'now', `{"v":1,"block":{"kind":"step","id":"now","label":"Using sk-\\u0071${'q'.repeat(31)}","detail":"DB_PASSWORD=hunter2hunter2"}}`)
  expect(masked.status).toBe(200); expect(await masked.clone().json()).toMatchObject({ v: 1, id: 'now', redacted: true })
  const log = await paced(id, 'log', { v: 1, block: { kind: 'log', id: 'log', lines: ['two', `token ${secret}`] } }); expect(log.status).toBe(200)
  const after = await view(id, member)
  // Each live block says when it was written, later than the one before it: a reader keeps the newer.
  const stepAt = ((await masked.json()) as { updated_at: string }).updated_at, logAt = ((await log.json()) as { updated_at: string }).updated_at
  expect(Date.parse(logAt)).toBeGreaterThan(Date.parse(stepAt))
  expect(after.board.live).toEqual({ v: 1, blocks: {
    now: '```board:step\n{"id":"now","redacted":true,"label":"Using [redacted]","state":"running","detail":"DB_PASSWORD=[redacted]"}\n```',
    log: '```board:log\n{"id":"log","redacted":true,"lines":["two","token [redacted]"]}\n```',
  }, updated_at: { now: stepAt, log: logAt } })
  expect(JSON.stringify(after)).not.toContain(secret)
  // No new version, no new file, no Discord edit: the history and the carrier are as published.
  expect(after.board.versions).toEqual(before.board.versions); expect(await files()).toBe(filesBefore)
  const twinAfter = await t.hub.twin.prisma.message.findUnique({ where: { id: carrier.id } })
  expect([twinAfter?.content, twinAfter?.attachments, twinAfter?.editedTimestamp]).toEqual([twinBefore?.content, twinBefore?.attachments, twinBefore?.editedTimestamp])
  expect((await t.hub.store.db.execute({ sql: 'SELECT count(*) AS n FROM panel_blocks WHERE thread=?', args: [id] })).rows[0]?.n).toBe(2)
  // Readers get the block itself, live; bots get nothing.
  await waitFor(() => memberFrames.some(f => f.t === 'PANEL_BLOCK' && f.d.thread_id === id && (f.d as { id?: string }).id === 'log'))
  expect(memberFrames.find(f => f.t === 'PANEL_BLOCK' && f.d.thread_id === id && (f.d as { id?: string }).id === 'log')!.d as unknown).toEqual({ thread_id: id, slot: 'board', v: 1, id: 'log', text: after.board.live.blocks.log, updated_at: logAt })
  expect(botFrames).toEqual([])
  // Capped as a publish: a body over a block's size, and a board that would pass 1 MiB.
  expect((await paced(id, 'log', JSON.stringify({ v: 1, block: { kind: 'log', id: 'log', lines: ['x'], pad: 'y'.repeat(BLOCK_BYTES + 2048) } }))).status).toBe(413)
  const full = await parent.threads.create({ name: 'full-board' })
  const pad = document(1, ['## Log', fence('log', { id: 'log', lines: ['short'] }), ''].join('\n')).padEnd(BOARD_BYTES - 200, 'p')
  await full.send({ files: [file(pad)] })
  expect((await paced(full.id, 'log', { v: 1, block: { kind: 'log', id: 'log', lines: Array(40).fill('l'.repeat(100)) } })).status).toBe(413)
  expect((await paced(full.id, 'log', { v: 1, block: { kind: 'log', id: 'log', lines: ['still short'] } })).status).toBe(200)
  // The next version carries the writer's blocks: the live ones go.
  expect((await publish(id, liveBoard(2), carrier.id)).status).toBe(200)
  expect((await view(id)).board.live).toEqual({ v: 2, blocks: {}, updated_at: {} })
})

test('the caps count bytes of what the producer sent: a file within 1 MiB publishes even when it is kept longer, and a block over 256 KiB of bytes is refused', async () => {
  const th = await parent.threads.create({ name: 'caps-in-bytes' }), id = th.id
  // Forty steps blocks, each kept with its default outcome written out: longer as kept than as sent.
  const steps = (n: number) => fence('steps', { id: `s${n}`, items: Array.from({ length: 40 }, () => ({ label: 'a' })) })
  const sent = document(1, Array.from({ length: 40 }, (_, n) => steps(n)).join('\n') + '\n').padEnd(BOARD_BYTES - 16_000, 'x')
  expect(Buffer.byteLength(sent)).toBeLessThan(BOARD_BYTES)
  const posted = await publish(id, sent); expect(posted.status).toBe(200)
  const kept = (await view(id)).board.versions[0].markdown as string
  expect(Buffer.byteLength(kept)).toBeGreaterThan(BOARD_BYTES)
  expect(splitBoard(kept).filter(p => p.fence && 'block' in parseBlock(p.fence.kind, p.fence.body))).toHaveLength(40)
  // A retry of the same file is still the same version, and the kept file can be read back.
  expect((await publish(id, sent, ((await posted.json()) as { id: string }).id)).status).toBe(200)
  // A live block may change such a board, not make it longer still.
  const live = (items: unknown[]) => put(id, 's0', { v: 1, block: { kind: 'steps', id: 's0', items } })
  expect((await live(Array.from({ length: 40 }, () => ({ label: 'b', outcome: 'done' })))).status).toBe(200)
  expect((await live(Array.from({ length: 40 }, () => ({ label: 'a longer label than before', outcome: 'done' })))).status).toBe(413)
  // One byte over 1 MiB as sent is refused, whatever it is made of.
  expect((await publish((await parent.threads.create({ name: 'caps-over' })).id, document(1, '').padEnd(BOARD_BYTES - 1, 'x') + 'é')).status).toBe(413)
  // 256 KiB per block is bytes: this log is under it in characters and over it in bytes, so it stays text.
  const wide = fence('log', { lines: Array.from({ length: 100 }, () => '€'.repeat(1000)) })
  expect(wide.length).toBeLessThan(BLOCK_BYTES); expect(Buffer.byteLength(wide)).toBeGreaterThan(BLOCK_BYTES)
  const other = await parent.threads.create({ name: 'caps-block' })
  expect((await publish(other.id, document(1, [wide, fence('log', { id: 'log', lines: ['one'] })].join('\n')))).status).toBe(200)
  const parts = splitBoard((await view(other.id)).board.versions[0].markdown).filter(p => p.fence).map(p => parseBlock(p.fence!.kind, p.fence!.body))
  expect(parts[0]).toEqual({ invalid: 'The log block is larger than 256 KiB' }); expect(parts[1]).toMatchObject({ block: { kind: 'log' } })
  // A live block over 256 KiB is 413 at any size, also one byte past the cap. One at the cap is
  // read and validated: a line that long is past the log's own line cap, so it is 400.
  const small = await parent.threads.create({ name: 'caps-live' }); await small.send({ files: [file(liveBoard(1))] })
  const overhead = Buffer.byteLength(JSON.stringify({ id: 'log', lines: [''] }))
  for (const [extra, status] of [[0, 400], [1, 413], [4096, 413]] as const) {
    const line = 'x'.repeat(BLOCK_BYTES - overhead + extra)
    expect(Buffer.byteLength(JSON.stringify({ id: 'log', lines: [line] }))).toBe(BLOCK_BYTES + extra)
    expect([extra, (await put(small.id, 'log', JSON.stringify({ v: 1, block: { kind: 'log', id: 'log', lines: [line] } }))).status]).toEqual([extra, status])
  }
  expect((await put(small.id, 'log', JSON.stringify({ v: 1, block: { kind: 'log', id: 'log', lines: Array.from({ length: 200 }, () => 'x'.repeat(300)) } }))).status).toBe(200)
})

test('the hub draws what the client draws: 200 blocks and one block per id; the rest stay text and take no live update or choice', async () => {
  expect(BOARD_BLOCKS).toBe(200)
  const th = await parent.threads.create({ name: 'admitted-blocks' }), id = th.id, last = BOARD_BLOCKS - 1
  const step = (n: number, bid = `s${n}`) => fence('step', { id: bid, label: `Step ${n}` })
  const options = [{ id: 'yes', label: 'Yes', send: 'Yes.' }]
  const body = [...Array.from({ length: BOARD_BLOCKS - 2 }, (_, n) => step(n)), step(1000, 's0'), fence('actions', { id: 's1', options }), fence('actions', { id: 'ask', options }),
    step(last), step(last + 1), fence('actions', { id: 'late', options })].join('\n')
  await th.send({ files: [file(document(1, body))] })
  const kept = readBoard((await view(id)).board.versions[0].markdown).filter(p => p.fence)
  expect(kept).toHaveLength(BOARD_BLOCKS + 4)
  // All are kept; the first 200 with an id of their own draw, decided in order as the client decides.
  expect(kept.map(p => blockOf(p) !== null)).toEqual([...Array(BOARD_BLOCKS - 2).fill(true), false, false, true, true, false, false])
  const live = (bid: string, label: string) => put(id, bid, { v: 1, block: { kind: 'step', id: bid, label } })
  expect((await live(`s${last}`, 'The last drawn')).status).toBe(200)
  // The block after the 200th, and a second block with an id already used, are text: nothing finds them.
  expect((await live(`s${last + 1}`, 'One too many')).status).toBe(404)
  const act = (block: string) => member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: { v: 1, block, option: 'yes' } })
  expect((await act('late')).status).toBe(404); expect((await act('s1')).status).toBe(404)
  expect(Object.keys((await view(id)).board.live.blocks)).toEqual([`s${last}`])
})

test('a live update is refused in an archived or locked thread, and reaches no reader who lost read-history', async () => {
  const channel = await parent.guild.channels.create({ name: 'live-scoped', type: ChannelType.GuildText }); const th = await channel.threads.create({ name: 'live-closed' }), id = th.id
  await th.send({ files: [file(liveBoard(1))] })
  const tick = async (label: string) => { await new Promise(r => setTimeout(r, 300)); return put(id, 'now', { v: 1, block: { kind: 'step', id: 'now', label } }) }
  const blocks = (frames: Frame[]) => frames.filter(f => f.t === 'PANEL_BLOCK' && f.d.thread_id === id).length
  expect((await tick('Open')).status).toBe(200); await waitFor(() => blocks(memberFrames) === 1 && blocks(ownerFrames) === 1)
  await owner.json(`/client/channels/${channel.id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
  expect((await tick('Not for the member')).status).toBe(200); await waitFor(() => blocks(ownerFrames) === 2)
  await t.hub.events.flush(); expect(blocks(memberFrames)).toBe(1)
  const stored = async () => String((await t.hub.store.db.execute({ sql: "SELECT text FROM panel_blocks WHERE thread=? AND id='now'", args: [id] })).rows[0]?.text)
  const before = await stored()
  for (const close of [() => th.setArchived(true), async () => { await th.setArchived(false); await th.setLocked(true) }]) {
    await close()
    const res = await tick('Into a closed thread'); expect(res.status).toBe(403); expect(await res.json()).toEqual({ message: 'Thread is closed' })
  }
  expect(await stored()).toBe(before); expect(blocks(ownerFrames)).toBe(2)
})

test('partial updates are not rate limited: a burst is taken whole and in order', async () => {
  const th = await parent.threads.create({ name: 'live-burst' }), id = th.id
  await th.send({ files: [file(liveBoard(1))] })
  const tick = (n: number) => put(id, 'now', { v: 1, block: { kind: 'step', id: 'now', label: `Tick ${n}` } })
  const results = []
  for (let n = 0; n < 40; n++) results.push(await tick(n))
  expect(results.map(r => r.status)).toEqual(results.map(() => 200))
  // Updates of one block in the same instant still order: each time is later than the last.
  const times = await Promise.all(results.map(async r => Date.parse(((await r.clone().json()) as { updated_at: string }).updated_at)))
  expect(times).toEqual([...new Set(times)].sort((a, b) => a - b))
})

test('a board action reaches the writer bot as a button click on the carrier, once per version, and runs nothing on the hub', async () => {
  const th = await parent.threads.create({ name: 'board-actions' }), id = th.id
  const carrier = await th.send({ content: 'Board updated', files: [file(liveBoard(1))] })
  const clicks: Array<{ customId: string; message: string; user: string }> = []
  const onClick = (i: import('discord.js').Interaction) => { if (i.isButton() && i.channelId === id) { clicks.push({ customId: i.customId, message: i.message.id, user: i.user.id }); void i.deferUpdate() } }
  bot.on('interactionCreate', onClick)
  try {
    const act = (body: unknown, device = member) => device.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: body })
    const messagesBefore = await t.hub.twin.prisma.message.count({ where: { channelId: id } })
    // Only an option present in the latest version, on an actions block.
    // Every refusal names its reason as a code, beside the words.
    const refused = async (res: Response, status: number, reason: string) => { expect(res.status).toBe(status); expect(await res.json()).toEqual({ error: expect.any(String), reason }) }
    await refused(await act({ v: 1, block: 'ask', option: 'maybe' }), 404, 'unknown')
    await refused(await act({ v: 1, block: 'st', option: 'yes' }), 404, 'unknown')
    await refused(await act({ v: 1, block: 'nope', option: 'yes' }), 404, 'unknown')
    expect((await act({ v: 1, block: 'ask' })).status).toBe(400)
    const chose = await act({ v: 1, block: 'ask', option: 'yes' })
    expect(chose.status).toBe(200); expect(await chose.json()).toMatchObject({ custom_id: 'board:ask:yes', acknowledged: true })
    expect(clicks).toEqual([{ customId: 'board:ask:yes', message: carrier.id, user: memberId }])
    // Said once: a second choice, from anyone, is refused.
    await refused(await act({ v: 1, block: 'ask', option: 'no' }, owner), 409, 'chosen')
    const s = await view(id)
    expect(s.board.versions.at(-1).choices).toEqual([{ block: 'ask', option: 'yes', user_id: memberId, at: expect.any(String) }])
    // The hub itself did nothing: no message, no new version, the option's text is not sent.
    expect(await t.hub.twin.prisma.message.count({ where: { channelId: id } })).toBe(messagesBefore)
    expect(await t.hub.twin.prisma.message.count({ where: { channelId: id, content: 'Ship it.' } })).toBe(0)
    expect(s.board.versions.map((x: Version) => x.v)).toEqual([1])
    // A newer version makes the old one stale; the new one can be answered again.
    expect((await publish(id, liveBoard(2), carrier.id)).status).toBe(200)
    await refused(await act({ v: 1, block: 'ask', option: 'no' }), 409, 'stale')
    expect((await act({ v: 2, block: 'ask', option: 'no' })).status).toBe(200)
    expect(clicks.map(c => c.customId)).toEqual(['board:ask:yes', 'board:ask:no'])
    // A board action cannot be forged as an ordinary button click on the carrier, in either form of its id,
    // nor sent with an id that would read as another block or option.
    for (const customId of ['board:ask:yes', 'board:2:ask:yes']) {
      const forged = await member.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: id, messageId: carrier.id, customId } })
      expect(forged.status).toBe(400); expect(await forged.json()).toEqual({ error: 'No such component on this message', reason: 'no-such-component' })
    }
    for (const body of [{ v: 2, block: 'ask:yes', option: 'yes' }, { v: 2, block: 'ask', option: 'yes:x' }, { v: '2', block: 'ask', option: 'yes' }, { v: 2, block: ['ask'], option: 'yes' }]) expect((await act(body)).status, JSON.stringify(body)).toBeGreaterThanOrEqual(400)
    expect(clicks).toHaveLength(2)
    // The same right as a message button: a person who cannot see the thread cannot choose.
    expect((await publish(id, liveBoard(3), carrier.id)).status).toBe(200)
    await owner.json(`/client/channels/${parent.id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    try { expect((await act({ v: 3, block: 'ask', option: 'yes' })).status).toBe(404) }
    finally { await owner.fetch(`/client/channels/${parent.id}/permissions/${memberId}`, { method: 'DELETE' }) }
    expect(clicks).toHaveLength(2)
  } finally { bot.off('interactionCreate', onClick) }
})

const connect = async (credential: string) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(client, 'clientReady'); await client.login(credential); await ready; return client as Client<true>
}

test("a click on a board reaches only its writer: another machine's connected bot gets no interaction, cannot answer for it, and cannot edit or delete the carrier with an interaction token", async () => {
  const th = await parent.threads.create({ name: 'writer-only-clicks' }), id = th.id
  const peerBot = await connect(peer)
  const peerGot: import('discord.js').ButtonInteraction[] = [], writerGot: string[] = []
  // A peer that acknowledges every button it sees, as a second agent bot would.
  const onPeer = (i: import('discord.js').Interaction) => { if (i.isButton() && i.channelId === id) { peerGot.push(i); void i.deferUpdate().catch(() => {}) } }
  let writerAck = 'none'
  const onWriter = (i: import('discord.js').Interaction) => {
    if (!i.isButton() || i.channelId !== id) return
    writerGot.push(i.customId)
    // The first click is the peer's to answer: only what became of the one on the board is looked at.
    const ack = (end: string) => { if (i.customId !== 'refresh') writerAck = end }
    setTimeout(() => void i.deferUpdate().then(() => ack('accepted'), (e: { code?: number }) => ack(`refused ${e.code}`)), 300)
  }
  peerBot.on('interactionCreate', onPeer); bot.on('interactionCreate', onWriter)
  try {
    const api = `${t.hub.localUrl}/api/v10`
    const button = { type: 1, components: [{ type: 2, style: 1, label: 'Refresh', custom_id: 'refresh' }] }
    // An ordinary message with a button: a click on it goes to every bot in the server, token included.
    const plain = await th.send({ content: 'Status', components: [button] })
    const generic = await member.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: id, messageId: plain.id, customId: 'refresh' } })
    expect(generic.status).toBe(200); await waitFor(() => peerGot.length === 1 && writerGot.length === 1)
    const held = peerGot[0]!, webhook = `${api}/webhooks/${held.applicationId}/${held.token}/messages/@original`
    // That message becomes the carrier. The token the peer holds for it must not touch the board.
    await plain.edit({ content: 'Board updated', files: [file(liveBoard(1))] })
    expect((await view(id)).board).toMatchObject({ message_id: plain.id, machine })
    expect((await fetch(webhook, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Taken over' }) })).status).toBe(403)
    expect((await fetch(webhook, { method: 'DELETE' })).status).toBe(403)
    expect((await view(id)).board).toMatchObject({ message_id: plain.id, machine, versions: [{ v: 1 }] })
    expect((await t.hub.twin.prisma.message.findUnique({ where: { id: plain.id } }))?.content).toBe('Board updated')
    // A choice on the board, and a click on the carrier's own button: the writer alone hears of them.
    const answer = await member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: { v: 1, block: 'ask', option: 'yes' } })
    expect(await answer.json()).toMatchObject({ acknowledged: true }); await waitFor(() => writerAck !== 'none')
    expect(writerAck).toBe('accepted'); expect(writerGot).toEqual(['refresh', 'board:ask:yes'])
    expect((await member.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: id, messageId: plain.id, customId: 'refresh' } })).status).toBe(200)
    await waitFor(() => writerGot.length === 3); await t.hub.events.flush(); await new Promise(r => setTimeout(r, 200))
    expect(peerGot).toHaveLength(1)
    expect((await view(id)).board.versions.at(-1).choices).toEqual([{ block: 'ask', option: 'yes', user_id: memberId, at: expect.any(String) }])
    // The peer cannot publish next either: the board is where it was.
    expect((await publish(id, document(2), undefined, peer)).status).toBe(403)
    expect((await view(id)).board).toMatchObject({ message_id: plain.id, machine })
  } finally { peerBot.off('interactionCreate', onPeer); bot.off('interactionCreate', onWriter); await peerBot.destroy() }
}, 30_000)

test("with a click it received the writer may edit the carrier's text and delete it (which clears the board); an interaction edit cannot change the board file", async () => {
  const th = await parent.threads.create({ name: 'writer-webhook' }), id = th.id
  const carrier = await th.send({ content: 'Board updated', files: [file(liveBoard(1))] })
  const stored = async () => { const m = await t.hub.twin.prisma.message.findUnique({ where: { id: carrier.id } }); return [m?.content, m?.attachments] }
  const before = await stored(), kept = async () => JSON.stringify({ ...(await view(id)).board, versions: (await view(id)).board.versions.map((x: Version) => [x.v, x.markdown]) })
  const snapshot = await kept(), files = async () => Number((await t.hub.store.db.execute("SELECT count(*) AS n FROM attachments WHERE uploaded_by='panel:board'")).rows[0]?.n), filesBefore = await files()
  const answers: Record<string, number> = {}
  const onWriter = async (i: import('discord.js').Interaction) => {
    if (!i.isButton() || i.channelId !== id) return
    await i.deferUpdate()
    const webhook = `${t.hub.localUrl}/api/v10/webhooks/${i.applicationId}/${i.token}/messages/@original`
    const patch = (body: unknown) => fetch(webhook, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    // Naming the attachments, to drop the board file or to swap it, changes none: a board's file
    // has one way in, the publish, with its version rule.
    await patch({ content: 'Board updated', attachments: [] })
    const form = new FormData(); form.set('payload_json', JSON.stringify({ content: 'Board updated', attachments: [{ id: 0, filename: BOARD_FILE }] }))
    form.set('files[0]', new Blob([liveBoard(2)], { type: 'text/markdown' }), BOARD_FILE)
    await fetch(webhook, { method: 'PATCH', body: form })
    answers['unchanged'] = Number(JSON.stringify(await stored()) === JSON.stringify(before) && await kept() === snapshot && await files() === filesBefore)
    answers['text'] = (await patch({ content: 'Board updated, choice taken' })).status
    answers['kept'] = Number((await stored())[1] === before[1] && await kept() === snapshot)
    answers['delete'] = (await fetch(webhook, { method: 'DELETE' })).status
  }
  bot.on('interactionCreate', onWriter)
  try {
    await member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: { v: 1, block: 'ask', option: 'yes' } })
    await waitFor(() => answers['delete'] !== undefined)
    expect(answers['unchanged']).toBe(1); expect(answers['text']).toBe(200); expect(answers['kept']).toBe(1); expect(answers['delete']).toBe(204)
    await waitFor(async () => (await view(id)).board === null)
  } finally { bot.off('interactionCreate', onWriter) }
})

test('actions: 2 in the header puts the version in the custom_id; the click is sent in the thread\'s turn, so it is for the version the bot is told', async () => {
  const th = await parent.threads.create({ name: 'versioned-actions' }), id = th.id
  const versioned = (v: number, form = 2) => liveBoard(v).replace(`v: ${v}\n`, `v: ${v}\nactions: ${form}\n`)
  const carrier = await th.send({ content: 'Board updated', files: [file(versioned(1))] })
  const fileOf = async (v: number) => String((await t.hub.store.db.execute({ sql: 'SELECT attachment FROM panel_versions WHERE thread=? AND v=?', args: [id, v] })).rows[0]?.attachment)
  const got: Array<{ customId: string; file: string | undefined }> = []
  const onClick = (i: import('discord.js').Interaction) => { if (i.isButton() && i.channelId === id) { got.push({ customId: i.customId, file: i.message.attachments.first()?.id }); void i.deferUpdate() } }
  bot.on('interactionCreate', onClick)
  const act = (body: unknown) => member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: body })
  const twin = t.hub.twin, click = twin.simulateButtonClick.bind(twin)
  try {
    expect((await view(id)).board.versions[0].actions).toBe(2)
    // A publish that arrives after the hub accepted the click and before the bot has it: it waits its turn.
    let racing: Promise<Response> | undefined
    twin.simulateButtonClick = async (input) => { racing = publish(id, versioned(2), carrier.id); await new Promise(r => setTimeout(r, 150)); return click(input) }
    const first = await act({ v: 1, block: 'ask', option: 'yes' })
    twin.simulateButtonClick = click
    expect(await first.json()).toMatchObject({ custom_id: 'board:1:ask:yes', acknowledged: true })
    expect((await racing!).status).toBe(200)
    expect(got).toEqual([{ customId: 'board:1:ask:yes', file: await fileOf(1) }])
    expect(parseActionId(got[0]!.customId)).toEqual({ v: 1, block: 'ask', option: 'yes' })
    const s = await view(id)
    expect(s.board.versions.map((x: { v: number; choices: unknown[] }) => [x.v, x.choices.length])).toEqual([[1, 1], [2, 0]])
    // The next version says its own number; a click for the old one is refused before it is sent.
    expect((await act({ v: 1, block: 'ask', option: 'no' })).status).toBe(409)
    expect(await (await act({ v: 2, block: 'ask', option: 'no' })).json()).toMatchObject({ custom_id: 'board:2:ask:no' })
    expect(got.map(g => g.customId)).toEqual(['board:1:ask:yes', 'board:2:ask:no'])
    // A retry must name the same form; a version without the field, or with 1, keeps the short form.
    expect((await publish(id, liveBoard(2), carrier.id)).status).toBe(409)
    expect((await publish(id, versioned(2), carrier.id)).status).toBe(200)
    expect((await publish(id, versioned(3, 1), carrier.id)).status).toBe(200)
    expect((await view(id)).board.versions.map((x: { actions?: number }) => x.actions ?? 1)).toEqual([2, 2, 1])
    expect(await (await act({ v: 3, block: 'ask', option: 'yes' })).json()).toMatchObject({ custom_id: 'board:ask:yes' })
    expect(parseActionId('board:ask:yes')).toEqual({ block: 'ask', option: 'yes' })
    expect((await publish(id, versioned(4, 3), carrier.id)).status).toBe(400)
    for (const other of ['board:ask', 'board:0:ask:yes', 'board:1:ask:yes:x', 'panel:ask:yes', 'board:-a:yes']) expect(parseActionId(other)).toBeNull()
    expect(actionCustomId('a'.repeat(32), 'b'.repeat(32), Number.MAX_SAFE_INTEGER).length).toBe(88)
  } finally { twin.simulateButtonClick = click; bot.off('interactionCreate', onClick) }
})

test('a choice waits for the bot: acknowledged it stands, unacknowledged in 3 s it is released and a late acknowledgement is refused', async () => {
  const th = await parent.threads.create({ name: 'action-ack' }), id = th.id
  await th.send({ content: 'Board updated', files: [file(liveBoard(1))] })
  let mode: 'held' | 'silent' | 'prompt' = 'held'
  const held: import('discord.js').ButtonInteraction[] = [], ignored: import('discord.js').ButtonInteraction[] = []
  const onClick = (i: import('discord.js').Interaction) => {
    if (!i.isButton() || i.channelId !== id) return
    if (mode === 'held') held.push(i)
    else if (mode === 'silent') ignored.push(i)
    else void i.deferUpdate()
  }
  bot.on('interactionCreate', onClick)
  // The hub counts Discord's 3 s on Date. Where the bot does answer, Date stands still for the click, so a
  // busy machine cannot run the 3 s out before the answer is in: the order of events decides, not their speed.
  const answered = async <T>(click: () => Promise<T>) => { vi.useFakeTimers({ toFake: ['Date'] }); try { return await click() } finally { vi.useRealTimers() } }
  onTestFinished(() => { vi.useRealTimers() })
  try {
    const act = (body: unknown, device = member) => device.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: body })
    const latest = async () => (await view(id)).board.versions.at(-1) as { choices: unknown[]; pending?: Array<{ block: string; option: string; user_id: string; state: string }> }
    // Acknowledged late: it waits, nobody else can choose meanwhile, then it stands.
    await answered(async () => {
      const slow = act({ v: 1, block: 'ask', option: 'yes' })
      const waiting = await waitFor(async () => { const pending = (await latest()).pending; return pending?.[0]?.state === 'waiting' ? pending : undefined })
      expect(waiting).toEqual([{ block: 'ask', option: 'yes', user_id: memberId, at: expect.any(String), state: 'waiting' }])
      const meanwhile = await act({ v: 1, block: 'ask', option: 'no' }, owner)
      expect(meanwhile.status).toBe(409); expect(await meanwhile.json()).toEqual({ error: 'Waiting for the agent', reason: 'waiting' })
      await waitFor(() => held.length === 1); await held[0]!.deferUpdate()
      const stood = await slow
      expect(stood.status).toBe(200); expect(await stood.json()).toMatchObject({ acknowledged: true, custom_id: 'board:ask:yes' })
    })
    expect(await latest()).toMatchObject({ choices: [{ block: 'ask', option: 'yes', user_id: memberId }] }); expect((await latest()).pending).toBeUndefined()
    // Never acknowledged: after Discord's 3 s the choice is released and shown as failed.
    expect((await publish(id, liveBoard(2), (await view(id)).board.message_id)).status).toBe(200)
    mode = 'silent'
    const started = Date.now()
    const silent = await act({ v: 2, block: 'ask', option: 'no' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(3000)
    expect(silent.status).toBe(200); expect(await silent.json()).toMatchObject({ acknowledged: false, released: true, custom_id: 'board:ask:no' })
    expect(await latest()).toMatchObject({ choices: [], pending: [{ block: 'ask', option: 'no', user_id: memberId, state: 'failed' }] })
    // Too late: the bot's acknowledgement is refused as Discord does (Unknown interaction), and changes nothing.
    await waitFor(() => ignored.length === 1)
    await expect(ignored[0]!.deferUpdate()).rejects.toMatchObject({ code: 10062 })
    expect((await latest()).choices).toEqual([])
    // The failure shows for a few seconds, then the block is as before the click. Counted from the click
    // (the 3 s of waiting, then the showing), so a slow machine only adds to it.
    await waitFor(async () => (await latest()).pending === undefined)
    expect(Date.now() - started).toBeGreaterThanOrEqual(3000 + ACTION_FAILED_MS - 1000)
    // Released: anyone may choose again, and an acknowledged choice stands.
    mode = 'prompt'
    const again = await answered(() => act({ v: 2, block: 'ask', option: 'yes' }, owner))
    expect(await again.json()).toMatchObject({ acknowledged: true })
    expect(await latest()).toMatchObject({ choices: [{ block: 'ask', option: 'yes', user_id: t.config.ownerUserId }] })
    expect((await latest()).pending).toBeUndefined()
  } finally { bot.off('interactionCreate', onClick) }
}, 30_000)

test('a choice always settles: when the wait for the bot fails, the click expires and the block is free again', async () => {
  const th = await parent.threads.create({ name: 'action-settles' }), id = th.id
  await th.send({ content: 'Board updated', files: [file(liveBoard(1))] })
  const got: import('discord.js').ButtonInteraction[] = []
  const onClick = (i: import('discord.js').Interaction) => { if (i.isButton() && i.channelId === id && got.push(i) > 1) void i.deferUpdate() }
  bot.on('interactionCreate', onClick)
  const wait = vi.spyOn(t.hub.api as unknown as { waitForAck: () => Promise<unknown> }, 'waitForAck').mockRejectedValueOnce(new Error('the database is busy'))
  try {
    const act = (option: string) => member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: { v: 1, block: 'ask', option } })
    expect((await act('yes')).status).toBe(500)
    const latest = (await view(id)).board.versions.at(-1) as { choices: unknown[]; pending?: Array<{ state: string }> }
    expect(latest.choices).toEqual([]); expect(latest.pending).toMatchObject([{ state: 'failed' }])
    await waitFor(() => got.length === 1)
    await expect(got[0]!.deferUpdate()).rejects.toMatchObject({ code: 10062 })
    // Free at once for the next choice, which the bot acknowledges.
    expect(await (await act('no')).json()).toMatchObject({ acknowledged: true })
    expect((await view(id)).board.versions.at(-1).choices).toMatchObject([{ block: 'ask', option: 'no' }])
  } finally { wait.mockRestore(); bot.off('interactionCreate', onClick) }
})

test('open: true in the header marks the version and its update for the desktop app; other values are refused', async () => {
  const th = await parent.threads.create({ name: 'auto-open' }), id = th.id
  const opened = (v: number) => liveBoard(v).replace('v: ' + v + '\n', `v: ${v}\nopen: true\n`)
  const msg = await th.send({ files: [file(opened(1))] })
  await waitFor(() => memberFrames.some(f => f.t === 'PANEL_UPDATE' && f.d.thread_id === id))
  expect(memberFrames.find(f => f.t === 'PANEL_UPDATE' && f.d.thread_id === id)!.d).toEqual({ thread_id: id, slot: 'board', v: 1, open: true })
  expect((await view(id)).board.versions[0].open).toBe(true)
  // A retry must say the same; a later version without it is not marked.
  expect((await publish(id, liveBoard(1), msg.id)).status).toBe(409)
  expect((await publish(id, opened(1), msg.id)).status).toBe(200)
  expect((await publish(id, liveBoard(2), msg.id)).status).toBe(200)
  expect((await view(id)).board.versions.map((x: { open?: boolean }) => x.open ?? false)).toEqual([true, false])
  expect((await publish(id, liveBoard(3).replace('v: 3\n', 'v: 3\nopen: yes\n'), msg.id)).status).toBe(400)
})

test('a Board is also a document of its Workspace: newest text, its date and who read it; it goes with the Board and stays closed when its agent closed it', async () => {
  const th = await parent.threads.create({ name: 'board-document' }), id = th.id
  const items = async (device = owner) => (await device.json(`/client/threads/${id}/workspace`)).items as Array<{ id: string; kind: string; title: string; v: number; machine: string; updated_at: string; seen_v: number | null; versions: Array<{ v: number; content_type: string; url: string }> }>
  const text = async (url: string) => (await owner.fetch(url)).text()
  const block = '```board:status\n' + JSON.stringify({ items: [{ label: 'Tests', value: 'green' }] }) + '\n```'
  const carrier = await th.send({ content: 'Board', files: [file(document(1, block))] })
  let [item, ...rest] = await items()
  expect(rest).toEqual([])
  expect(item).toMatchObject({ id: 'board', kind: 'doc', title: 'Field notes', v: 1, machine, seen_v: null, versions: [{ v: 1, content_type: 'text/markdown' }] })
  expect(await text(item!.versions[0]!.url)).toBe('- **Tests**: green')
  expect(item!.updated_at).toBe((await view(id)).board.versions[0].updated_at)
  const edited = await carrier.edit({ attachments: [], files: [file(document(2, 'Second.', 'Later'))] })
  ;[item] = await items()
  expect(item).toMatchObject({ title: 'Later', v: 2, updated_at: edited.editedAt!.toISOString() })
  expect(await text(item!.versions[1]!.url)).toBe('Second.')

  // A Board from before: no document yet. The start of the hub makes it, read where the Board was read.
  await seen(id, 2)
  const forget = async () => { for (const table of ['workspace_items', 'workspace_versions', 'workspace_seen', 'panel_documents']) await t.hub.store.db.execute({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [id] }) }
  await forget(); await t.hub.boards.documents()
  expect((await items())[0]).toMatchObject({ title: 'Later', v: 1, seen_v: 1, updated_at: edited.editedAt!.toISOString() })
  // Read on one of his devices, read on all of them.
  expect((await items(tablet))[0]!.seen_v).toBe(1)

  // Closed by its agent: the next start does not bring it back, a newer Board does.
  const close = () => fetch(`${t.hub.localUrl}/hub/workspace/${id}/items/board`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect((await close()).status).toBe(200)
  await t.hub.boards.documents()
  expect(await items()).toEqual([])
  await carrier.edit({ attachments: [], files: [file(document(3, 'Third.'))] })
  expect((await items())[0]).toMatchObject({ id: 'board', v: 1 })

  await carrier.delete()
  await waitFor(async () => (await items()).length === 0)
  expect((await view(id)).board).toBeNull()

  // An item its agent published under the same name is the agent's: a Board neither replaces nor removes it.
  const put = await fetch(`${t.hub.localUrl}/hub/workspace/${id}/items/board`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Mine' }, body: 'Mine.' })
  expect(put.status).toBe(200)
  const again = await th.send({ content: 'Board', files: [file(document(1, 'Other.'))] })
  expect((await items()).map((i) => [i.title, i.v])).toEqual([['Mine', 1]])
  await again.delete()
  await waitFor(async () => (await view(id)).board === null)
  expect((await items()).map((i) => i.title)).toEqual(['Mine'])
})

test('a hub that stopped between a Board and the note of its document goes on with it, and takes it away with the Board', async () => {
  const th = await parent.threads.create({ name: 'board-document-cut' }), id = th.id
  const items = async () => (await owner.json(`/client/threads/${id}/workspace`)).items as Array<{ title: string; v: number }>
  const carrier = await th.send({ content: 'Board', files: [file(document(1, 'First.'))] })
  // It stops there: a note written on its own is lost.
  const db = t.hub.store.db, real = db.execute.bind(db)
  const cut = vi.spyOn(db, 'execute').mockImplementation(async (q) => { if (JSON.stringify(q).includes('INSERT INTO panel_documents')) throw new Error('the computer went off'); return real(q) })
  await carrier.edit({ attachments: [], files: [file(document(2, 'Second.', 'Second'))] })
  cut.mockRestore()
  await t.hub.boards.documents()
  expect(await items()).toMatchObject([{ title: 'Second', v: 2 }])
  await carrier.edit({ attachments: [], files: [file(document(3, 'Third.', 'Third'))] })
  expect(await items()).toMatchObject([{ title: 'Third', v: 3 }])
  await carrier.delete()
  await waitFor(async () => (await view(id)).board === null)
  expect(await items()).toEqual([])
})

test('a site its agent published under the same name stays the agent\'s', async () => {
  const th = await parent.threads.create({ name: 'board-document-site' }), id = th.id
  const items = async () => (await owner.json(`/client/threads/${id}/workspace`)).items as Array<{ kind: string; title: string; v: number }>
  // As a site is kept: an item with no file. This hub has no private address to publish one on.
  await t.hub.store.db.execute({ sql: "INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, 'board', 'site', 'Mine', ?, 3, 1)", args: [id, machine] })
  const before = await items()
  const carrier = await th.send({ content: 'Board', files: [file(document(1, 'Other.'))] })
  expect(await items()).toEqual(before)
  await carrier.delete()
  await waitFor(async () => (await view(id)).board === null)
  expect(await items()).toEqual(before)
})

test('a Board kept by rules that knew less is masked by those of today as it becomes a document', async () => {
  const th = await parent.threads.create({ name: 'board-document-masked' }), id = th.id, secret = 'sk-' + 'b'.repeat(32)
  await th.send({ content: 'Board', files: [file(document(1, 'Key: here'))] })
  await t.hub.store.db.batch([
    { sql: 'UPDATE panel_versions SET markdown=? WHERE thread=?', args: [`Key: ${secret}`, id] },
    ...['workspace_items', 'workspace_versions', 'panel_documents'].map((table) => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [id] })),
  ])
  await t.hub.boards.documents()
  const item = (await owner.json(`/client/threads/${id}/workspace`)).items[0]
  expect(await (await owner.fetch(item.versions[0].url)).text()).toBe('Key: [redacted]')
})

test('a restarted hub returns the retained snapshot and per-device cursor, and expires a choice that was waiting for the bot', async () => {
  const th = await parent.threads.create({ name: 'restart-proof' }), id = th.id; await th.send('Publisher present.')
  await th.send({ files: [file(liveBoard(1))] }); await seen(id, 1); const before = await view(id), cookie = owner.cookie
  // A click the writer acknowledged before the restart: its token is still Discord-valid after it.
  const other = await parent.threads.create({ name: 'restart-token' })
  await other.send({ files: [file(liveBoard(1))] })
  const acknowledged: import('discord.js').ButtonInteraction[] = []
  bot.on('interactionCreate', (i) => { if (i.isButton() && i.channelId === other.id) { acknowledged.push(i); void i.deferUpdate() } })
  expect(await (await member.fetch(`/client/threads/${other.id}/panels/board/actions`, { method: 'POST', json: { v: 1, block: 'ask', option: 'yes' } })).json()).toMatchObject({ acknowledged: true })
  // A choice the bot has received and not yet acknowledged when the hub goes down.
  const held: import('discord.js').ButtonInteraction[] = []
  bot.on('interactionCreate', (i) => { if (i.isButton() && i.channelId === id) held.push(i) })
  const waiting = member.fetch(`/client/threads/${id}/panels/board/actions`, { method: 'POST', json: { v: 1, block: 'ask', option: 'yes' } }).then(r => r.status, () => 0)
  await waitFor(() => held.length === 1)
  expect((await view(id)).board.versions[0].pending).toMatchObject([{ block: 'ask', state: 'waiting' }])
  await closeClients(); await t.hub.stop(); await waiting
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, extensions: [] }); await t.hub.start()
  owner = new TestDevice(t.hub); owner.cookie = cookie
  expect(await view(id)).toEqual(before); expect(before.seen_version).toBe(1)
  // Nobody waits for it any more: the late acknowledgement is refused, as after the three seconds,
  // and the board shows no choice, so the bot cannot act on one a person may make again.
  const late = await fetch(`${t.hub.localUrl}/api/v10/interactions/${held[0]!.id}/${held[0]!.token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  expect(late.status).toBe(404); expect(await late.json()).toMatchObject({ code: 10062 })
  const after = (await view(id)).board.versions[0]
  expect(after.choices).toEqual([]); expect(after.pending).toBeUndefined()
  // The hub no longer knows who received the older click, so its token edits and deletes no carrier,
  // the writer's own included (the channel routes do that); the board and the choice made stand.
  const old = `${t.hub.localUrl}/api/v10/webhooks/${acknowledged[0]!.applicationId}/${acknowledged[0]!.token}/messages/@original`
  expect((await fetch(old, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Late edit' }) })).status).toBe(403)
  expect((await fetch(old, { method: 'DELETE' })).status).toBe(403)
  expect((await view(other.id)).board.versions[0]).toMatchObject({ v: 1, choices: [{ block: 'ask', option: 'yes' }] })
  const mine = await fetch(`${t.hub.localUrl}/api/v10/channels/${other.id}/messages/${(await view(other.id)).board.message_id}`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(mine.status).toBe(204); await waitFor(async () => (await view(other.id)).board === null)
}, 30_000)
