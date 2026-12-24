// A file is on the disk before anything says it is stored. Once, a 10 MB voice note arrived
// whole, its row and message were written, and the machine went down seconds later with the bytes
// still in memory: an empty file under a message that claimed 10 MB, and the sender's copy already let go.

import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AttachmentStore } from '../src/attachments.ts'
import type { AttachmentRow, HubStore } from '../src/store.ts'

let root: string
let events: string[]
let rows: AttachmentRow[]
let store: AttachmentStore

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-durable-'))
  events = []
  rows = []
  const hubStore = { addAttachment: async (row: AttachmentRow) => { events.push('row'); rows.push(row) } } as unknown as HubStore
  store = new AttachmentStore(path.join(root, 'attachments'), 'k'.repeat(32), hubStore, () => 'http://hub')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

// Every fsync, by what it was called on, in order, with the renames and the row between them.
function watchDisk() {
  const dir = path.join(root, 'attachments')
  const name = (target: string) => (target === dir ? 'root' : path.dirname(target) === path.join(dir, '.incoming') ? 'temp' : path.dirname(target) === dir ? 'folder' : 'other')
  const open = fs.promises.open.bind(fs.promises)
  vi.spyOn(fs.promises, 'open').mockImplementation(async (target, ...rest) => {
    const handle = await open(target, ...rest)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => { await sync(); events.push(`sync ${name(String(target))}`) }
    return handle
  })
  const rename = fs.promises.rename.bind(fs.promises)
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => { await rename(from, to); events.push('rename') })
}

const ORDER = ['sync temp', 'rename', 'sync folder', 'sync root', 'row']

test('a file given whole (a voice note): bytes, name and folder are on the disk before its row', async () => {
  watchDisk()
  const data = Buffer.alloc(300_000, 7)
  const saved = await store.save({ id: '1001', filename: 'voice-message.ogg', contentType: 'audio/ogg', data, uploadedBy: 'device:a' })
  expect(events).toEqual(ORDER)
  expect(saved.size).toBe(data.length)
  expect(fs.readFileSync(path.join(root, 'attachments/1001/voice-message.ogg')).equals(data)).toBe(true)
  expect(fs.readdirSync(path.join(root, 'attachments/.incoming'))).toEqual([])
})

test('a streamed upload: the same order, and its size is the bytes that came', async () => {
  watchDisk()
  const parts = [Buffer.alloc(70_000, 1), Buffer.alloc(70_000, 2), Buffer.alloc(11, 3)]
  const saved = await store.saveStream(Readable.from(parts), { id: '1002', filename: 'clip.bin', contentType: 'application/octet-stream', uploadedBy: 'device:a' })
  expect(events).toEqual(ORDER)
  expect(saved.size).toBe(140_011)
  expect(fs.statSync(path.join(root, 'attachments/1002/clip.bin')).size).toBe(140_011)
})

test('fewer bytes on the disk than came: no row, no file, nothing left behind', async () => {
  const stat = fs.promises.stat.bind(fs.promises)
  vi.spyOn(fs.promises, 'stat').mockImplementation(async (target, ...rest) => {
    const found = await stat(target, ...(rest as []))
    if (String(target).includes(`${path.sep}.incoming${path.sep}`)) Object.defineProperty(found, 'size', { value: 0 })
    return found
  })
  await expect(store.save({ id: '1003', filename: 'voice-message.ogg', contentType: 'audio/ogg', data: Buffer.alloc(5000, 1), uploadedBy: 'device:a' })).rejects.toThrow('did not reach the disk whole (0 of 5000 bytes)')
  await expect(store.saveStream(Readable.from([Buffer.alloc(5000, 1)]), { id: '1004', filename: 'a.bin', contentType: 'application/octet-stream', uploadedBy: 'device:a' })).rejects.toThrow('did not reach the disk whole')
  expect(rows).toEqual([])
  expect(fs.readdirSync(path.join(root, 'attachments'))).toEqual(['.incoming'])
  expect(fs.readdirSync(path.join(root, 'attachments/.incoming'))).toEqual([])
})

test('the disk refuses the sync: the upload fails, so the sender keeps the file', async () => {
  const open = fs.promises.open.bind(fs.promises)
  vi.spyOn(fs.promises, 'open').mockImplementation(async (target, ...rest) => {
    const handle = await open(target, ...rest)
    handle.sync = async () => { throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' }) }
    return handle
  })
  await expect(store.save({ id: '1005', filename: 'voice-message.ogg', contentType: 'audio/ogg', data: Buffer.alloc(5000, 1), uploadedBy: 'device:a' })).rejects.toThrow('EIO')
  expect(rows).toEqual([])
  expect(fs.existsSync(path.join(root, 'attachments/1005'))).toBe(false)
})

test('Windows opens a folder and refuses to flush it: the upload is stored, and its bytes are still flushed', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const open = fs.promises.open.bind(fs.promises)
  vi.spyOn(fs.promises, 'open').mockImplementation(async (target, ...rest) => {
    const handle = await open(target, ...rest)
    const folder = (await handle.stat()).isDirectory()
    handle.sync = async () => { if (folder) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' }); events.push('file') }
    return handle
  })
  await store.save({ id: '1007', filename: 'a.bin', contentType: 'application/octet-stream', data: Buffer.alloc(5000, 1), uploadedBy: 'device:a' })
  expect(events).toEqual(['file', 'row'])
})

test('a request cut off before its declared length: nothing is kept and there is no row', async () => {
  let outcome: Promise<unknown> | undefined
  const server = http.createServer((req, res) => {
    outcome = store.saveStream(req, { id: '1006', filename: 'a.bin', contentType: 'application/octet-stream', uploadedBy: 'device:a' }).then(
      () => 'stored',
      (error: Error) => error,
    )
    void outcome.then(() => res.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address() as net.AddressInfo
    const socket = net.connect(port, '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.write(`POST /upload HTTP/1.1\r\nHost: hub\r\nContent-Type: application/octet-stream\r\nContent-Length: 100000\r\n\r\n`)
    socket.write(Buffer.alloc(4000, 9))
    await new Promise((resolve) => setTimeout(resolve, 100))
    socket.destroy()
    await vi.waitFor(() => expect(outcome).toBeDefined())
    expect(await outcome).toBeInstanceOf(Error)
    expect(rows).toEqual([])
    expect(fs.existsSync(path.join(root, 'attachments/1006'))).toBe(false)
    expect(fs.readdirSync(path.join(root, 'attachments/.incoming'))).toEqual([])
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

// The rest of the rule (docs/never-lost.md), on a running hub: a message carries only a whole file,
// and a file that is not whole is not served.
import { afterAll, beforeAll } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
})
afterAll(async () => {
  await t?.cleanup()
})

test('a message naming a file that is not whole on the hub is refused with file-gone and nothing is posted; whole, it posts', async () => {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'notes' } })).id as string
  const form = new FormData()
  form.append('file', new Blob([Buffer.alloc(9000, 5)], { type: 'audio/ogg' }), 'voice-message.ogg')
  const file = await owner.json<{ id: string; filename: string; size: number; url: string }>('/client/uploads', { method: 'POST', body: form })
  const onDisk = path.join(t.paths.attachments, file.id, file.filename)
  expect(fs.statSync(onDisk).size).toBe(file.size)
  // What a machine going down left behind: the row and its size, and an empty file.
  const bytes = fs.readFileSync(onDisk)
  fs.writeFileSync(onDisk, '')
  const send = () => owner.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: '', attachmentIds: [file.id], voice: true } })
  const refused = await send()
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ reason: 'file-gone' })
  expect((await owner.json(`/client/channels/${channel}/messages`)).messages.length).toBe(0)
  expect((await owner.fetch(file.url.split('?')[0]!)).status).toBe(404)
  // A file the hub never had a row for: the same reason, so the app uploads its copy again.
  const unknown = await owner.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: '', attachmentIds: ['1'] } })
  expect(unknown.status).toBe(400)
  expect(await unknown.json()).toMatchObject({ reason: 'file-gone' })
  fs.writeFileSync(onDisk, bytes)
  expect((await send()).status).toBe(200)
  const served = await owner.fetch(file.url.split('?')[0]!)
  expect(served.status).toBe(200)
  expect((await served.arrayBuffer()).byteLength).toBe(file.size)
})

test('a send refused with file-gone does not use up its nonce: the resend under the same nonce posts once, and again returns that message', async () => {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'resend' } })).id as string
  const upload = async () => {
    const form = new FormData()
    form.append('file', new Blob([Buffer.alloc(7000, 3)], { type: 'audio/ogg' }), 'voice-message.ogg')
    return owner.json<{ id: string; filename: string }>('/client/uploads', { method: 'POST', body: form })
  }
  const send = (attachment: string) => owner.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: '', attachmentIds: [attachment], voice: true, nonce: 'note-1', enforce_nonce: true } })
  const first = await upload()
  fs.writeFileSync(path.join(t.paths.attachments, first.id, first.filename), '')
  const refused = await send(first.id)
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ reason: 'file-gone' })
  // The app's copy goes up again and the same nonce is sent again.
  const second = await upload()
  const posted = await send(second.id)
  expect(posted.status).toBe(200)
  const message = (await posted.json()) as { id: string; attachments: Array<{ id: string }> }
  expect(message.attachments.map((a) => a.id)).toEqual([second.id])
  // A lost answer: the same send once more is that message, not a second one.
  const again = await send(second.id)
  expect(again.status).toBe(200)
  expect(((await again.json()) as { id: string }).id).toBe(message.id)
  expect((await owner.json(`/client/channels/${channel}/messages`)).messages.length).toBe(1)
})
