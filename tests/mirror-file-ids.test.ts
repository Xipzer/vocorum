// A file's id says who may load it: whoever reads a message that holds the file. A mirrored message names its files with
// the ids its sender gave, so such an id counts only once the hub itself has stored that file for that message.
import { Readable } from 'node:stream'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub } from './helpers.ts'

type File = { id: string; filename: string; url: string; size?: number; missing?: boolean }
let t: Awaited<ReturnType<typeof startTestHub>>
let guest: string, room: string, n = 0
const SECRET = 'words of the other server'
const next = () => String((BigInt(Date.UTC(2026, 10, 3, 11, 0, ++n)) - 1420070400000n) << 22n)
const cdn = (id: string, filename = 'plan.txt') => ({ id, filename, size: 5, content_type: 'text/plain', url: `https://cdn.discordapp.com/attachments/1/${id}/${filename}?ex=1`, proxy_url: '' })
const said = (more: object = {}) => ({ id: next(), channel_id: room, author: { id: '910000000000000009', username: 'someone' }, content: 'here', timestamp: new Date().toISOString(), ...more })
const files = async (id: string) => JSON.parse((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).attachments) as File[]
const load = (id: string, name = 'plan.txt') => fetch(`${t.hub.localUrl}/attachments/${id}/${name}`, { headers: { authorization: `Bot ${guest}` } })
const upload = (message: string, file: string, data: string) => t.hub.mirror.handleAdmin(Object.assign(Readable.from([Buffer.from(data)]), { method: 'POST', headers: {} }) as never, `/admin/mirror/attachments/${message}/${file}`)
let theirs: string

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const garden = await t.hub.store.addGuild('Garden')
  const minted = await t.hub.store.addBot('guest')
  await t.hub.store.setBotGuilds('guest', [garden.id])
  await t.hub.reload()
  guest = `${minted.clientId}:${minted.secret}`
  room = (await t.hub.twin.prisma.channel.create({ data: { id: next(), guildId: garden.id, name: 'room', type: 0 } })).id
  t.hub.mirror.download = async () => null
}, 55_000)
afterAll(() => t?.cleanup())
const stored = async () => {
  theirs = next()
  await t.hub.attachments.save({ id: theirs, filename: 'plan.txt', contentType: 'text/plain', data: Buffer.from(SECRET), uploadedBy: 'mirror' })
  return theirs
}

const ways: Record<string, (file: object) => Promise<string>> = {
  'live': async (file) => (await t.hub.mirror.message('guest', said({ attachments: [file] })) as { id: string }).id,
  'live edit': async (file) => {
    const m = said()
    await t.hub.mirror.message('guest', m)
    await t.hub.mirror.message('guest', { ...m, content: 'changed', edited_timestamp: new Date().toISOString(), attachments: [file as never] })
    return m.id
  },
  'import': async (file) => { const m = said({ attachments: [file] }); await t.hub.mirror.bulk([m]); return m.id },
  'import of an edit': async (file) => {
    const m = said()
    await t.hub.mirror.bulk([m])
    await t.hub.mirror.bulk([{ ...m, content: 'changed', edited_timestamp: new Date().toISOString(), attachments: [file as never] }])
    return m.id
  },
  'voice note': async (file) => (await t.hub.mirror.message('guest', said({ flags: 8192, attachments: [{ ...file, content_type: 'audio/ogg' }] })) as { id: string }).id,
}
for (const [way, send] of Object.entries(ways)) {
  test(`${way}: a file that was not fetched gives nothing the hub has under its id`, async () => {
    const id = await stored()
    const message = await send(cdn(id))
    expect((await files(message)).map((f) => f.filename)).toEqual(['plan.txt'])
    expect((await load(id)).status).toBe(404)
  })
  test(`${way}: an address of the hub's own is no copy either`, async () => {
    const id = await stored()
    const message = await send({ ...cdn(id), url: `${t.hub.localUrl}/attachments/${id}/plan.txt`, missing: false })
    expect(await files(message)).toMatchObject([{ filename: 'plan.txt', url: '', missing: true }])
    expect((await load(id)).status).toBe(404)
  })
}

test('a later fetch puts the file beside the one that has its id, and never over it', async () => {
  const id = await stored(), m = said({ attachments: [cdn(id)] })
  await t.hub.mirror.bulk([m])
  expect((await t.hub.mirror.filesLeft(room)).files).toContainEqual(expect.objectContaining({ message_id: m.id, id }))
  await upload(m.id, id, 'guest')
  const [file] = await files(m.id)
  expect(file!.id).not.toBe(id)
  expect(await (await load(file!.id)).text()).toBe('guest')
  expect((await load(id)).status).toBe(404)
  expect(await t.hub.store.getAttachment(id)).toMatchObject({ size: SECRET.length })
  // The same message again, edited: it keeps its copy and asks for nothing.
  await t.hub.mirror.bulk([{ ...m, content: 'edited', edited_timestamp: new Date().toISOString() }])
  await t.hub.mirror.message('guest', { ...m, content: 'edited twice', edited_timestamp: new Date(Date.now() + 5000).toISOString() })
  expect(await files(m.id)).toEqual([file])
})

test('an ordinary file fetched later keeps its own id and can be read', async () => {
  const m = said({ attachments: [cdn(next())] })
  await t.hub.mirror.bulk([m])
  const [before] = await files(m.id)
  expect(before).toMatchObject({ url: expect.stringContaining('cdn.discordapp.com') })
  await upload(m.id, before!.id, 'guest')
  expect((await files(m.id))[0]!.id).toBe(before!.id)
  expect(await (await load(before!.id)).text()).toBe('guest')
})

test("a file that was not fetched does not show the colours of the hub's file under its id, nor does one in a forward", async () => {
  const id = await stored(), device = await pairedDevice(t.hub), own = next()
  await t.hub.store.setTint(id, 'VEhFSVJT')
  const forward = (url: string) => said({ message_reference: { type: 1, message_id: '1', channel_id: '1' }, message_snapshots: [{ message: { content: 'x', attachments: [{ ...cdn(id), url }] } }] })
  await t.hub.mirror.bulk([said({ attachments: [cdn(id)] }), forward(cdn(id).url), forward(`${t.hub.localUrl}/attachments/${id}/plan.txt`), said({ id: own, attachments: [cdn(own)] })])
  await upload(own, own, 'guest')
  await t.hub.store.setTint(own, 'T1VSUw==')
  const seen = await (await device.fetch(`/client/channels/${room}/messages?limit=50`)).text()
  expect(seen).toContain('T1VSUw==')
  expect(seen).not.toContain('VEhFSVJT')
})
