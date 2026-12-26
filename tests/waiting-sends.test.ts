// He presses Send and puts the phone away: the message is at the hub before its files, and goes out when they are whole.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { knownSender, trackRequests } from 'discord-digital-twin/src'
import { UploadParts } from '../src/upload-parts.ts'
import { WaitingSends } from '../src/waiting-sends.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice, other: TestDevice
let general = ''
let n = 0
const file = crypto.randomBytes(600_000)
const json = { 'content-type': 'application/json' }
const begin = async (who = phone) => (await (await who.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': 'photo.jpg', 'x-size': String(file.length), 'x-upload-key': `photo:number-${n++}` } })).json() as { id: string }).id
const put = async (id: string, at: number, bytes: Buffer, again = false) => {
  const res = await phone.fetch(`/client/uploads/parts/${id}?at=${at}${again ? '&again=1' : ''}`, { method: 'PUT', body: new Uint8Array(bytes) })
  return { status: res.status, ...(await res.json() as { have: number }) }
}
const body = (nonce: string, ids: string[], content = 'from the bus') => JSON.stringify({ content, nonce, enforce_nonce: true, attachmentIds: ids })
const early = async (nonce: string, ids: string[], content?: string, who = phone, channel = general) => {
  const res = await who.fetch(`/client/channels/${channel}/messages/when-uploaded`, { method: 'POST', headers: json, body: body(nonce, ids, content) })
  return { status: res.status, ...(await res.json() as Record<string, any>) }
}
const waiting = async (who = phone) => (await (await who.fetch('/client/messages/when-uploaded')).json() as { waiting: Array<Record<string, any>> }).waiting
const sent = (content: string) => t.hub.twin.prisma.message.findMany({ where: { channelId: general, content } })

beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
  other = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { type: number }) => c.type === 0).id
})
beforeEach(async () => void (await t.hub.store.db.execute('DELETE FROM waiting_sends')))
afterAll(async () => void (await t?.cleanup()))

test('the message goes out by itself with its files in his order, once, and the page\'s own later try finds it', async () => {
  const [one, two] = [await begin(), await begin()]
  expect(await early('n-1', [`upload:${one}`, `upload:${two}`], 'two from the bus')).toMatchObject({ status: 202, waiting: true, nonce: 'n-1', uploads: [{ id: one, have: 0, size: file.length }, { id: two, have: 0 }], error: null })
  await put(two, 0, file)
  expect(await sent('two from the bus')).toEqual([])
  expect(await waiting()).toMatchObject([{ channel_id: general, nonce: 'n-1', uploads: [{ have: 0 }, { have: file.length }] }])
  expect(await waiting(other)).toEqual([])
  await put(one, 0, file)
  await waitFor(async () => (await sent('two from the bus')).length === 1)
  const [message] = await sent('two from the bus')
  const attached = JSON.parse(message!.attachments) as Array<{ id: string; size: number }>
  const ids = await Promise.all([one, two].map(async (id) => (await (await phone.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })).json() as { id: string }).id))
  expect(attached.map((a) => a.id)).toEqual(ids)
  await waitFor(async () => (await waiting()).length === 0)
  expect(await early('n-1', [`upload:${one}`, `upload:${two}`], 'two from the bus')).toMatchObject({ status: 200, id: message!.id })
  const usual = await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', headers: json, body: body('n-1', ids, 'two from the bus') })
  expect(await usual.json()).toMatchObject({ id: message!.id })
  expect(await sent('two from the bus')).toHaveLength(1)
})

test('a voice note over pictures goes out as one, with what he tapped', async () => {
  const picture = await begin()
  const { id: note } = await phone.json('/client/uploads/parts?voice=1&durationSecs=2.5', { method: 'POST', headers: { 'content-type': 'audio/ogg', 'x-filename': 'voice-message.ogg', 'x-size': String(file.length), 'x-upload-key': 'the-note' } }) as { id: string }
  const res = await phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', headers: json, body: JSON.stringify({ content: '', nonce: 'n-spoken', enforce_nonce: true, attachmentIds: [`upload:${note}`, `upload:${picture}`], voice: true, marks: [{ at: 1.5, n: 1 }] }) })
  expect(res.status).toBe(202)
  await put(picture, 0, file)
  await put(note, 0, file)
  const spoken = async () => ((await phone.json(`/client/channels/${general}/messages`)).messages as Array<Record<string, any>>).find((m) => m['nonce'] === 'n-spoken')
  await waitFor(async () => Boolean(await spoken()))
  expect(await spoken()).toMatchObject({ flags: 1 << 13, voice_marks: [{ at: 1.5, n: 1 }], attachments: [{ filename: 'voice-message.ogg', duration_secs: 2.5 }, { filename: 'photo.jpg' }] })
})

test('all is here before the message comes: it is sent at once; and the page that is quicker sends it once', async () => {
  const id = await begin()
  await put(id, 0, file)
  expect(await early('n-2', [`upload:${id}`], 'at once')).toMatchObject({ status: 200, content: 'at once' })
  const slow = await begin()
  expect((await early('n-3', [`upload:${slow}`], 'the page first')).status).toBe(202)
  const usual = await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', headers: json, body: body('n-3', [], 'the page first') })
  expect(usual.status).toBe(200)
  expect(await waiting()).toEqual([])
  await put(slow, 0, file)
  expect(await sent('the page first')).toHaveLength(1)
})

test('it outlives a restart of the hub, and is not swept away with its files after a day', async () => {
  const id = await begin(), alone = await begin()
  await put(id, 0, file.subarray(0, 100_000))
  await put(alone, 0, file.subarray(0, 100_000))
  expect((await early('n-4', [`upload:${id}`], 'after a restart')).status).toBe(202)
  // One the hub could not post keeps its files as long: he may get his right to write back.
  const refused = await begin()
  await put(refused, 0, file.subarray(0, 100_000))
  expect((await early('n-4b', [`upload:${refused}`], 'refused once')).status).toBe(202)
  await t.hub.store.db.execute("UPDATE waiting_sends SET error = 'You cannot send messages here' WHERE nonce = 'n-4b'")
  const before = t.hub.attachments.parts, dir = (before as unknown as { dir: string }).dir
  t.hub.waitingSends.stop()
  Object.assign(t.hub.attachments, { parts: new UploadParts(dir, t.hub.attachments) })
  Object.assign(t.hub, { waitingSends: new WaitingSends(t.hub) })
  // Also before it has started: the port is open by then.
  await t.hub.attachments.parts.sweep(Date.now() + 2 * 24 * 3600_000)
  await t.hub.waitingSends.start()
  expect((await put(alone, 100_000, file.subarray(100_000))).status).toBe(404)
  expect(await put(refused, 100_000, file.subarray(100_000, 200_000))).toEqual({ status: 200, have: 200_000 })
  // The bytes came, and the hub stopped before it posted: its next look does.
  const { onWhole } = t.hub.attachments.parts
  t.hub.attachments.parts.onWhole = () => undefined
  expect(await put(id, 100_000, file.subarray(100_000))).toEqual({ status: 200, have: file.length })
  t.hub.attachments.parts.onWhole = onWhole
  expect(await sent('after a restart')).toEqual([])
  await t.hub.waitingSends.start()
  await waitFor(async () => (await sent('after a restart')).length === 1)
})

test('a request the phone repeats from the same place goes on after what is here, and loses nothing', async () => {
  const id = await begin()
  await put(id, 0, file.subarray(0, 250_000))
  expect(await put(id, 100_000, file.subarray(100_000))).toEqual({ status: 409, have: 250_000 })
  expect(await put(id, 300_000, file.subarray(300_000), true)).toEqual({ status: 409, have: 250_000 })
  // One that brings only what is here already.
  expect(await put(id, 100_000, file.subarray(100_000, 200_000), true)).toEqual({ status: 200, have: 250_000 })
  expect((await put(id, 100_000, Buffer.concat([file.subarray(100_000), Buffer.from('x')]), true)).status).toBe(400)
  expect(await put(id, 100_000, file.subarray(100_000), true)).toEqual({ status: 200, have: file.length })
  const saved = await (await phone.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })).json() as { url: string }
  expect(Buffer.from(await (await phone.fetch(saved.url)).arrayBuffer()).equals(file)).toBe(true)
  expect(await put(id, 100_000, file.subarray(100_000), true)).toEqual({ status: 200, have: file.length })
})

test('he left with three photos under way: iOS brings each by itself, one after a cut line, and the message goes with the last, without the page', async () => {
  const photos = [0, 1, 2].map(() => crypto.randomBytes(300_000 + n))
  const begun = async (i: number) => (await (await phone.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': `${i}.jpg`, 'x-size': String(photos[i]!.length), 'x-upload-key': `sha256-three-${i}`, 'x-upload-named': `three-page-${i}` } })).json() as { id: string }).id
  const ids = [await begun(0), await begun(1)]
  // The words come by the names the page has for the files: the third is not begun yet.
  expect(await early('three-1', photos.map((_, i) => `named:three-page-${i}`), 'three from the bus')).toMatchObject({ status: 202, uploads: [{ have: 0 }, { have: 0 }, { have: 0 }] })
  ids.push(await begun(2))
  const rest = (i: number, at = 0) => put(ids[i]!, at, photos[i]!.subarray(at), true)
  await rest(2)
  // The second is cut on the way.
  const cut = new AbortController()
  const goes = phone.fetch(`/client/uploads/parts/${ids[1]}?at=0&again=1`, { method: 'PUT', signal: cut.signal, duplex: 'half', body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(photos[1]!.subarray(0, 200_000))) } }) } as RequestInit).catch(() => null)
  await waitFor(async () => (await waiting())[0]!['uploads'][1].have === 200_000)
  cut.abort()
  await goes
  await rest(0)
  expect(await sent('three from the bus')).toEqual([])
  expect(await rest(1)).toMatchObject({ status: 200, have: photos[1]!.length })
  await waitFor(async () => (await sent('three from the bus')).length === 1)
  const files = JSON.parse((await sent('three from the bus'))[0]!.attachments) as Array<{ filename: string; url: string }>
  expect(files.map((f) => f.filename)).toEqual(['0.jpg', '1.jpg', '2.jpg'])
  for (const [i, f] of files.entries()) expect(Buffer.from(await (await phone.fetch(new URL(f.url, 'http://x').pathname)).arrayBuffer()).equals(photos[i]!)).toBe(true)
  // One that iOS brings once more after that adds nothing.
  expect(await rest(1)).toMatchObject({ status: 200, have: photos[1]!.length })
  expect(await sent('three from the bus')).toHaveLength(1)
})

test('the word to let go of an upload comes late: a message that went out keeps its file, and the photo begins anew', async () => {
  const name = `late-word-${n}`
  const start = async () => (await (await phone.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': 'photo.jpg', 'x-size': String(file.length), 'x-upload-key': name } })).json() as { id: string; have: number })
  const drop = async (id: string) => (await phone.fetch(`/client/uploads/parts/${id}`, { method: 'DELETE' })).status
  const { id } = await start()
  await early('late-word', [`upload:${id}`], 'went out all the same')
  await put(id, 0, file)
  await waitFor(async () => (await sent('went out all the same')).length === 1)
  expect([await drop(id), await drop(id)]).toEqual([204, 404])
  const [one] = JSON.parse((await sent('went out all the same'))[0]!.attachments) as Array<{ url: string }>
  expect(Buffer.from(await (await phone.fetch(new URL(one!.url, 'http://x').pathname)).arrayBuffer()).equals(file)).toBe(true)
  // The same photo is the same upload there.
  expect(await start()).toEqual({ id, have: 0 })
  expect(await drop(id)).toBe(204)
})

test('the word to let go of an upload comes while its message waits: begun anew, the message goes out all the same', async () => {
  const name = `begun-anew-${n}`, half = file.length >> 1
  const start = async () => (await (await phone.fetch('/client/uploads/parts', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-filename': 'photo.jpg', 'x-size': String(file.length), 'x-upload-key': name } })).json() as { id: string }).id
  const [one, two] = [await start(), await begin()]
  await early('let-go-late', [`upload:${one}`, `upload:${two}`], 'both after all')
  await put(one, 0, file.subarray(0, half))
  expect((await phone.fetch(`/client/uploads/parts/${one}`, { method: 'DELETE' })).status).toBe(204)
  // The other one is whole in between: the hub looks at the message, and one file of it is not known.
  await put(two, 0, file)
  await waitFor(async () => Boolean((await waiting())[0]?.['error']))
  expect(await start()).toBe(one)
  await put(one, 0, file)
  await waitFor(async () => (await sent('both after all')).length === 1)
  expect(JSON.parse((await sent('both after all'))[0]!.attachments)).toHaveLength(2)
  await waitFor(async () => (await waiting()).length === 0)
})

test('app and phone send one file at the same time: the newer request ends the older, a late one hears where the hub is, and no byte is there twice', async () => {
  const id = await begin(), open = new AbortController()
  let more: ReadableStreamDefaultController<Uint8Array> | undefined
  const slow = phone.fetch(`/client/uploads/parts/${id}?at=0`, { method: 'PUT', signal: open.signal, duplex: 'half', body: new ReadableStream<Uint8Array>({ start(c) { more = c; c.enqueue(new Uint8Array(file.subarray(0, 120_000))) } }) } as RequestInit).then((r) => r.status, () => 0)
  await waitFor(async () => (await (await phone.fetch(`/client/uploads/parts/${id}`)).json() as { have: number }).have === 120_000).catch(() => {})
  // iOS begins from where the app was as he left.
  const whole = await put(id, 0, file, true)
  try { more!.enqueue(new Uint8Array(file.subarray(120_000, 240_000))); more!.close() } catch { /* it is ended */ }
  expect(await slow).not.toBe(200)
  expect(whole).toEqual({ status: 200, have: file.length })
  // A late part of the app's own.
  expect((await put(id, 120_000, file.subarray(120_000, 240_000))).have).toBe(file.length)
  const saved = await (await phone.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })).json() as { url: string }
  expect(Buffer.from(await (await phone.fetch(saved.url)).arrayBuffer()).equals(file)).toBe(true)
})

test('he can take it back; what may not be posted says why; and a device that is signed out sends nothing', async () => {
  const id = await begin()
  await early('n-5', [`upload:${id}`], 'taken back')
  const cancel = (nonce: string) => phone.fetch(`/client/channels/${general}/messages/when-uploaded/${nonce}`, { method: 'DELETE' })
  expect((await cancel('n-5')).status).toBe(204)
  await put(id, 0, file)
  expect((await early('n-6', [`upload:${id}`], 'sent')).status).toBe(200)
  const late = await cancel('n-6')
  expect([late.status, await late.json()]).toEqual([409, { error: expect.any(String), message_id: (await sent('sent'))[0]!.id }])
  expect(await sent('taken back')).toEqual([])
  // Taken back before its own request came through, on a line that hung.
  expect((await cancel('n-5b')).status).toBe(204)
  expect((await early('n-5b', [`upload:${id}`], 'taken back')).status).toBe(410)
  expect(await sent('taken back')).toEqual([])
  expect(await waiting()).toEqual([])
  // Wrong from the start.
  expect((await early('n-7', [`upload:${'f'.repeat(32)}`])).status).toBe(404)
  expect((await early('n-7', [`upload:${await begin(other)}`])).status).toBe(404)
  expect((await early('n-7', [`upload:${id}`], 'x', phone, '1234567890')).status).toBe(404)
  expect((await phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', headers: json, body: JSON.stringify({ content: 'x', attachmentIds: [] }) })).status).toBe(400)
  // The file is let go while the message waits.
  const dropped = await begin(), there = await begin()
  await early('n-8', [`upload:${dropped}`, `upload:${there}`], 'half of it')
  await phone.fetch(`/client/uploads/parts/${dropped}`, { method: 'DELETE' })
  await put(there, 0, file)
  await waitFor(async () => (await waiting())[0]?.['error'] !== null)
  expect(await waiting()).toMatchObject([{ nonce: 'n-8', error: expect.stringContaining('not on the hub any more') }])
  // Signed out in between.
  const gone = await pairedDevice(t.hub)
  const theirs = await begin(gone)
  expect((await early('n-9', [`upload:${theirs}`], 'from a lost phone', gone)).status).toBe(202)
  const device = (await t.hub.store.db.execute("SELECT device_id FROM waiting_sends WHERE nonce = 'n-9'")).rows[0]!['device_id'] as string
  await t.hub.store.db.execute({ sql: 'UPDATE devices SET revoked_at = ? WHERE id = ?', args: [Date.now(), device] })
  await t.hub.waitingSends.start()
  await waitFor(async () => (await t.hub.store.db.execute("SELECT 1 FROM waiting_sends WHERE nonce = 'n-9'")).rows.length === 0)
  expect(await sent('from a lost phone')).toEqual([])
})

test('a file that still arrives is not ended by the clock, one that brings nothing is, and so is a stranger\'s and what still comes behind a refusal', async () => {
  const server = http.createServer((req, res) => {
    if (req.url !== '/stranger') knownSender(req)
    if (req.url === '/refused') return void res.writeHead(401).end()
    req.resume().on('end', () => res.end('whole'))
  })
  trackRequests(server, { requestMs: 200, lookMs: 150 })
  expect(server.requestTimeout).toBe(0)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const go = async (path: string, each: number, times: number) => {
    const socket = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1').on('error', () => undefined)
    let answer = '', closed = false
    socket.on('data', (chunk) => (answer += chunk)).on('close', () => (closed = true))
    socket.write(`PUT ${path} HTTP/1.1\r\nhost: x\r\ncontent-length: ${times}\r\n\r\n`)
    for (let i = 0; i < times && !closed; i++) { socket.write('x'); await new Promise((r) => setTimeout(r, each)) }
    if (path !== '/refused') await waitFor(() => closed || answer.includes('whole'))
    socket.destroy()
    return path === '/refused' ? closed : answer.includes('whole')
  }
  try {
    expect(await Promise.all([go('/slow', 50, 20), go('/silent', 1_500, 2), go('/stranger', 50, 20), go('/refused', 50, 40)])).toEqual([true, false, false, true])
  } finally {
    server.close()
  }
})

test('what he sends after a big video stays behind it, and goes on when that one is sent, taken back or refused', async () => {
  const behind = async (nonce: string, after: unknown, ids: string[], content: string) => {
    const res = await phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', headers: json, body: JSON.stringify({ ...JSON.parse(body(nonce, ids, content)), after }) })
    return { status: res.status, ...(await res.json() as Record<string, any>) }
  }
  const order = async (text: string) => (await t.hub.twin.prisma.message.findMany({ where: { channelId: general, content: { startsWith: text } } })).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map((m) => m.content)
  expect((await phone.json('/client/state')).features).toContain('send-in-order')

  const [video, small] = [await begin(), await begin()]
  expect(await early('o-1', [`upload:${video}`], 'order 1')).toMatchObject({ status: 202, after: null })
  expect(await behind('o-2', 'o-1', [`upload:${small}`], 'order 2')).toMatchObject({ status: 202, after: 'o-1' })
  expect(await behind('o-3', 'o-2', [], 'order 3')).toMatchObject({ status: 202, after: 'o-2' })
  await put(small, 0, file)
  await (t.hub.waitingSends as unknown as { look(): Promise<void> }).look()
  expect(await order('order')).toEqual([])
  await put(video, 0, file)
  await waitFor(async () => (await order('order')).length === 3)
  expect(await order('order')).toEqual(['order 1', 'order 2', 'order 3'])
  await waitFor(async () => (await waiting()).length === 0)

  const gone = await begin()
  await early('o-4', [`upload:${gone}`], 'back 1')
  expect((await behind('o-5', 'o-4', [], 'back 2')).status).toBe(202)
  expect((await phone.fetch(`/client/channels/${general}/messages/when-uploaded/o-4`, { method: 'DELETE' })).status).toBe(204)
  await waitFor(async () => (await order('back')).length === 1)

  const dropped = await begin(), there = await begin()
  await early('o-6', [`upload:${dropped}`, `upload:${there}`], 'refused 1')
  expect((await behind('o-7', 'o-6', [], 'refused 2')).status).toBe(202)
  await phone.fetch(`/client/uploads/parts/${dropped}`, { method: 'DELETE' })
  await put(there, 0, file)
  await waitFor(async () => (await order('refused')).length === 1 && (await waiting()).length === 1)
  expect(await order('refused')).toEqual(['refused 2'])
  expect(await waiting()).toMatchObject([{ nonce: 'o-6', error: expect.any(String) }])

  // One nobody knows, itself, and two that name each other hold nothing back.
  expect((await behind('o-8', 'nobody', [], 'free 1')).status).toBe(200)
  expect((await behind('o-9', 'o-9', [], 'free 2')).status).toBe(200)
  const ring = await begin()
  await behind('o-10', 'o-11', [`upload:${ring}`], 'ring 1')
  expect((await behind('o-11', 'o-10', [], 'ring 2')).status).toBe(202)
  await put(ring, 0, file)
  await waitFor(async () => (await order('ring')).length === 2)
  expect(await order('ring')).toEqual(['ring 1', 'ring 2'])
  expect((await behind('o-12', {}, [], 'no')).status).toBe(400)
})

test('the page\'s own send of the first lets the second go', async () => {
  const id = await begin()
  await early('p-1', [`upload:${id}`], 'own 1')
  await phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', headers: json, body: JSON.stringify({ ...JSON.parse(body('p-2', [], 'own 2')), after: 'p-1' }) })
  expect(await sent('own 2')).toEqual([])
  await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', headers: json, body: body('p-1', [], 'own 1') })
  await waitFor(async () => (await sent('own 2')).length === 1)
})

test('a video nothing comes of any more holds back what he said after it for an hour, and no longer; one that still grows holds it on', async () => {
  const behind = (nonce: string, after: string, content: string) => phone.fetch(`/client/channels/${general}/messages/when-uploaded`, { method: 'POST', headers: json, body: JSON.stringify({ ...JSON.parse(body(nonce, [], content)), after }) })
  const [stuck, grows] = [await begin(), await begin()]
  await early('s-1', [`upload:${stuck}`], 'stuck film')
  await behind('s-2', 's-1', 'behind the stuck one')
  await put(stuck, 0, file.subarray(0, 100))
  const look = () => (t.hub.waitingSends as unknown as { look(): Promise<void> }).look(), dir = path.join(t.hub.attachments.dir, '.incoming', 'parts')
  await look()
  expect(await sent('behind the stuck one')).toEqual([])
  const ago = new Date(Date.now() - 61 * 60_000)
  const old = async (id: string, bytes = true) => { for (const name of [`${id}.json`, ...(bytes ? [id] : [])]) await fs.promises.utimes(path.join(dir, name), ago, ago) }
  await t.hub.store.db.execute({ sql: 'UPDATE waiting_sends SET created_at = ?', args: [ago.getTime()] })
  await old(stuck)
  // A hub that has just started gives the film its hour again.
  await look()
  expect(await sent('behind the stuck one')).toEqual([])
  Object.assign(t.hub.waitingSends, { since: ago.getTime() })
  await look()
  await waitFor(async () => (await sent('behind the stuck one')).length === 1)
  // The film is not given up: it goes when it is whole.
  await put(stuck, 100, file.subarray(100))
  await waitFor(async () => (await sent('stuck film')).length === 1)

  await early('g-1', [`upload:${grows}`], 'slow film')
  await behind('g-2', 'g-1', 'behind the slow one')
  await put(grows, 0, file.subarray(0, 100))
  await t.hub.store.db.execute({ sql: 'UPDATE waiting_sends SET created_at = ?', args: [ago.getTime()] })
  await old(grows, false)
  await look()
  expect(await sent('behind the slow one')).toEqual([])
  await put(grows, 100, file.subarray(100))
  await waitFor(async () => (await sent('behind the slow one')).length === 1)
})
