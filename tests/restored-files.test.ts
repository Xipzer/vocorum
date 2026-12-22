// A copy, found elsewhere, of a file Discord lost: put in and marked, and taken out again as if it had never been there.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub() }, 60_000)
afterAll(async () => t?.cleanup())

test('a restored file is served and marked, only where one was lost, and undone to the letter', async () => {
  const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: 'red' } }).jpeg().toBuffer()
  const [server, room, id, lost, here, waits] = ['11', '12', '13', '14', '15', '16'].map((n) => `12345678901234${n}`) as [string, string, string, string, string, string]
  const admin = (route: string, body: string | Buffer, type = 'application/json') => fetch(`${t.hub.localUrl}/admin/mirror/${route}`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/octet-stream', 'x-file-type': type }, body: body as never })
  await admin('guild', JSON.stringify({ id: server, name: 'Room' }))
  await admin('channels', JSON.stringify([{ id: room, guild_id: server, type: 0, name: 'room', position: 0 }]))
  const file = (fileId: string) => ({ id: fileId, filename: 'image.png', content_type: 'image/png', size: 9999, url: '', proxy_url: '', width: 120, height: 80 })
  const before = JSON.stringify([{ ...file(lost), missing: true, gone: true }, { ...file(here), url: 'http://x/attachments/1/image.png' }, { ...file(waits), missing: true }])
  await admin('messages', JSON.stringify([{ id, channel_id: room, author: { id: '1234567890123490', username: 'bot', bot: true }, content: 'look', timestamp: new Date(1_500_000_000_000).toISOString(), type: 0, attachments: [] }]))
  const { message } = t.hub.twin.prisma
  await message.update({ where: { id }, data: { attachments: before } })
  const now = async () => (await message.findUniqueOrThrow({ where: { id } })).attachments
  for (const [fileId, status] of [[here, 409], [waits, 409], ['99', 404]] as const) expect((await admin(`restored/${id}/${fileId}`, jpeg, 'image/jpeg')).status).toBe(status)
  expect((await admin(`restored/${id}/${lost}/undo`, '')).status).toBe(409)
  expect(await now()).toBe(before)

  expect((await admin(`restored/${id}/${lost}`, jpeg, 'image/jpeg')).status).toBe(200)
  const [put] = JSON.parse(await now())
  expect(put).toMatchObject({ size: jpeg.length, content_type: 'image/jpeg', width: 120, height: 80, restored: { size: 9999, content_type: 'image/png' } })
  expect(put).not.toHaveProperty('gone')
  expect(put).not.toHaveProperty('missing')
  const disk = path.join(t.paths.attachments, lost, 'image.png')
  expect(fs.readFileSync(disk)).toEqual(jpeg)
  const got = await fetch(new URL(put.url, t.hub.localUrl))
  expect([got.status, got.headers.get('content-type'), (await got.arrayBuffer()).byteLength]).toEqual([200, 'image/jpeg', jpeg.length])
  // A second time it is there already.
  expect((await admin(`restored/${id}/${lost}`, jpeg, 'image/jpeg')).status).toBe(409)

  expect((await admin(`restored/${id}/${lost}/undo`, '')).status).toBe(200)
  expect(await now()).toBe(before)
  expect([fs.existsSync(path.dirname(disk)), await t.hub.store.getAttachment(lost)]).toEqual([false, null])
}, 60_000)

// Another message with one lost file, for the cases below.
async function lostIn(id: string, fileId: string) {
  const admin = (route: string, body: string | Buffer, type = 'application/json') => fetch(`${t.hub.localUrl}/admin/mirror/${route}`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/octet-stream', 'x-file-type': type }, body: body as never })
  const server = '22345678901234567', channel_id = '22345678901234568'
  await admin('guild', JSON.stringify({ id: server, name: 'Room' }))
  await admin('channels', JSON.stringify([{ id: channel_id, guild_id: server, type: 0, name: 'room', position: 0 }]))
  const file = { id: fileId, filename: 'notes.pdf', content_type: 'application/pdf', size: 8, url: `https://cdn.discordapp.com/attachments/1/${fileId}/notes.pdf`, proxy_url: '' }
  const source = { id, channel_id, author: { id: '1234567890123490', username: 'bot', bot: true }, content: 'look', timestamp: new Date(1_500_000_000_000).toISOString(), type: 0, attachments: [file] }
  await admin('messages', JSON.stringify([source]))
  expect((await admin(`attachments/${id}/${fileId}/missing`, '{}')).status).toBe(200)
  const files = async () => JSON.parse((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).attachments)
  return { admin, source, files, before: await files() }
}

test('the undo takes only the restored copy: never the file itself, when that came after all', async () => {
  const id = '22345678901234601', fileId = '22345678901234602'
  const { admin, files, before } = await lostIn(id, fileId)
  expect((await admin(`restored/${id}/${fileId}`, Buffer.from('copy'), 'application/pdf')).status).toBe(200)
  // Discord is asked again and has it no more: the copy stays.
  expect((await admin(`attachments/${id}/${fileId}/missing`, '{}')).status).toBe(200)
  expect((await files())[0]).toMatchObject({ size: 4, restored: { size: 8 } })
  // The file itself, of the size that Discord named.
  expect((await admin(`attachments/${id}/${fileId}`, Buffer.from('original'))).status).toBe(200)
  expect((await files())[0]).toMatchObject({ size: 8 })
  expect((await files())[0]).not.toHaveProperty('restored')
  expect((await admin(`restored/${id}/${fileId}/undo`, '')).status).toBe(409)
  expect(await t.hub.store.getAttachment(fileId)).toMatchObject({ size: 8, uploadedBy: 'mirror' })
  // Marked lost though the hub has it: nothing is written over it.
  await t.hub.twin.prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(before) } })
  expect((await admin(`restored/${id}/${fileId}`, Buffer.from('copy'), 'application/pdf')).status).toBe(409)
  expect(fs.readFileSync(path.join(t.paths.attachments, fileId, 'notes.pdf'), 'utf8')).toBe('original')
}, 60_000)

test('an import that read the message before the file was put back does not lose it', async () => {
  const id = '22345678901234701', fileId = '22345678901234702'
  const { admin, source, files } = await lostIn(id, fileId)
  // The import has read what it will change and writes next; here the file is put back between the two.
  const mirror = t.hub.mirror as unknown as { user: (...a: unknown[]) => Promise<string> }, user = mirror.user
  let put = 0
  mirror.user = async function (...a) {
    if (!put) put = (await admin(`restored/${id}/${fileId}`, Buffer.from('copy'), 'application/pdf')).status
    return user.apply(this, a)
  }
  try { expect((await admin('messages', JSON.stringify([{ ...source, content: 'look again', edited_timestamp: new Date(1_500_000_100_000).toISOString() }]))).status).toBe(200) } finally { mirror.user = user }
  expect(put).toBe(200)
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).content).toBe('look again')
  expect((await files())[0]).toMatchObject({ size: 4, restored: { size: 8 } })
}, 60_000)
