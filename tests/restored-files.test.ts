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
