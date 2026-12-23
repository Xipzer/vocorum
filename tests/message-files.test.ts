// The index of which messages name a file: kept by the database on every write, filled in
// the background for messages from before it, and asked instead of reading the messages.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src'
import { P } from '../src/access.ts'
import { Hub } from '../src/hub.ts'
import { MESSAGE_FILES_LOOKUP } from '../src/message-files.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, member: TestDevice, memberId: string
const memberLogin = 'sam@example.test'

const chat = async (name: string): Promise<string> => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
const deny = (channel: string, bits: bigint) => owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(bits) } })
const forward = (by: TestDevice, to: string, from: string, message: string) => by.fetch(`/client/channels/${to}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: from, message_id: message } } })
const upload = async (name: string) => {
  const form = new FormData()
  form.append('file', new Blob([`file ${name}`], { type: 'text/plain' }), name)
  return owner.json<{ id: string; url: string }>('/client/uploads', { method: 'POST', body: form })
}
const postFile = async (channel: string, file: { id: string }) => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'a file', attachmentIds: [file.id] } })).id as string
const load = async (file: { url: string }, by = member) => (await by.fetch(file.url.split('?')[0]!)).status
const sql = <T = Record<string, unknown>>(query: string, ...args: unknown[]) => t.hub.twin.prisma.$queryRawUnsafe<T[]>(query, ...args)
const indexed = async (message: string) => (await sql<{ attachment_id: string; snapshot: number | bigint }>('SELECT attachment_id, snapshot FROM hub_message_files WHERE message_id = ? ORDER BY snapshot, attachment_id', message)).map((row) => `${row.attachment_id}:${Number(row.snapshot)}`)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: memberLogin })
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin })
  await member.pair(invite.code)
  await t.hub.files.fill()
})

afterAll(async () => {
  await t?.cleanup()
})

test('a file forwarded many times loads for someone who can read only the last forward', async () => {
  const from = await chat('many-from'), hidden = await chat('many-hidden'), open = await chat('many-open')
  const file = await upload('popular.txt')
  const source = await postFile(from, file)
  await deny(from, P.VIEW_CHANNEL)
  await deny(hidden, P.VIEW_CHANNEL)
  const only: any = await (await forward(owner, open, from, source)).json()
  expect(await load(file)).toBe(200)
  await owner.fetch(`/client/channels/${open}/messages/${only.id}`, { method: 'DELETE' })
  expect(await load(file)).toBe(404)
  // Forty forwards the person cannot read, and forty messages that only name the file, then one they can read.
  for (let i = 0; i < 40; i++) expect((await forward(owner, hidden, from, source)).status).toBe(200)
  await t.hub.twin.prisma.message.createMany({ data: Array.from({ length: 40 }, () => ({ id: generateSnowflake(), channelId: open, authorId: t.config.botUserId, content: '', messageReference: JSON.stringify({ type: 1, message_id: generateSnowflake() }), extra: JSON.stringify({ message_snapshots: [{ message: { attachments: [{ id: file.id }] } }] }) })) })
  expect(await load(file)).toBe(404)
  const last: any = await (await forward(owner, open, from, source)).json()
  expect((await member.json(`/client/channels/${open}/messages`)).messages.some((m: { id: string }) => m.id === last.id)).toBe(true)
  expect(await load(file)).toBe(200)
})

test('who holds a file is asked of the index, not the messages; a signed address asks it of nobody but a signed-in member', async () => {
  const room = await chat('index-asked')
  const file = await upload('picture.txt')
  await postFile(room, file)
  const naming = vi.spyOn(t.hub.files, 'naming')
  const reads = vi.spyOn(t.hub.twin.prisma.message, 'findMany')
  try {
    expect((await owner.fetch(file.url)).status).toBe(200)
    expect((await fetch(`${t.hub.localUrl}${file.url}`)).status).toBe(200)
    expect(naming).not.toHaveBeenCalled()
    expect((await member.fetch(file.url)).status).toBe(200)
    expect(naming).toHaveBeenCalledTimes(1)
    expect(await load(file)).toBe(200)
    expect(naming).toHaveBeenCalledTimes(2)
    // The messages are read by id: no search through their text.
    expect(reads.mock.calls.map(([query]) => Object.keys(query?.where ?? {}))).toEqual([['id'], ['id']])
  } finally {
    naming.mockRestore()
    reads.mockRestore()
  }
  expect(t.hub.files.ready).toBe(true)
  const plan = (await sql<{ detail: string }>(`EXPLAIN QUERY PLAN ${MESSAGE_FILES_LOOKUP}`, file.id)).map((row) => row.detail).join('; ')
  expect(plan).toMatch(/SEARCH hub_message_files USING (COVERING INDEX|PRIMARY KEY)/)
  expect(plan).not.toMatch(/SCAN/)
  const records = (await t.hub.store.db.execute({ sql: 'EXPLAIN QUERY PLAN SELECT message_id, guild_id, hub_made FROM forwarded_files WHERE attachment_id = ?', args: [file.id] })).rows.map((row) => String(row['detail'])).join('; ')
  expect(records).toMatch(/SEARCH forwarded_files USING INDEX forwarded_files_attachment/)
})

test('the index follows every write: create, edit, delete, a deleted channel, and writes that pass the hub by', async () => {
  const room = await chat('index-writes'), other = await chat('index-forwards')
  const [one, two] = [await upload('one.txt'), await upload('two.txt')]
  const prisma = t.hub.twin.prisma
  const source = await postFile(room, one)
  expect(await indexed(source)).toEqual([`${one.id}:0`])
  const forwarded: any = await (await forward(owner, other, room, source)).json()
  expect(await indexed(forwarded.id)).toEqual([`${one.id}:1`])
  // Edited: the old file is gone from the index and the new one is in it.
  await prisma.message.update({ where: { id: source }, data: { attachments: JSON.stringify([{ id: two.id, filename: 'two.txt' }]) } })
  expect(await indexed(source)).toEqual([`${two.id}:0`])
  // An edit of something else leaves it alone.
  await prisma.message.update({ where: { id: source }, data: { content: 'edited' } })
  expect(await indexed(source)).toEqual([`${two.id}:0`])
  // Written straight to the database, many at once.
  const copied = [generateSnowflake(), generateSnowflake()]
  await prisma.message.createMany({ data: copied.map((id) => ({ id, channelId: room, authorId: t.config.ownerUserId, content: 'copied', attachments: JSON.stringify([{ id: one.id }, { id: two.id }]) })) })
  expect(await indexed(copied[1]!)).toEqual([`${one.id}:0`, `${two.id}:0`])
  // Deleted, one by one and with its channel.
  await owner.fetch(`/client/channels/${room}/messages/${source}`, { method: 'DELETE' })
  expect(await indexed(source)).toEqual([])
  expect((await owner.fetch(`/client/channels/${room}`, { method: 'DELETE' })).ok).toBe(true)
  await waitFor(async () => (await prisma.message.count({ where: { channelId: room } })) === 0)
  expect(await indexed(copied[0]!)).toEqual([])
  expect(await indexed(copied[1]!)).toEqual([])
  expect(await indexed(forwarded.id)).toEqual([`${one.id}:1`])
})

test('a message whose stored fields are not what the index expects is still written, and adds nothing', async () => {
  const room = await chat('index-odd')
  const prisma = t.hub.twin.prisma
  const odd: Array<{ attachments?: string; extra?: string | null }> = [
    { attachments: 'not json' }, { attachments: '' }, { attachments: '{"id":"5"}' }, { attachments: '"text"' }, { attachments: '5' }, { attachments: 'null' },
    { attachments: '[5,"x",null,[],{"id":7},{"id":null},{"id":{"a":1}},{"no":"id"}]' },
    { extra: 'not json' }, { extra: '5' }, { extra: '"text"' }, { extra: '[]' }, { extra: '{}' }, { extra: null },
    { extra: '{"message_snapshots":5}' }, { extra: '{"message_snapshots":"x"}' }, { extra: '{"message_snapshots":{"a\\"b":{"message":{"attachments":[{"id":"9"}]}}}}' },
    { extra: '{"message_snapshots":[5,"x",null,[],{},{"message":5},{"message":{"attachments":5}},{"message":{"attachments":{"k\\".x":{"id":"9"}}}},{"message":{"attachments":[5,"x",{"id":8},{"id":[1]}]}}]}' },
  ]
  for (const fields of odd) {
    const id = generateSnowflake()
    await prisma.message.create({ data: { id, channelId: room, authorId: t.config.ownerUserId, content: 'odd', ...fields } })
    expect(await indexed(id)).toEqual([])
    // Changed to something ordinary and back: the same.
    await prisma.message.update({ where: { id }, data: { attachments: '[{"id":"123"}]', extra: '{"message_snapshots":[{"message":{"attachments":[{"id":"456"},{"id":"456"}]}}]}' } })
    expect(await indexed(id)).toEqual(['123:0', '456:1'])
    await prisma.message.update({ where: { id }, data: { attachments: fields.attachments ?? '[]', extra: fields.extra ?? null } })
    expect(await indexed(id)).toEqual([])
    await prisma.message.delete({ where: { id } })
  }
})

test('messages from before the index are added in steps that continue after a restart; files load meanwhile', async () => {
  const room = await chat('index-earlier'), to = await chat('index-earlier-forwards')
  const file = await upload('earlier.txt')
  const source = await postFile(room, file)
  const forwarded: any = await (await forward(owner, to, room, source)).json()
  await deny(room, P.VIEW_CHANNEL)
  const prisma = t.hub.twin.prisma
  const base = BigInt(generateSnowflake())
  await prisma.message.createMany({ data: Array.from({ length: 5000 }, (_, i) => ({ id: String(base + BigInt(i + 1)), channelId: to, authorId: t.config.ownerUserId, content: `earlier ${i}` })) })
  const all = async () => (await sql<{ attachment_id: string; message_id: string; snapshot: number | bigint }>('SELECT attachment_id, message_id, snapshot FROM hub_message_files ORDER BY 1, 2, 3')).map((row) => `${row.attachment_id}:${row.message_id}:${Number(row.snapshot)}`)
  const complete = await all()
  expect(complete).toContain(`${file.id}:${forwarded.id}:1`)

  // A database from before the index: no rows, nothing reached.
  const restart = async () => {
    const cookies = [owner.cookie, member.cookie]
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, extensions: [] })
    await t.hub.start()
    owner = new TestDevice(t.hub); owner.cookie = cookies[0]!
    member = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin }); member.cookie = cookies[1]!
  }
  await t.hub.files.stop()
  await prisma.$executeRawUnsafe('DELETE FROM hub_message_files')
  await prisma.$executeRawUnsafe('DELETE FROM hub_message_files_state')
  const fill = vi.spyOn((await import('../src/message-files.ts')).MessageFiles.prototype, 'fill').mockResolvedValue()
  await restart()
  try {
    expect(t.hub.files.ready).toBe(false)
    // Not filled yet: the file is found by reading the messages, as before the index.
    expect(await load(file)).toBe(200)
    expect(await t.hub.files.fillStep(1000)).toBe(false)
    expect(await t.hub.files.fillStep(1000)).toBe(false)
    const reached = Number((await sql<{ value: string }>("SELECT value FROM hub_message_files_state WHERE key = 'filled'"))[0]!.value)
    expect(reached).toBeGreaterThan(0)
    // A message written and one deleted while the fill is under way are both right at the end.
    const during = await upload('during.txt')
    const late = await postFile(to, during)
    await owner.fetch(`/client/channels/${room}/messages/${source}`, { method: 'DELETE' })
    await restart()
    expect(t.hub.files.ready).toBe(false)
    expect(Number((await sql<{ value: string }>("SELECT value FROM hub_message_files_state WHERE key = 'filled'"))[0]!.value)).toBe(reached)
    let steps = 0
    while (!(await t.hub.files.fillStep(1000))) steps++
    expect(steps).toBeGreaterThan(2)
    expect(t.hub.files.ready).toBe(true)
    expect(await all()).toEqual([...complete.filter((row) => !row.includes(`:${source}:`)), `${during.id}:${late}:0`].sort())
    // Run again from nothing over a full index: nothing is added twice.
    await t.hub.twin.prisma.$executeRawUnsafe('DELETE FROM hub_message_files_state')
    await restart()
    while (!(await t.hub.files.fillStep(1000))) steps++
    expect(await all()).toEqual([...complete.filter((row) => !row.includes(`:${source}:`)), `${during.id}:${late}:0`].sort())
    // The forward kept its file though its source is gone, found through the index.
    expect(await load(file)).toBe(200)
  } finally {
    fill.mockRestore()
  }
}, 120_000)
