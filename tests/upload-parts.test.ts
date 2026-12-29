// An upload goes on where it stopped: a phone that is there for some seconds at a time gets its file over.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { backup } from '../src/backup.ts'
import { toOggOpus } from '../src/attachments.ts'
import { UploadParts } from '../src/upload-parts.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice, other: TestDevice
const file = crypto.randomBytes(3_000_000)
const parts = () => path.join(t.paths.attachments, '.incoming', 'parts')
const begin = (key: string, size = file.length, who = device, name = 'my photo.jpg') => who.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': encodeURIComponent(name), 'x-size': String(size), 'x-upload-key': key } })
const put = (id: string, at: number, bytes: Buffer, who = device) => who.fetch(`/client/uploads/parts/${id}?at=${at}`, { method: 'PUT', body: new Uint8Array(bytes) })
const done = (id: string, who = device) => who.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })
const of = async (answer: Promise<Response>) => { const res = await answer; return { status: res.status, ...(await res.json() as { id: string; have: number }) } }

// A part whose line is held open after `sent` bytes, as a phone leaves it.
async function hangs(id: string, at: number, sent: number) {
  const address = new URL(device.origin)
  const req = http.request({ host: address.hostname, port: address.port, method: 'PUT', path: `/client/uploads/parts/${id}?at=${at}`, headers: { 'tailscale-user-login': LOGIN, origin: device.origin, cookie: device.cookie!, 'content-length': file.length - at } })
  let ended = false
  req.on('error', () => undefined).on('close', () => (ended = true))
  req.write(file.subarray(at, at + sent))
  await waitFor(() => fs.existsSync(path.join(parts(), id)) && fs.statSync(path.join(parts(), id)).size === at + sent)
  return { cut: () => req.destroy(), ended: () => ended }
}

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  other = await pairedDevice(t.hub)
})
afterAll(async () => void (await t?.cleanup()))

test('what arrived of a part that was cut stays, also over a restart of the hub, and the file is whole at the end', async () => {
  const { id, have } = await of(begin('draft:photo-1'))
  expect(have).toBe(0)
  ;(await hangs(id, 0, 700_000)).cut()
  expect(await of(begin('draft:photo-1'))).toEqual({ status: 200, id, have: 700_000 })
  // Nothing of it is in memory only.
  Object.assign(t.hub.attachments, { parts: new UploadParts(parts(), t.hub.attachments) })
  expect(await of(put(id, 0, file.subarray(0, 100)))).toEqual({ status: 409, have: 700_000 })
  expect(await of(done(id))).toEqual({ status: 409, have: 700_000 })
  expect(await of(put(id, 700_000, file.subarray(700_000, 2_000_000)))).toEqual({ status: 200, have: 2_000_000 })
  expect((await put(id, 2_000_000, Buffer.concat([file.subarray(2_000_000), Buffer.from('x')]))).status).toBe(400)
  expect(await of(put(id, 2_000_000, file.subarray(2_000_000)))).toEqual({ status: 200, have: file.length })
  const [one, two] = await Promise.all([done(id), done(id)].map(async (answer) => (await answer).json() as Promise<{ id: string; url: string; size: number; filename: string; content_type: string }>))
  // The address is signed to the second, and the two answers can lie on either side of one.
  expect({ ...two!, url: one!.url }).toEqual(one)
  expect(one).toMatchObject({ size: file.length, filename: 'my photo.jpg', content_type: 'image/jpeg' })
  expect(Buffer.from(await (await device.fetch(one!.url)).arrayBuffer()).equals(file)).toBe(true)
  expect(await of(put(id, 2_000_000, file.subarray(2_000_000)))).toEqual({ status: 409, have: file.length })
})

test('a line that was left open is ended by the next one, which goes on after its last byte', async () => {
  const { id } = await of(begin('draft:photo-2'))
  const left = await hangs(id, 0, 500_000)
  expect(await of(begin('draft:photo-2'))).toEqual({ status: 200, id, have: 500_000 })
  await waitFor(left.ended)
  const again = await hangs(id, 500_000, 100_000)
  expect(await of(put(id, 600_000, file.subarray(600_000)))).toEqual({ status: 200, have: file.length })
  await waitFor(again.ended)
  expect((await done(id)).status).toBe(200)
})

test('only the device that began it goes on with it, and what is asked must make sense', async () => {
  const { id } = await of(begin('draft:photo-3'))
  for (const answer of [put(id, 0, file, other), done(id, other), other.fetch(`/client/uploads/parts/${id}`, { method: 'DELETE' }), put('../../hub.db', 0, file), done('f'.repeat(32))]) expect((await answer).status).toBe(404)
  expect((await of(begin('draft:photo-3', file.length, other))).id).not.toBe(id)
  expect((await begin('short')).status).toBe(400)
  expect((await begin('draft:photo-4', -1)).status).toBe(400)
  expect((await put(id, 0, file.subarray(0, 10))).status).toBe(200)
  expect((await device.fetch(`/client/uploads/parts/${id}`, { method: 'DELETE' })).status).toBe(204)
  expect((await done(id)).status).toBe(404)
  expect(fs.existsSync(path.join(parts(), id))).toBe(false)
})

test('the same file once more is a file of its own, there at once', async () => {
  const first = await of(begin('photo:sha-1'))
  await put(first.id, 0, file)
  const one = await of(done(first.id))
  expect(await of(begin('photo:sha-1'))).toEqual({ status: 200, id: first.id, have: file.length })
  const two = await of(done(first.id))
  expect(two.id).not.toBe(one.id)
  await t.hub.attachments.forget(one.id)
  expect(fs.readFileSync(path.join(t.paths.attachments, two.id, 'my photo.jpg')).equals(file)).toBe(true)
})

test('a stop of the hub between the file and its row is made good, and an empty file is one too', async () => {
  const { id } = await of(begin('draft:photo-5'))
  await put(id, 0, file)
  const add = t.hub.store.addAttachment
  t.hub.store.addAttachment = () => Promise.reject(new Error('stopped'))
  expect((await done(id)).status).toBe(500)
  t.hub.store.addAttachment = add
  const saved = await of(done(id))
  expect(saved.status).toBe(200)
  expect(fs.statSync(path.join(t.paths.attachments, saved.id, 'my photo.jpg')).size).toBe(file.length)
  const empty = await of(begin('draft:empty-1', 0, device, 'empty.txt'))
  expect(await (await done(empty.id)).json()).toMatchObject({ size: 0, filename: 'empty.txt' })
})

const ffmpeg = (() => { try { return Boolean(execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }) ?? true) } catch { return false } })()
const speaks = (key: string, size: number) => device.fetch(`/client/uploads/parts?${new URLSearchParams({ key, size: String(size), voice: '1', durationSecs: '3.2', waveform: 'AAEC' })}`, { method: 'POST', headers: { 'content-type': 'audio/mp4', 'x-filename': 'voice-message.m4a' } })

test.skipIf(!ffmpeg)('a voice note in parts becomes the file it becomes in one request, under the id its message was told, also after a stop of the hub', async () => {
  const recorded = path.join(t.paths.root, 'phone.m4a')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=3.2', '-c:a', 'aac', recorded])
  const note = fs.readFileSync(recorded), half = Math.floor(note.length / 2)
  const answer = await (await speaks('draft:note-1', note.length)).json() as { id: string; have: number; attachment: string }
  await put(answer.id, 0, note.subarray(0, half))
  expect(await (await speaks('draft:note-1', note.length)).json()).toEqual({ ...answer, have: half })
  await put(answer.id, half, note.subarray(half))
  const add = t.hub.store.addAttachment
  t.hub.store.addAttachment = () => Promise.reject(new Error('stopped'))
  expect((await done(answer.id)).status).toBe(500)
  t.hub.store.addAttachment = add
  const saved = await (await done(answer.id)).json() as { id: string; url: string; size: number }
  expect(saved).toMatchObject({ id: answer.attachment, filename: 'voice-message.ogg', content_type: 'audio/ogg' })
  const form = new FormData()
  for (const [name, value] of Object.entries({ voice: '1', durationSecs: '3.2', waveform: 'AAEC' })) form.set(name, value)
  form.set('file', new Blob([new Uint8Array(note)], { type: 'audio/mp4' }), 'voice-message.m4a')
  const usual = await (await device.fetch('/client/uploads', { method: 'POST', body: form })).json() as { id: string; size: number }
  expect(saved.size).toBe(usual.size)
  const [one, two] = [await t.hub.attachments.known(saved.id), await t.hub.attachments.known(usual.id)]
  expect(one).toMatchObject({ durationSecs: 3.2, waveform: 'AAEC', contentType: two!.contentType, filename: two!.filename })
  // Nothing of what came is left beside it, and the same note once more asks for its bytes.
  expect(fs.readdirSync(parts()).filter((name) => name.startsWith(answer.id))).toEqual([`${answer.id}.json`])
  const again = await (await speaks('draft:note-1', note.length)).json() as { have: number; attachment: string }
  expect(again.have).toBe(0)
  expect(again.attachment).not.toBe(saved.id)
})

// As the app and iOS write theirs: an index first, then a piece for each quarter of a second.
const inPieces = (name: string, seconds: number) => {
  const recorded = path.join(t.paths.root, name)
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=300:duration=${seconds}`, '-c:a', 'aac', '-movflags', 'empty_moov+default_base_moof', '-frag_duration', '250000', recorded])
  return fs.readFileSync(recorded)
}
const sound = (file: string) => crypto.createHash('sha256').update(execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'data', 'pipe:1'])).digest('hex')

test.skipIf(!ffmpeg)('a voice note is made while it arrives: its last byte does not begin the work, and the sound is the same', async () => {
  const note = inPieces('pieces.mp4', 9), third = Math.floor(note.length / 3)
  const { id } = await (await speaks('draft:note-3', note.length)).json() as { id: string }
  const read = vi.spyOn(fs.promises, 'readFile')
  try {
    await put(id, 0, note.subarray(0, third))
    await put(id, third, note.subarray(third, 2 * third))
    await put(id, 2 * third, note.subarray(2 * third))
    const saved = await (await done(id)).json() as { id: string }
    expect(saved).toMatchObject({ filename: 'voice-message.ogg', content_type: 'audio/ogg' })
    expect(read.mock.calls.filter(([file]) => file === path.join(parts(), id))).toEqual([])
    const whole = await toOggOpus(note, 'audio/mp4')
    fs.writeFileSync(path.join(t.paths.root, 'whole.ogg'), whole!.data)
    expect(sound(path.join(t.paths.attachments, saved.id, 'voice-message.ogg'))).toBe(sound(path.join(t.paths.root, 'whole.ogg')))
  } finally { read.mockRestore() }
})

test.skipIf(!ffmpeg)('a note whose line is cut, whose hub stops or whose maker ends goes on and is whole', async () => {
  const note = inPieces('cut.mp4', 9), half = Math.floor(note.length / 2)
  const { id } = await (await speaks('draft:note-4', note.length)).json() as { id: string }
  await put(id, 0, note.subarray(0, half))
  t.hub.attachments.parts.stop()
  await put(id, half, note.subarray(half))
  const saved = await (await done(id)).json() as { id: string }
  const whole = await toOggOpus(note, 'audio/mp4')
  fs.writeFileSync(path.join(t.paths.root, 'whole-2.ogg'), whole!.data)
  expect(sound(path.join(t.paths.attachments, saved.id, 'voice-message.ogg'))).toBe(sound(path.join(t.paths.root, 'whole-2.ogg')))
})

test('a voice note the hub cannot read stays as it was recorded', async () => {
  const { id } = await (await speaks('draft:note-2', 1000)).json() as { id: string }
  await put(id, 0, file.subarray(0, 1000))
  const saved = await (await done(id)).json() as { id: string }
  expect(saved).toMatchObject({ size: 1000, filename: 'voice-message.m4a', content_type: 'audio/mp4' })
  expect(await t.hub.attachments.known(saved.id)).toMatchObject({ durationSecs: 3.2, waveform: 'AAEC' })
})

test('one without a part for a day is gone, and none is in a backup', async () => {
  const old = await of(begin('draft:photo-6')), young = await of(begin('draft:photo-7'))
  await put(old.id, 0, file.subarray(0, 1000))
  await put(young.id, 0, file.subarray(0, 1000))
  const target = path.join(t.paths.root, 'backups', 'now')
  await backup(t.paths, target)
  expect(fs.existsSync(path.join(target, 'attachments', '.incoming'))).toBe(false)
  const past = new Date(Date.now() - 25 * 3600_000)
  for (const name of [old.id, `${old.id}.json`, `${young.id}.json`]) fs.utimesSync(path.join(parts(), name), past, past)
  await t.hub.attachments.parts.sweep(Date.now() + 3600_001)
  expect(fs.readdirSync(parts()).filter((name) => name.startsWith(old.id))).toEqual([])
  expect((await of(begin('draft:photo-7'))).have).toBe(1000)
})

test('what was left behind goes at a start of the hub, with nothing more sent', async () => {
  const { id } = await of(begin('draft:photo-8'))
  await put(id, 0, file.subarray(0, 1000))
  const past = new Date(Date.now() - 25 * 3600_000)
  for (const name of [id, `${id}.json`]) fs.utimesSync(path.join(parts(), name), past, past)
  const next = new UploadParts(parts(), t.hub.attachments)
  next.start()
  try {
    await waitFor(() => !fs.existsSync(path.join(parts(), id)) && !fs.existsSync(path.join(parts(), `${id}.json`)))
  } finally { next.stop() }
})

// A photo goes up while it lies in the message box (web/src/draft.ts).
async function lying(key: string, named = true, who = device) {
  const { id } = await of(who.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': 'a.jpg', 'x-size': '1000', 'x-upload-key': key, ...(named && { 'x-upload-named': `${key}-named` }) } }))
  await put(id, 0, file.subarray(0, 1000), who)
  const attachment = (await (await done(id, who)).json() as { id: string }).id
  return { id, attachment, there: async () => ({ row: Boolean(await t.hub.store.getAttachment(attachment)), file: fs.existsSync(path.join(t.paths.attachments, attachment)), note: fs.existsSync(path.join(parts(), `${id}.json`)) }) }
}
const NOTHING = { row: false, file: false, note: false }
const letGo = (attachment: string, who = device) => who.fetch(`/client/uploads/${attachment}`, { method: 'DELETE' }).then((res) => res.status)
const general = async () => (await device.json<{ channels: Array<{ id: string; name: string }> }>('/client/state')).channels.find((c) => c.name === 'general')!.id
const sendWith = async (attachment: string) => (await device.fetch(`/client/channels/${await general()}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'here', attachmentIds: [attachment] }) })).status
const dayLater = async (...ids: string[]) => {
  const past = new Date(Date.now() - 25 * 3600_000)
  for (const id of ids) fs.utimesSync(path.join(parts(), `${id}.json`), past, past)
  const next = new UploadParts(parts(), t.hub.attachments)
  await next.sweep()
}

test('taken out of the message box again, a photo is gone from the hub at once, by the device that brought it alone', async () => {
  const photo = await lying('box:photo-1')
  expect(await letGo(photo.attachment, other)).toBe(404)
  expect(await photo.there()).toEqual({ row: true, file: true, note: true })
  expect(await letGo(photo.attachment)).toBe(204)
  expect(await photo.there()).toEqual(NOTHING)
  expect(await letGo(photo.attachment)).toBe(404)
  // The app's own way to say it, by the upload.
  const next = await lying('box:photo-2')
  expect((await device.fetch(`/client/uploads/parts/${next.id}`, { method: 'DELETE' })).status).toBe(204)
  expect(await next.there()).toEqual(NOTHING)
})

test('a photo that a message has is not let go of, neither when it is said late nor a day later', async () => {
  const photo = await lying('box:photo-3')
  expect(await sendWith(photo.attachment)).toBe(200)
  expect(await letGo(photo.attachment)).toBe(404)
  await device.fetch(`/client/uploads/parts/${photo.id}`, { method: 'DELETE' })
  expect(await photo.there()).toMatchObject({ row: true, file: true })
  const kept = await lying('box:photo-4')
  expect(await sendWith(kept.attachment)).toBe(200)
  await dayLater(kept.id)
  expect(await kept.there()).toEqual({ row: true, file: true, note: false })
})

test('a photo a message has stays, whatever a note of it says that a power cut left behind', async () => {
  const photo = await lying('box:photo-8'), note = path.join(parts(), `${photo.id}.json`), before = fs.readFileSync(note)
  expect(await sendWith(photo.attachment)).toBe(200)
  fs.writeFileSync(note, before)
  await dayLater(photo.id)
  expect(await photo.there()).toEqual({ row: true, file: true, note: false })
})

test('left lying in the box for a day it goes, over a restart of the hub too; a file that may be nowhere else stays', async () => {
  const photo = await lying('box:photo-5'), picked = await lying('box:picked-6', false)
  await dayLater(photo.id, picked.id)
  expect(await photo.there()).toEqual(NOTHING)
  expect(await picked.there()).toEqual({ row: true, file: true, note: false })
})

test('asked for once more while it lies in the box it is the same one; after it was sent it is another', async () => {
  const photo = await lying('box:photo-7')
  expect((await lying('box:photo-7')).attachment).toBe(photo.attachment)
  expect(await sendWith(photo.attachment)).toBe(200)
  const again = await lying('box:photo-7')
  expect(again.attachment).not.toBe(photo.attachment)
  expect(await letGo(again.attachment)).toBe(204)
  expect(await photo.there()).toMatchObject({ row: true, file: true })
})

test('one device cannot take the room for unfinished uploads from the others', async () => {
  const full = await pairedDevice(t.hub)
  const answers = await Promise.all(Array.from({ length: 60 }, async (_, i) => (await begin(`draft:many-${i}`, 1000, full)).status))
  expect(answers.filter((status) => status === 200)).toHaveLength(50)
  expect(answers.filter((status) => status === 429)).toHaveLength(10)
  // What it began goes on, and another device begins as ever.
  const first = answers.indexOf(200)
  expect((await begin(`draft:many-${first}`, 1000, full)).status).toBe(200)
  expect((await begin('draft:mine', 1000)).status).toBe(200)
})

test('files that are finished do not count: a day with many pictures goes on', async () => {
  const busy = await pairedDevice(t.hub)
  for (let i = 0; i < 55; i++) {
    const { id, status } = await of(begin(`draft:day-${i}`, 10, busy))
    expect(status).toBe(200)
    expect((await put(id, 0, file.subarray(0, 10), busy)).status).toBe(200)
    expect((await done(id, busy)).status).toBe(200)
  }
})

test('a finished file that is deleted afterwards does not count again, and what is unfinished still counts after a restart', async () => {
  const who = await pairedDevice(t.hub)
  for (let i = 0; i < 50; i++) {
    const { id } = await of(begin(`draft:gone-${i}`, 10, who))
    await put(id, 0, file.subarray(0, 10), who)
    await t.hub.attachments.forget((await (await done(id, who)).json() as { id: string }).id)
  }
  expect((await begin('draft:gone-50', 1000, who)).status).toBe(200)
  const full = await pairedDevice(t.hub)
  for (let i = 0; i < 50; i++) expect((await begin(`draft:open-${i}`, 1000, full)).status).toBe(200)
  Object.assign(t.hub.attachments, { parts: new UploadParts(parts(), t.hub.attachments) })
  expect((await begin('draft:open-50', 1000, full)).status).toBe(429)
  // One that is taken back makes room.
  const { id: first } = await of(begin('draft:open-0', 1000, full))
  expect((await full.fetch(`/client/uploads/parts/${first}`, { method: 'DELETE' })).status).toBe(204)
  expect((await begin('draft:open-50', 1000, full)).status).toBe(200)
})

test('a file the disk has no room for is refused before its first byte, with the reason; what is left of one counts', async () => {
  const { id } = await of(begin('draft:room-1'))
  await put(id, 0, file.subarray(0, 2_500_000))
  const disk = await fs.promises.statfs(t.paths.attachments)
  const spy = vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ ...disk, bsize: 1, bavail: 100e6 + 1_000_000 } as never)
  try {
    const no = await begin('draft:room-2')
    expect(no.status).toBe(413)
    expect(await no.text()).toMatch(/short of space: this file needs 3 MB, and 1 MB can be used/)
    // Another person hears that it does not fit, not how much there is.
    const { device: sam } = await memberDevice(t.hub, 'sam')
    const his = await begin('draft:room-2', file.length, sam)
    expect([his.status, await his.text()]).toEqual([413, expect.stringMatching(/no room for this file of 3 MB\. Whoever runs the hub/)])
    expect(await of(begin('draft:room-1'))).toMatchObject({ status: 200, have: 2_500_000 })
    // Less than the hub keeps for itself: what is here whole only has to be finished.
    spy.mockResolvedValue({ ...disk, bsize: 1, bavail: 5_000_000 } as never)
    expect((await begin('draft:room-1')).status).toBe(413)
    await put(id, 2_500_000, file.subarray(2_500_000))
    expect(await of(begin('draft:room-1'))).toMatchObject({ status: 200, have: file.length })
    // A film leaves a whole GB, a small file less.
    spy.mockResolvedValue({ ...disk, bsize: 1, bavail: 900e6 } as never)
    expect((await begin('draft:room-3', 200e6)).status).toBe(413)
    expect((await begin('draft:room-3', 20e6)).status).toBe(200)
    // A file system that does not say.
    spy.mockResolvedValue({ ...disk, blocks: 0, bavail: 0 } as never)
    expect((await begin('draft:room-4')).status).toBe(200)
  } finally {
    spy.mockRestore()
  }
  expect((await begin('draft:room-2')).status).toBe(200)
})

// iOS holds a second request for an upload, whose place is only known once it begins (away.rs). Until then it carries a word
// for a place, and may go out like that if the app is gone.
test('a request whose place is still a word is refused at every stage, and ends no part that is running', async () => {
  const { id } = await of(begin('draft:photo-word'))
  const word = () => device.fetch(`/client/uploads/parts/${id}?at=later&again=1`, { method: 'PUT', body: new Uint8Array(Buffer.from('?')) }).then((res) => res.status)
  const here = () => fs.statSync(path.join(parts(), id), { throwIfNoEntry: false })?.size ?? 0
  expect([await word(), here()]).toEqual([400, 0])
  const running = await hangs(id, 0, 700_000)
  expect(await word()).toBe(400)
  await new Promise((done) => setTimeout(done, 200))
  expect([running.ended(), here()]).toEqual([false, 700_000])
  running.cut()
  await of(begin('draft:photo-word'))
  expect(await of(put(id, 700_000, file.subarray(700_000)))).toEqual({ status: 200, have: file.length })
  expect([await word(), here()]).toEqual([400, file.length])
  const { url } = await (await done(id)).json() as { url: string }
  expect(await word()).toBe(400)
  // The one from his leaving begins all the same: nothing of it is added.
  expect((await device.fetch(`/client/uploads/parts/${id}?at=0&again=1`, { method: 'PUT', body: new Uint8Array(file) })).status).toBe(200)
  expect(Buffer.from(await (await device.fetch(url)).arrayBuffer()).equals(file)).toBe(true)
})
