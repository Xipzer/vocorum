// A video an app cannot show: the hub's copy of it, asked for by a reader, made once, and gone with the original.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { backup } from '../src/backup.ts'
import { copyArgs, copyBytes, VideoCopies, type VideoCopy } from '../src/video-copies.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const has = (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('libx265') } catch { return false } })()
let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
let channel = '', other = ''
const heard: Array<{ attachment_id: string; state: string; done?: number; url?: string }> = []

const video = (more: string[] = [], size = '320x568', seconds = 2) => {
  const file = path.join(t.paths.root, `clip-${Math.random()}.mp4`)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-f', 'lavfi', '-i', 'sine', '-t', String(seconds), '-c:v', 'libx265', '-x265-params', 'log-level=none', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-c:a', 'aac', '-metadata', 'location=+51.5-000.1/', ...more, file])
  return fs.readFileSync(file)
}
const facts = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,color_transfer:format_tags', '-of', 'json', file], { encoding: 'utf8' })) as { streams: Array<{ codec_name: string; width?: number; height?: number; color_transfer?: string }>; format: { tags?: Record<string, string> } }
async function send(data: Buffer, name = 'my film.mp4', type = 'video/mp4') {
  const { id } = await device.json<{ id: string }>('/client/uploads', { method: 'POST', headers: { 'content-type': type, 'x-filename': encodeURIComponent(name) }, body: new Uint8Array(data) })
  const message = await device.json<{ id: string }>(`/client/channels/${channel}/messages`, { method: 'POST', json: { attachmentIds: [id] } })
  return { id, message: message.id }
}
const ask = (at: { id: string; message: string }, where = channel) => device.fetch(`/client/channels/${where}/messages/${at.message}/playable/${at.id}`, { method: 'POST', json: {} })

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  other = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'other', type: 0 })).id
  const { send: real } = t.hub.events
  t.hub.events.send = function (event, data, audience) {
    if (event === 'VIDEO_COPY') heard.push(data as (typeof heard)[number])
    return real.call(this, event, data, audience)
  }
})
afterAll(async () => void (await t?.cleanup()))

test.skipIf(!has)('a reader asks once, hears how far it is, and gets a copy without the place; it goes with the original and is in no backup', async () => {
  const at = await send(video())
  expect((await ask(at, other)).status).toBe(404)
  expect((await ask({ ...at, id: '123' })).status).toBe(404)
  const address = `/attachments/${at.id}/my%20film.mp4?playable=1`
  expect((await device.fetch(address)).status).toBe(404)
  const [one, two] = await Promise.all([ask(at), ask(at)])
  expect([await one!.json(), await two!.json()]).toEqual([{ state: 'making', done: 0 }, { state: 'making', done: 0 }])
  const ready = await waitFor(() => heard.find((e) => e.attachment_id === at.id && e.state === 'ready'), { timeout: 30_000 })
  expect(ready).toMatchObject({ channel_id: channel, message_id: at.message, url: address, content_type: 'video/webm' })
  expect(await (await ask(at)).json()).toEqual({ state: 'ready', url: address, content_type: 'video/webm' })
  const got = await device.fetch(address, { headers: { range: 'bytes=0-3' } })
  expect([got.status, got.headers.get('content-type'), Buffer.from(await got.arrayBuffer()).toString('hex')]).toEqual([206, 'video/webm', '1a45dfa3'])
  const file = t.hub.attachments.videos.fileOf(at.id)
  const said = facts(file)
  expect(said.streams.map((s) => s.codec_name)).toEqual(['vp9', 'opus'])
  expect(JSON.stringify(said.format.tags ?? {})).not.toContain('51.5')
  const to = path.join(t.paths.root, 'backups', 'now')
  await backup(t.paths, to)
  expect(fs.existsSync(path.join(to, 'attachments', at.id, 'my film.mp4'))).toBe(true)
  expect(fs.existsSync(path.join(to, 'attachments', at.id, '.previews', 'playable.webm'))).toBe(false)
  await t.hub.attachments.forget(at.id)
  expect(fs.existsSync(file)).toBe(false)
}, 90_000)

test.skipIf(!has)('a recording in HDR keeps its light, a large one gets smaller, and what cannot be made says why', async () => {
  const hdr = await send(video(['-pix_fmt', 'yuv420p10le', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-x265-params', 'log-level=none:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc'], '1600x2400', 0.7), 'film.mov', 'video/quicktime')
  expect((await ask(hdr)).status).toBe(200)
  const end = await waitFor(() => heard.find((e) => e.attachment_id === hdr.id && e.state !== 'making'), { timeout: 60_000 })
  expect(end.state).toBe('ready')
  expect(facts(t.hub.attachments.videos.fileOf(hdr.id)).streams[0]).toMatchObject({ width: 1440, height: 2160, color_transfer: 'bt709' })
  const broken = await send(Buffer.from('not a film at all'), 'x.mp4')
  await ask(broken)
  await waitFor(() => heard.find((e) => e.attachment_id === broken.id && e.state === 'none'))
  expect(await (await ask(broken)).json()).toEqual({ state: 'none', why: 'failed' })
  const text = await send(Buffer.from('words'), 'x.txt', 'text/plain')
  expect(await (await ask(text)).json()).toEqual({ state: 'none', why: 'not_a_video' })
  const full = new VideoCopies(t.paths.attachments, 1e9)
  expect(await full.want({ id: '5', filename: 'a.mp4', contentType: 'video/mp4' }, 'here', () => {})).toEqual({ state: 'none', why: 'no_room' })
}, 120_000)

test.skipIf(!has)('one at a time, and the end of the hub or of the original leaves no half of one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-copies-'))
  const clip = video([], '640x1136', 20)
  const row = (id: string) => { fs.mkdirSync(path.join(dir, id)); fs.writeFileSync(path.join(dir, id, 'a.mp4'), clip); return { id, filename: 'a.mp4', contentType: 'video/mp4' } }
  const videos = new VideoCopies(dir, 0)
  const ends: Record<string, VideoCopy[]> = { 1: [], 2: [], 3: [] }
  for (const id of ['1', '2', '3']) await videos.want(row(id), 'here', (copy) => ends[id]!.push(copy))
  // Asked again and again, it is told once.
  for (let i = 0; i < 5; i++) await videos.want({ id: '3', filename: 'a.mp4', contentType: 'video/mp4' }, 'here', (copy) => ends[3]!.push(copy))
  await waitFor(() => fs.existsSync(path.join(dir, '1', '.previews')))
  expect(fs.existsSync(path.join(dir, '2', '.previews'))).toBe(false)
  videos.forget('1')
  await waitFor(() => fs.existsSync(path.join(dir, '2', '.previews')))
  await waitFor(() => ends[2]!.length > 0)
  await videos.stop()
  expect([ends[1]!.at(-1), ends[2]!.at(-1), ends[3]!.at(-1)].map((e) => e?.state)).toEqual(['none', 'none', 'none'])
  expect(ends[3]).toHaveLength(1)
  expect(['1', '2'].flatMap((id) => fs.readdirSync(path.join(dir, id, '.previews')))).toEqual([])
  fs.rmSync(dir, { recursive: true })
}, 60_000)

test('two hours of it need their gigabytes free before they are begun', () => {
  expect(copyBytes({ seconds: 7200, camera: false }) / 1e9).toBeCloseTo(4.6, 1)
})

test('a camera is told from a screen, and more than 60 pictures a second are not kept', () => {
  const facts = { seconds: 5, hdr: false, camera: false, fps: 120, width: 1320, height: 2868 }
  expect(copyArgs('/a', 'mov', facts).join(' ')).toMatch(/min\(1440,iw\).*fps=60.*-b:v 5000000/)
  expect(copyArgs('/a', 'mov', { ...facts, camera: true, fps: 30 }).join(' ')).toMatch(/min\(1080,iw\)(?!.*fps=60).*-b:v 4000000/)
})

test('a message that only claims an address of a file asks for no copy of it, one whose component shows the file does', async () => {
  const { id } = await device.json<{ id: string }>('/client/uploads', { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-filename': 'elsewhere.mp4' }, body: new Uint8Array(400) })
  const row = (await t.hub.store.getAttachment(id))!
  const say = async (n: number, url: string) => {
    await t.hub.mirror.message(null, { id: `91000000000000010${n}`, channel_id: channel, author: { id: '910000000000000009', username: 'someone' }, components: [{ type: 12, items: [{ media: { url } }] }] })
    return ask({ id, message: `91000000000000010${n}` })
  }
  expect((await say(1, `/attachments/${id}/elsewhere.mp4`)).status).toBe(404)
  expect((await say(2, `/attachments/${id}/elsewhere.mp4?ex=ffffffff&hm=${'0'.repeat(32)}`)).status).toBe(404)
  expect((await say(3, t.hub.attachments.url(id, row.filename))).status).toBe(200)
})
