import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { expect, test } from 'vitest'
import { AttachmentStore } from '../src/attachments.ts'
import { Mirror } from '../src/mirror.ts'

// The existing import path, with a synthetic row and a temporary attachment
// directory. Nothing contacts Discord or starts a listener.
for (const short of [false, true]) test(`an explicitly supplied ${short ? 'short' : 'whole'} historical original keeps its identity`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-original-'))
  const data = Buffer.from([0, 255, 11, 13, 0, 25])
  const lost = { id: '42', filename: 'same.bin', description: 'Original caption', size: data.length, missing: true, url: '', proxy_url: '' }
  const other = { ...lost, id: '43', description: 'Other caption' }
  const row = { id: '41', channelId: '40', flags: 0, components: '[]', attachments: JSON.stringify([other, lost]) }
  const saved: unknown[] = [], changes: string[] = []
  const attachments = new AttachmentStore(dir, 'fixture', { addAttachment: async (info: unknown) => saved.push(info) } as never, () => 'https://fixture.invalid')
  const message = { findUnique: async () => row, update: async ({ data }: { data: object }) => Object.assign(row, data) }
  const mirror = new Mirror({ store: { getAttachment: async () => null }, twin: { prisma: { message } }, attachments, events: { importedHistory: (id: string) => changes.push(id) } } as never)
  mirror.download = async () => { throw new Error('Unexpected retrieval') }
  try {
    const stream = Object.assign(Readable.from([short ? data.subarray(1) : data]), { method: 'POST' })
    const write = mirror.handleAdmin(stream as never, '/admin/mirror/attachments/41/42')
    if (short) {
      await expect(write).rejects.toThrow(/incomplete|size|bytes/i)
      expect(saved).toEqual([])
      expect(changes).toEqual([])
      expect(JSON.parse(row.attachments)).toEqual([other, lost])
      expect(fs.existsSync(path.join(dir, lost.id, lost.filename))).toBe(false)
    } else {
      await write
      const [first, restored] = JSON.parse(row.attachments)
      expect(first).toEqual(other)
      expect(restored).toMatchObject({ id: lost.id, filename: lost.filename, description: lost.description, size: data.length })
      expect(new URL(restored.url).pathname).toBe('/attachments/42/same.bin')
      expect(restored.proxy_url).toBe(restored.url)
      expect(fs.readFileSync(path.join(dir, lost.id, lost.filename))).toEqual(data)
      expect(saved).toHaveLength(1)
      expect(changes).toEqual([row.channelId])
      expect(restored.missing).toBeFalsy()
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// Discord names the webp it makes of a picture in the message (its type and size), and hands out the picture itself.
// Measured 22 December 2026: of 800 files left, 62 were larger than their message says, some of the same type.
for (const [says, comes, size, takes] of [
  ['image/webp', 'image/png', 12, true],
  ['image/webp', 'image/png', 3, true],
  ['image/jpeg', 'image/jpeg', 12, true],
  ['image/png', 'image/png', 3, false],
  ['image/png', 'image/webp', 3, false],
  ['image/webp', 'image/webp', 3, false],
  ['image/png', undefined, 12, false],
  ['image/webp', 'text/html', 12, false],
  ['text/plain', 'image/png', 12, false],
] as const) test(`a file said to be ${says} of 6 bytes that comes as ${comes ?? 'nothing named'} of ${size} is ${takes ? 'kept as it comes' : 'refused'}`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-original-'))
  const row = { id: '41', channelId: '40', flags: 0, components: '[]', attachments: JSON.stringify([{ id: '42', filename: 'picture.png', content_type: says, size: 6, url: '', proxy_url: '' }]) }
  const attachments = new AttachmentStore(dir, 'fixture', { addAttachment: async () => {} } as never, () => 'https://fixture.invalid')
  const message = { findUnique: async () => row, update: async ({ data }: { data: object }) => Object.assign(row, data) }
  const mirror = new Mirror({ store: { getAttachment: async () => null }, twin: { prisma: { message } }, attachments, events: { importedHistory: () => {} } } as never)
  try {
    const stream = Object.assign(Readable.from([Buffer.alloc(size, 1)]), { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(comes && { 'x-file-type': comes }) } })
    const write = mirror.handleAdmin(stream as never, '/admin/mirror/attachments/41/42')
    if (!takes) await expect(write).rejects.toMatchObject({ status: 422 })
    else {
      await write
      expect(JSON.parse(row.attachments)[0]).toMatchObject({ content_type: comes, size })
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
