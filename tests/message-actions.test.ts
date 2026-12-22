// Create Thread from a message and Forward, as a person does them in the app.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { P } from '../src/access.ts'
import { generateSnowflake } from 'discord-digital-twin/src'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Packet = { t?: string; d?: Record<string, any> }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, member: TestDevice, memberId: string
const memberLogin = 'sam@example.test'
const sockets: WebSocket[] = []
const botEvents: Packet[] = []
let botToken = ''

const chat = async (name: string): Promise<string> => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
const post = async (by: TestDevice, channel: string, content: string): Promise<string> => (await by.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id
const deny = (channel: string, bits: bigint) => owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(bits) } })
const startThread = (by: TestDevice, channel: string, message: string, name: string) => by.fetch(`/client/channels/${channel}/messages/${message}/threads`, { method: 'POST', json: { name } })
const upload = async (name: string, by = owner) => {
  const form = new FormData()
  form.append('file', new Blob([`file ${name}`], { type: 'text/plain' }), name)
  return by.json<{ id: string; url: string }>('/client/uploads', { method: 'POST', body: form })
}
const forward = (by: TestDevice, to: string, from: string, message: string, extra = {}) => by.fetch(`/client/channels/${to}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: from, message_id: message }, ...extra } })
const botForward = (to: string, from: string, message: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${to}/messages`, { method: 'POST', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ message_reference: { type: 1, channel_id: from, message_id: message } }) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: memberLogin })
  const localBot = await t.hub.store.addBot('test-worker')
  botToken = `${localBot.clientId}:${localBot.secret}`
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin })
  await member.pair(invite.code)
  const gateway = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  sockets.push(gateway)
  gateway.on('message', (raw) => {
    const p = JSON.parse(raw.toString())
    if (p.op === 10) gateway.send(JSON.stringify({ op: 2, d: { token: botToken, intents: 513 | 32768, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (p.op === 0) botEvents.push(p)
  })
  await waitFor(() => botEvents.find((p) => p.t === 'GUILD_CREATE'))
})

afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await t?.cleanup()
})

test('Create Thread starts a thread from the message, named by the person, as Discord does', async () => {
  const channel = await chat('thread-from-message')
  const message = await post(owner, channel, 'Ship the release notes')
  const created = await startThread(member, channel, message, '  Release notes  ')
  expect(created.status).toBe(200)
  const thread: any = await created.json()
  expect({ id: thread.id === message, type: thread.type, name: thread.name, parent: thread.parent_id === channel, owner: thread.owner_id === memberId }).toEqual({ id: true, type: 11, name: 'Release notes', parent: true, owner: true })
  // Bots see the thread, and the starter message now carries it.
  await waitFor(() => botEvents.find((p) => p.t === 'THREAD_CREATE' && p.d?.id === message))
  const history = (await member.json(`/client/channels/${channel}/messages`)).messages
  expect(history.find((m: { id: string }) => m.id === message).thread?.id).toBe(message)
  // The person can open it and post there.
  expect((await member.json('/client/state')).threads.some((c: { id: string }) => c.id === message)).toBe(true)
  expect((await member.fetch(`/client/channels/${message}/messages`, { method: 'POST', json: { content: 'first reply' } })).status).toBe(200)
  // One thread per message: whoever starts it a moment later gets the one that is there, as it is named.
  const again = await startThread(owner, channel, message, 'again')
  expect(again.status).toBe(200)
  expect(await again.json()).toMatchObject({ id: message, name: 'Release notes' })
  // A name is required, and threads do not nest.
  expect((await startThread(owner, channel, await post(owner, channel, 'unnamed'), '   ')).status).toBe(400)
  expect((await startThread(owner, message, await post(owner, message, 'in the thread'), 'nested')).status).toBe(400)
})

test('Create Thread needs Create Public Threads and a message in that channel', async () => {
  const channel = await chat('no-threads-here')
  const other = await chat('elsewhere')
  const message = await post(owner, channel, 'keep this flat')
  await deny(channel, P.CREATE_PUBLIC_THREADS)
  expect((await startThread(member, channel, message, 'not allowed')).status).toBe(403)
  expect((await startThread(member, other, message, 'wrong channel')).status).toBe(404)
  expect((await t.hub.twin.prisma.channel.findMany({ where: { starterMessageId: message } })).length).toBe(0)
  await deny(channel, P.VIEW_CHANNEL)
  expect((await startThread(member, channel, message, 'hidden')).status).toBe(404)
  // The owner still can.
  expect((await startThread(owner, channel, message, 'owner thread')).status).toBe(200)
})

test('Create Thread gives a person the thread the message has, refuses a bot a second one, and both from system or thinking messages', async () => {
  const channel = await chat('thread-refusals')
  const prisma = t.hub.twin.prisma
  // A thread as an older database has it: the message's id, with no starter message noted.
  const old = await post(owner, channel, 'an older thread')
  await prisma.channel.create({ data: { id: old, guildId: t.config.guildId, type: 11, name: 'Older', parentId: channel } })
  const pinned = await post(owner, channel, 'pin me')
  await owner.json(`/client/channels/${channel}/pins/${pinned}`, { method: 'PUT' })
  const system = (await prisma.message.findFirstOrThrow({ where: { channelId: channel, type: 6 } })).id
  const thinking = (await prisma.message.create({ data: { id: generateSnowflake(), channelId: channel, authorId: t.config.botUserId, flags: 1 << 7 } })).id
  const byBot = (message: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${message}/threads`, { method: 'POST', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'from a bot' }) })
  expect(await (await startThread(owner, channel, old, 'refused')).json()).toMatchObject({ id: old, name: 'Older' })
  for (const message of [system, thinking]) expect((await startThread(owner, channel, message, 'refused')).status).toBe(400)
  for (const message of [old, system, thinking]) expect((await byBot(message)).status).toBe(400)
  expect((await prisma.channel.findMany({ where: { parentId: channel } })).map((c) => c.name)).toEqual(['Older'])
})

test('Forward sends a type 1 reference with a snapshot of the message', async () => {
  const from = await chat('forward-from')
  const to = await chat('forward-to')
  const source = await post(owner, from, 'Worth reading **twice**')
  const sent = await forward(member, to, from, source)
  expect(sent.status).toBe(200)
  const message: any = await sent.json()
  expect({ content: message.content, reference: message.message_reference, snapshot: message.message_snapshots?.[0]?.message?.content, author: message.author.id === memberId })
    .toEqual({ content: '', reference: { type: 1, message_id: source, channel_id: from, guild_id: t.config.guildId }, snapshot: 'Worth reading **twice**', author: true })
  // Stored: the history and bots show the same forward.
  const stored = (await owner.json(`/client/channels/${to}/messages`)).messages.find((m: { id: string }) => m.id === message.id)
  expect(stored.message_snapshots[0].message.content).toBe('Worth reading **twice**')
  const event = await waitFor(() => botEvents.find((p) => p.t === 'MESSAGE_CREATE' && p.d?.id === message.id))
  expect(event!.d!['message_reference'].type).toBe(1)
  expect(event!.d!['message_snapshots'][0].message.content).toBe('Worth reading **twice**')
  // Discord's HAS_SNAPSHOT flag (1 << 14) is on every forward: in the reply, the history, the
  // event, and on a bot's own forward; and on no other message.
  const byBot: any = await (await botForward(to, from, source)).json()
  for (const forwarded of [message, stored, event!.d!, byBot]) expect(forwarded.flags & (1 << 14)).toBe(1 << 14)
  expect((await owner.json(`/client/channels/${from}/messages`)).messages.find((m: { id: string }) => m.id === source).flags ?? 0).toBe(0)
  // The note is a message of its own; a forward carries nothing else.
  expect((await forward(member, to, from, source, { content: 'see this' })).status).toBe(400)
})

test('Forward needs read access to the source and send access to the target', async () => {
  const hidden = await chat('forward-hidden')
  const unread = await chat('forward-no-history')
  const muted = await chat('forward-muted')
  const open = await chat('forward-open')
  const secret = await post(owner, hidden, 'not for sam')
  const old = await post(owner, unread, 'history only')
  const fine = await post(owner, open, 'anyone may read this')
  await deny(hidden, P.VIEW_CHANNEL)
  await deny(unread, P.READ_MESSAGE_HISTORY)
  await deny(muted, P.SEND_MESSAGES)
  expect((await forward(member, open, hidden, secret)).status).toBe(404)
  expect((await forward(member, open, unread, old)).status).toBe(403)
  expect((await forward(member, muted, open, fine)).status).toBe(403)
  // A message id from another channel is not this channel's message.
  expect((await forward(member, open, open, secret)).status).toBe(404)
  const leaked = await t.hub.twin.prisma.message.findMany({ where: { channelId: { in: [open, muted] }, messageReference: { not: null } } })
  expect(leaked).toEqual([])
})

test('forwarded files load for whoever can read the forward, and nothing else of the source does', async () => {
  const from = await chat('forward-files-from')
  const to = await chat('forward-files-to')
  const shared = await upload('shared.txt')
  const other = await upload('other.txt')
  const source = (await owner.json(`/client/channels/${from}/messages`, { method: 'POST', json: { content: 'with a file', attachmentIds: [shared.id] } })).id
  await owner.json(`/client/channels/${from}/messages`, { method: 'POST', json: { content: 'another file', attachmentIds: [other.id] } })
  const forwarded: any = await (await forward(owner, to, from, source)).json()
  expect(forwarded.message_snapshots[0].message.attachments.map((a: { id: string }) => a.id)).toEqual([shared.id])
  const load = async (file: { url: string }) => {
    const response = await member.fetch(file.url.split('?')[0]!)
    return { status: response.status, body: response.ok ? await response.text() : null }
  }
  // Sam reads the target but not the source.
  await deny(from, P.VIEW_CHANNEL)
  expect((await member.fetch(`/client/channels/${from}/messages`)).ok).toBe(false)
  expect(await load(shared)).toEqual({ status: 200, body: 'file shared.txt' })
  expect((await load(other)).status).toBe(404)
  // Neither: the forwarded file is hidden too.
  await deny(to, P.VIEW_CHANNEL)
  expect((await load(shared)).status).toBe(404)
  expect((await load(other)).status).toBe(404)
})

test('a snapshot file counts only when its source holds it: forged claims stay hidden, a deleted source keeps real forwards', async () => {
  const other = (await t.hub.store.addGuild('Elsewhere')).id
  await t.hub.reload()
  await owner.json(`/client/guilds/${other}/invites`, { method: 'POST', json: { user_id: memberId } })
  const elsewhere = (await owner.json(`/client/guilds/${other}/channels`, { method: 'POST', json: { name: 'elsewhere-open' } })).id
  const load = async (file: { url: string }) => (await member.fetch(file.url.split('?')[0]!)).status
  const postFile = async (channel: string, file: { id: string }) => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'a file', attachmentIds: [file.id] } })).id
  const remove = (channel: string, id: string) => owner.fetch(`/client/channels/${channel}/messages/${id}`, { method: 'DELETE' })
  // A message stored as the mirror would, with a snapshot naming any file.
  const claim = async (channel: string, reference: { channel: string; message: string }, file: { id: string }) => {
    const id = generateSnowflake()
    await t.hub.twin.mirrorMessage(
      { id, channelId: channel, authorId: t.config.botUserId, content: '', timestamp: new Date(), messageReference: { type: 1, channel_id: reference.channel, message_id: reference.message } },
      { extra: { message_snapshots: [{ message: { type: 0, content: '', attachments: [{ id: file.id, filename: 'x.txt' }], embeds: [], components: [], timestamp: new Date().toISOString(), edited_timestamp: null, flags: 0, mentions: [], mention_roles: [] } }] } },
    )
    await waitFor(async () => (await owner.json(`/client/channels/${channel}/messages`)).messages.some((m: { id: string }) => m.id === id))
    return id
  }

  // A file in a channel Sam cannot read, in the first server.
  const secret = await chat('snapshot-secret')
  const secretFile = await upload('secret.txt')
  const secretMessage = await postFile(secret, secretFile)
  await deny(secret, P.VIEW_CHANNEL)
  const readable = await chat('snapshot-readable')
  // Claimed from another server (the source is real and holds it), from a made-up source, or
  // from a same-server source that does not hold it: hidden from Sam.
  await claim(elsewhere, { channel: secret, message: secretMessage }, secretFile)
  await claim(elsewhere, { channel: elsewhere, message: generateSnowflake() }, secretFile)
  const decoy = await postFile(readable, await upload('decoy.txt'))
  await claim(readable, { channel: readable, message: decoy }, secretFile)
  expect(await load(secretFile)).toBe(404)

  // A real forward within the server outlives its source.
  const from = await chat('snapshot-from')
  const to = await chat('snapshot-to')
  const kept = await upload('kept.txt')
  const source = await postFile(from, kept)
  expect((await forward(owner, to, from, source)).status).toBe(200)
  await deny(from, P.VIEW_CHANNEL)
  expect(await load(kept)).toBe(200)
  expect((await remove(from, source)).ok).toBe(true)
  expect(await load(kept)).toBe(200)

  // A real forward to another server keeps its file after the source is deleted, as Discord does.
  const away = await upload('away.txt')
  const awaySource = await postFile(from, away)
  expect((await forward(owner, elsewhere, from, awaySource)).status).toBe(200)
  expect(await load(away)).toBe(200)
  expect((await remove(from, awaySource)).ok).toBe(true)
  expect(await load(away)).toBe(200)

  // A bot or mirror claim in another server from a real source stays hidden, before and after it is deleted.
  const claimed = await upload('claimed.txt')
  const claimedSource = await postFile(from, claimed)
  await claim(elsewhere, { channel: from, message: claimedSource }, claimed)
  expect(await load(claimed)).toBe(404)
  expect((await remove(from, claimedSource)).ok).toBe(true)
  expect(await load(claimed)).toBe(404)
})

test('a file is reached only through a message that holds it, and through every forward of it', async () => {
  const secret = await chat('file-secret')
  const open = await chat('file-open')
  const file = await upload('held.txt')
  const source = (await owner.json(`/client/channels/${secret}/messages`, { method: 'POST', json: { content: 'a file', attachmentIds: [file.id] } })).id
  await deny(secret, P.VIEW_CHANNEL)
  const load = async () => (await member.fetch(file.url.split('?')[0]!)).status
  // Another message that only names the file's id (as alt text) does not hold it.
  const decoy = await upload('decoy.txt', member)
  await member.json(`/client/channels/${open}/messages`, { method: 'POST', json: { attachmentIds: [decoy.id], descriptions: { [decoy.id]: file.id } } })
  expect(await load()).toBe(404)
  // Forwarded many times where Sam cannot read, then once where he can.
  for (let i = 0; i < 20; i++) expect((await forward(owner, secret, secret, source)).status).toBe(200)
  expect(await load()).toBe(404)
  expect((await forward(owner, open, secret, source)).status).toBe(200)
  expect(await load()).toBe(200)
})

test('forwarding a forward forwards the message it carries, with its files and nothing the API hides', async () => {
  const [from, middle, to, hidden] = [await chat('twice-from'), await chat('twice-middle'), await chat('twice-to'), await chat('twice-hidden')]
  const load = async (file: { url: string }) => (await member.fetch(file.url.split('?')[0]!)).status
  const file = await upload('twice.txt')
  const source = (await owner.json(`/client/channels/${from}/messages`, { method: 'POST', json: { content: 'passed on', attachmentIds: [file.id] } })).id
  const first: any = await (await forward(owner, middle, from, source)).json()
  const second: any = await (await forward(owner, to, middle, first.id)).json()
  expect(second.message_snapshots).toEqual(first.message_snapshots)
  expect(second.message_snapshots[0].message).toMatchObject({ content: 'passed on', attachments: [{ id: file.id }] })
  // Sam reads only where it ended up; the file stays when the messages before it are gone.
  await deny(from, P.VIEW_CHANNEL)
  await deny(middle, P.VIEW_CHANNEL)
  expect(await load(file)).toBe(200)
  await owner.fetch(`/client/channels/${middle}/messages/${first.id}`, { method: 'DELETE' })
  await owner.fetch(`/client/channels/${from}/messages/${source}`, { method: 'DELETE' })
  expect(await load(file)).toBe(200)

  // A forward that only claims a file hands nothing on.
  const secret = await upload('unclaimed.txt')
  await owner.json(`/client/channels/${hidden}/messages`, { method: 'POST', json: { content: 'kept', attachmentIds: [secret.id] } })
  await deny(hidden, P.VIEW_CHANNEL)
  const decoy = await post(owner, to, 'nothing attached')
  const claim = generateSnowflake()
  await t.hub.twin.mirrorMessage(
    { id: claim, channelId: to, authorId: t.config.botUserId, content: '', timestamp: new Date(), messageReference: { type: 1, channel_id: to, message_id: decoy },
      passthrough: { message_snapshots: [{ message: { type: 0, content: '', attachments: [{ id: secret.id, filename: 'unclaimed.txt' }], embeds: [], components: [], timestamp: new Date().toISOString(), edited_timestamp: null, flags: 0, mentions: [], mention_roles: [] } }] } },
  )
  expect((await forward(owner, to, to, claim)).status).toBe(200)
  expect(await load(secret)).toBe(404)

  // A voice message waiting for its file keeps its archive key to itself, in a snapshot too.
  const voice = generateSnowflake()
  await t.hub.twin.mirrorMessage({ id: voice, channelId: from, authorId: t.config.ownerUserId, content: '', timestamp: new Date(), flags: 1 << 13, attachments: [{ id: generateSnowflake(), filename: 'voice-message.ogg', url: 'https://example.test/voice.ogg', mirror_voice_source: 'archive-key' }] })
  const carried: any = await (await forward(owner, to, from, voice)).json()
  expect(carried.message_snapshots[0].message.attachments).toEqual([expect.not.objectContaining({ mirror_voice_source: expect.anything() })])
})

test('a forward keeps its file when its source is edited or deleted; a copy with no record of its own follows its source', async () => {
  const from = await chat('kept-from'), byPerson = await chat('kept-person'), byBot = await chat('kept-bot'), copied = await chat('kept-copied')
  await deny(from, P.VIEW_CHANNEL)
  const api = `${t.hub.localUrl}/api/v10/channels/${from}/messages`
  const bot = { authorization: `Bot ${botToken}` }
  // A bot's message with one file, which the bot can later edit out of it.
  const sourceWith = async (name: string) => {
    const form = new FormData()
    form.set('payload_json', JSON.stringify({ content: name, attachments: [{ id: 0, filename: name }] }))
    form.set('files[0]', new Blob([`file ${name}`], { type: 'text/plain' }), name)
    const message: any = await (await fetch(api, { method: 'POST', headers: bot, body: form })).json()
    return { id: message.id as string, file: message.attachments[0] as { id: string; url: string } }
  }
  const load = async (file: { url: string }) => (await member.fetch(new URL(file.url).pathname)).status
  const editOut = async (id: string) => expect((await fetch(`${api}/${id}`, { method: 'PATCH', headers: { ...bot, 'content-type': 'application/json' }, body: JSON.stringify({ attachments: [] }) })).status).toBe(200)
  const remove = async (id: string) => expect((await fetch(`${api}/${id}`, { method: 'DELETE', headers: bot })).status).toBe(204)

  for (const make of [
    (source: string) => forward(owner, byPerson, from, source).then((r) => r.status),
    (source: string) => botForward(byBot, from, source).then((r) => r.status),
  ]) {
    const edited = await sourceWith('edited.txt'), deleted = await sourceWith('deleted.txt')
    expect(await load(edited.file)).toBe(404)
    expect(await make(edited.id)).toBe(200)
    expect(await make(deleted.id)).toBe(200)
    await waitFor(async () => (await load(edited.file)) === 200 && (await load(deleted.file)) === 200)
    await editOut(edited.id)
    await remove(deleted.id)
    expect([await load(edited.file), await load(deleted.file)]).toEqual([200, 200])
    // And when the edited source goes too.
    await remove(edited.id)
    expect(await load(edited.file)).toBe(200)
  }

  // Written as a bulk copy is, with no record: its file shows only while its source holds it.
  const copy = async (source: { id: string; file: { id: string } }) => t.hub.twin.prisma.message.create({ data: { id: generateSnowflake(), channelId: copied, authorId: t.config.botUserId, content: '', messageReference: JSON.stringify({ type: 1, channel_id: from, message_id: source.id }), extra: JSON.stringify({ message_snapshots: [{ message: { content: '', attachments: [{ id: source.file.id, filename: 'x.txt' }] } }] }) } })
  const edited = await sourceWith('copy-edited.txt'), deleted = await sourceWith('copy-deleted.txt')
  await copy(edited)
  await copy(deleted)
  expect([await load(edited.file), await load(deleted.file)]).toEqual([200, 200])
  await editOut(edited.id)
  await remove(deleted.id)
  expect([await load(edited.file), await load(deleted.file)]).toEqual([404, 404])
})

test('a reply to a message deleted meanwhile is sent, as a plain message', async () => {
  const id = await chat('reply-gone'), other = await chat('reply-elsewhere')
  const post = (json: object, to = id) => owner.fetch(`/client/channels/${to}/messages`, { method: 'POST', json })
  const asked: any = await (await post({ content: 'which?' })).json(), elsewhere: any = await (await post({ content: 'not here' }, other)).json()
  const answered: any = await (await post({ content: 'this', message_reference: { message_id: asked.id } })).json()
  expect([answered.type, answered.message_reference.message_id]).toEqual([19, asked.id])
  expect((await owner.fetch(`/client/channels/${id}/messages/${asked.id}`, { method: 'DELETE' })).ok).toBe(true)
  for (const target of [asked.id, elsewhere.id]) {
    const late: any = await (await post({ content: 'that one', message_reference: { message_id: target }, allowed_mentions: { replied_user: true } })).json()
    expect(late).toMatchObject({ content: 'that one', type: 0, mentions: [] })
    expect(late.message_reference ?? null).toBe(null)
  }
})

test('one who may not read what was said before learns nothing from a reply: not that a message is there, nor by whom', async () => {
  const id = await chat('reply-no-history')
  const asked = await post(owner, id, 'before sam came')
  const answer = async () => await (await member.fetch(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'hello', message_reference: { message_id: asked }, allowed_mentions: { replied_user: true } } })).json() as any
  expect(await answer()).toMatchObject({ type: 19, mentions: [{ id: t.config.ownerUserId }] })
  await deny(id, P.READ_MESSAGE_HISTORY)
  const blind = await answer()
  expect(blind).toMatchObject({ content: 'hello', type: 0, mentions: [] })
  expect(blind.message_reference ?? null).toBe(null)
})

test('a bot forwarding a forward passes on the message it carries and its file', async () => {
  const [from, middle, to] = [await chat('bot-twice-from'), await chat('bot-twice-middle'), await chat('bot-twice-to')]
  const file = await upload('bot-twice.txt')
  const source = (await owner.json(`/client/channels/${from}/messages`, { method: 'POST', json: { content: 'passed on by a bot', attachmentIds: [file.id] } })).id
  const first: any = await (await forward(member, middle, from, source)).json()
  const sent = await botForward(to, middle, first.id)
  expect(sent.status).toBe(200)
  const second: any = await sent.json()
  expect(second.message_reference.message_id).toBe(first.id)
  expect(second.message_snapshots[0].message).toMatchObject({ content: 'passed on by a bot', attachments: [{ id: file.id }] })
  // Read only where the bot put it, and after everything before it is gone.
  await deny(from, P.VIEW_CHANNEL)
  await deny(middle, P.VIEW_CHANNEL)
  const load = async () => (await member.fetch(file.url.split('?')[0]!)).status
  await waitFor(async () => (await load()) === 200)
  for (const [channel, id] of [[middle, first.id], [from, source]]) expect((await owner.fetch(`/client/channels/${channel}/messages/${id}`, { method: 'DELETE' })).ok).toBe(true)
  expect(await load()).toBe(200)
  await deny(to, P.VIEW_CHANNEL)
  expect(await load()).toBe(404)
})

test('a bot editing a message it did not write is refused as on Discord: 403 with code 50005', async () => {
  const room = await chat('edit-by-another')
  const written = await post(owner, room, 'by a person')
  const response = await fetch(`${t.hub.localUrl}/api/v10/channels/${room}/messages/${written}`, { method: 'PATCH', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'changed' }) })
  expect(response.status).toBe(403)
  expect(await response.json()).toEqual({ message: 'Cannot edit a message authored by another user', code: 50005 })
  expect((await owner.json(`/client/channels/${room}/messages`)).messages.find((m: { id: string }) => m.id === written).content).toBe('by a person')
})
