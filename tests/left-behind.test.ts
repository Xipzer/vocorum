// He sent with no line and put the phone away: iOS brings all of it in one request (src/left-behind.ts), once or many times.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice, general = ''
const picture = crypto.randomBytes(400_000), second = crypto.randomBytes(90_000)
const file = (key: string, bytes: Buffer) => ({ key, size: bytes.length, filename: `${key}.jpg`, type: 'image/jpeg' })
const message = (nonce: string, content: string, rest = {}, channel_id = general) => ({ channel_id, content, nonce, enforce_nonce: true, ...rest })
const body = (head: object, ...bytes: Buffer[]) => {
  const json = Buffer.from(JSON.stringify(head)), length = Buffer.alloc(4)
  length.writeUInt32BE(json.length)
  return Buffer.concat([length, json, ...bytes])
}
const bring = async (what: Buffer | ReadableStream) => {
  const res = await phone.fetch('/client/left-behind', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: what instanceof Buffer ? new Uint8Array(what) : what, duplex: 'half' } as RequestInit)
  return { status: res.status, ...(await res.json() as { messages?: Array<{ nonce: string; error?: string }>; error?: string }) }
}
const sent = async (...contents: string[]) => (await t.hub.twin.prisma.message.findMany({ where: { content: { in: contents } }, orderBy: { id: 'asc' } })).map((m) => ({ content: m.content, files: (JSON.parse(m.attachments) as Array<{ filename: string; size: number }>).map((a) => a.filename) }))
const waits = async () => (await phone.json('/client/messages/when-uploaded')).waiting as Array<{ uploads: Array<{ have: number }> }>
const begun = async (f: ReturnType<typeof file>) => (await (await phone.fetch(`/client/uploads/parts?key=${f.key}&size=${f.size}`, { method: 'POST', headers: { 'content-type': f.type, 'x-filename': f.filename } })).json()) as { id: string; have: number }

beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { type: number }) => c.type === 0).id
})
afterAll(async () => void (await t?.cleanup()))

test('words, two pictures with words and words again are there in his order, and the same request once more adds nothing', async () => {
  const all = body({
    messages: [message('l-1', 'one'), message('l-2', 'two', { attachmentIds: ['named:left-one-1', 'named:left-one-2'], descriptions: { 'named:left-one-2': 'a boat' } }), message('l-3', 'three')],
    files: [file('left-one-1', picture), file('left-one-2', second)],
  }, picture, second)
  expect(await bring(all)).toEqual({ status: 200, messages: [{ nonce: 'l-1' }, { nonce: 'l-2' }, { nonce: 'l-3' }] })
  await waitFor(async () => (await sent('one', 'two', 'three')).length === 3)
  const there = [{ content: 'one', files: [] }, { content: 'two', files: ['left-one-1.jpg', 'left-one-2.jpg'] }, { content: 'three', files: [] }]
  expect(await sent('one', 'two', 'three')).toEqual(there)
  expect((await bring(all)).status).toBe(200)
  await new Promise((r) => setTimeout(r, 300))
  expect(await sent('one', 'two', 'three')).toEqual(there)
  const row = await t.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'two' } })
  expect((JSON.parse(row.attachments) as Array<{ description?: string }>)[1]!.description).toBe('a boat')
})

test('cut in the middle: what came stays, the message waits, and the page goes on from there', async () => {
  const f = file('left-cut-1', picture), all = body({ messages: [message('c-1', 'cut', { attachmentIds: ['named:left-cut-1'] })], files: [f] }, picture)
  await bring(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(all.subarray(0, all.length - 100_000))) },
    async pull(c) { await waitFor(async () => ((await waits())[0]?.uploads[0]?.have ?? 0) > 0); c.error(new Error('no line')) },
  })).catch(() => {})
  const { id, have } = await begun(f)
  expect(have).toBeGreaterThan(0)
  expect(have).toBeLessThan(picture.length)
  expect(await sent('cut')).toEqual([])
  await phone.fetch(`/client/uploads/parts/${id}?at=${have}`, { method: 'PUT', body: new Uint8Array(picture.subarray(have)) })
  await waitFor(async () => (await sent('cut')).length === 1)
  expect(await sent('cut')).toEqual([{ content: 'cut', files: ['left-cut-1.jpg'] }])
})

test('the page brought one of the files already: what is behind it in the request still counts', async () => {
  const f = file('left-had-1', picture), { id } = await begun(f)
  await phone.fetch(`/client/uploads/parts/${id}?at=0`, { method: 'PUT', body: new Uint8Array(picture) })
  await phone.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })
  await bring(body({ messages: [message('h-1', 'had', { attachmentIds: ['named:left-had-1'] }), message('h-2', 'behind', { attachmentIds: ['named:left-had-2'] })], files: [f, file('left-had-2', second)] }, picture, second))
  await waitFor(async () => (await sent('had', 'behind')).length === 2)
  expect((await sent('had', 'behind')).map((m) => m.files.length)).toEqual([1, 1])
})

test('a photo the phone sends by itself: its message comes first and waits for it by the name the page has for it; so do words behind it', async () => {
  const said = await bring(body({ messages: [message('n-1', 'photo', { attachmentIds: ['named:page-name-1'], descriptions: { 'named:page-name-1': 'a tree' } }), message('n-2', 'words behind it')], files: [] }))
  expect(said.messages).toEqual([{ nonce: 'n-1' }, { nonce: 'n-2' }])
  await new Promise((r) => setTimeout(r, 200))
  expect(await sent('photo', 'words behind it')).toEqual([])
  const { id } = await (await phone.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': 'tree.jpg', 'x-upload-key': 'sha256-of-the-photo', 'x-upload-named': 'page-name-1', 'x-size': String(second.length) } })).json() as { id: string }
  await phone.fetch(`/client/uploads/parts/${id}?at=0`, { method: 'PUT', body: new Uint8Array(second) })
  await waitFor(async () => (await sent('photo', 'words behind it')).length === 2)
  expect(await sent('photo', 'words behind it')).toEqual([{ content: 'photo', files: ['tree.jpg'] }, { content: 'words behind it', files: [] }])
  const row = await t.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'photo' } })
  expect((JSON.parse(row.attachments) as Array<{ description?: string }>)[0]!.description).toBe('a tree')
  // Of another device it is not that photo.
  const other = await pairedDevice(t.hub)
  await phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', json: message('n-3', 'not yours', { attachmentIds: ['named:page-name-2'] }) } as RequestInit)
  await other.fetch('/client/uploads/parts?key=page-name-2&size=3', { method: 'POST', headers: { 'content-type': 'image/png' } }).then(async (r) => other.fetch(`/client/uploads/parts/${(await r.json() as { id: string }).id}?at=0`, { method: 'PUT', body: new Uint8Array([1, 2, 3]) }))
  await new Promise((r) => setTimeout(r, 200))
  expect(await sent('not yours')).toEqual([])
})

test('a file the hub refuses holds nothing back', async () => {
  const said = await bring(body({ messages: [message('f-1', 'words')], files: [{ ...file('left-bad-1', second), key: 'no' }, file('left-good-1', second)] }, second, second))
  expect(said).toEqual({ status: 200, messages: [{ nonce: 'f-1' }], files: [{ key: 'no', error: expect.any(String) }] })
  expect(await begun(file('left-good-1', second))).toMatchObject({ have: second.length })
})

test('one that is refused is told and holds nothing back; what he took back does not come', async () => {
  await phone.fetch(`/client/channels/${general}/messages/when-uploaded/t-1`, { method: 'DELETE' })
  const said = await bring(body({ messages: [message('r-1', 'nowhere', {}, '1'), message('t-1', 'taken back'), message('r-2', 'after it')], files: [] }))
  expect(said.messages).toEqual([{ nonce: 'r-1', error: expect.any(String) }, { nonce: 't-1', error: expect.any(String) }, { nonce: 'r-2' }])
  await waitFor(async () => (await sent('after it')).length === 1)
  expect(await sent('nowhere', 'taken back')).toEqual([])
})

test('what is not such a request is refused, and says so', async () => {
  for (const [what, words] of [[Buffer.from('ab'), 'too early'], [Buffer.from([255, 255, 255, 255, 1]), 'too long'], [Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from('{}')]), 'required'], [body({ messages: [message('b-1', 'short', { attachmentIds: ['named:left-short'] })], files: [file('left-short', second)] }, second.subarray(0, 100)), 'too early']] as const) {
    const said = await bring(what)
    expect([said.status, said.error]).toEqual([400, expect.stringContaining(words)])
  }
  const stranger = await fetch(`${t.origin()}/client/left-behind`, { method: 'POST' })
  expect([401, 403]).toContain(stranger.status)
})

test('a file of a length that is none is refused at once, and what a note says of itself is what a note can say', async () => {
  for (const size of [1.5, -1, 1e300]) {
    const said = await bring(body({ messages: [], files: [{ ...file('left-odd-1', second), size }] }, second))
    expect([said.status, said.error]).toEqual([400, expect.stringContaining('A file has no')])
  }
  const note = file('left-odd-2', second)
  expect((await bring(body({ messages: [], files: [{ ...note, type: 'audio/webm', voice: { durationSecs: 'long', waveform: ['x'], more: 1 } }] }, second))).status).toBe(200)
  const about = fs.readdirSync(t.hub.attachments.parts['dir']).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(t.hub.attachments.parts['dir'], f), 'utf8'))).find((a) => a.key === note.key)
  expect(about.voice).toEqual({ durationSecs: null, waveform: null })
})
