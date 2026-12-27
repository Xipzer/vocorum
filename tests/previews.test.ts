// Sized image previews: /attachments/...?width=w, like Discord's media proxy.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import { previewWidth } from '../src/attachments.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'
import { soundWaves } from '../src/sound-waves.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice

beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub, 'phone')
})

afterAll(() => t?.cleanup())

async function upload(name: string, type: string, data: Buffer) {
  const form = new FormData()
  form.append('file', new Blob([data], { type }), name)
  return phone.json('/client/uploads', { method: 'POST', body: form }) as Promise<{ id: string; url: string }>
}

test('widths round up to the fixed set; others get the original', () => {
  expect([previewWidth('1'), previewWidth('400'), previewWidth('640'), previewWidth('1921'), previewWidth('x'), previewWidth(null)]).toEqual([80, 400, 640, null, null, null])
  for (let w = 80; w <= 1920; w++) expect(previewWidth(String(w))!).toBeLessThanOrEqual(w * 1.3)
})

test('a large photo comes back scaled to the width asked for, cached on disk, with the same auth', async () => {
  const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#3a7' } }).jpeg().toBuffer()
  const up = await upload('photo.jpg', 'image/jpeg', photo)
  const res = await phone.fetch(`${up.url}&width=400`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('image/webp')
  expect(res.headers.get('cache-control')).toContain('immutable')
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  expect([meta.format, meta.width, meta.height]).toEqual(['webp', 400, 267])
  const cached = path.join(t.paths.attachments, up.id, '.previews', '400.webp')
  expect((fs.statSync(cached).mode & 0o777).toString(8)).toBe('600')
  expect((fs.statSync(path.dirname(cached)).mode & 0o777).toString(8)).toBe('700')
  // Without a signature or a session: nothing, preview or not.
  const unsigned = `${t.hub.localUrl}${up.url.split('?')[0]}?width=400`
  expect((await fetch(unsigned, { headers: { 'tailscale-user-login': LOGIN } })).status).toBe(404)
  // Without width: the original.
  const original = await phone.fetch(up.url)
  expect(original.headers.get('content-type')).toBe('image/jpeg')
  expect(Buffer.from(await original.arrayBuffer()).equals(photo)).toBe(true)
})

test('never upscaled; anything that is not a resizable image gets the original', async () => {
  const small = await sharp({ create: { width: 100, height: 80, channels: 4, background: '#0000' } }).png().toBuffer()
  const tiny = await upload('tiny.png', 'image/png', small)
  const res = await phone.fetch(`${tiny.url}&width=320`)
  expect(res.headers.get('content-type')).toBe('image/png')
  expect(Buffer.from(await res.arrayBuffer()).equals(small)).toBe(true)
  const svg = await upload('logo.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="10"/>'))
  expect((await phone.fetch(`${svg.url}&width=320`)).headers.get('content-type')).toBe('application/octet-stream')
  // Says it is a JPEG, is not: the resize fails, the original is served.
  const broken = await upload('broken.jpg', 'image/jpeg', Buffer.from('not really a jpeg'))
  const fallback = await phone.fetch(`${broken.url}&width=320`)
  expect(fallback.status).toBe(200)
  expect(await fallback.text()).toBe('not really a jpeg')
})

test('a picture by its id alone, for a signed-in device: a preview with no name in the address or the reply, nothing else', async () => {
  const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#3a7' } }).jpeg().toBuffer()
  const up = await upload('hidden-name.jpg', 'image/jpeg', photo)
  const res = await phone.fetch(`/attachments/${up.id}?width=400`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('image/webp')
  expect(res.headers.get('content-disposition')).toBe('inline')
  expect(res.headers.get('cache-control')).toContain('immutable')
  expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(400)
  // A picture no wider than asked is made again at its own width, without its metadata: never the original.
  const tiny = await upload('tiny-hidden.png', 'image/png', await sharp({ create: { width: 100, height: 80, channels: 4, background: '#0000' } }).png().toBuffer())
  const small = await phone.fetch(`/attachments/${tiny.id}?width=320`)
  expect([small.status, small.headers.get('content-type'), small.headers.get('content-disposition')]).toEqual([200, 'image/webp', 'inline'])
  expect((await sharp(Buffer.from(await small.arrayBuffer())).metadata()).width).toBe(100)
  const located = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#357' } }).jpeg().withExif({ IFD0: { Copyright: 'located' } }).toBuffer()
  const mid = await upload('mid-hidden.jpg', 'image/jpeg', located)
  const midRes = await phone.fetch(`/attachments/${mid.id}?width=1920`)
  expect([midRes.status, midRes.headers.get('content-type')]).toEqual([200, 'image/webp'])
  const midBytes = Buffer.from(await midRes.arrayBuffer())
  expect(midBytes.equals(located)).toBe(false)
  const midMeta = await sharp(midBytes).metadata()
  expect([midMeta.width, midMeta.exif]).toEqual([1200, undefined])
  // A type the hub makes no picture of: nothing by id, at any size.
  const tiff = await upload('wide-hidden.tiff', 'image/tiff', await sharp({ create: { width: 3000, height: 200, channels: 3, background: '#357' } }).tiff().toBuffer())
  expect((await phone.fetch(`/attachments/${tiff.id}?width=80`)).status).toBe(404)
  // Not the original, not a file that is no picture, not without a session (a signature is of the name).
  expect((await phone.fetch(`/attachments/${up.id}`)).status).toBe(404)
  const text = await upload('notes.txt', 'text/plain', Buffer.from('words'))
  expect((await phone.fetch(`/attachments/${text.id}?width=400`)).status).toBe(404)
  const signature = up.url.split('?')[1]
  expect((await fetch(`${t.hub.localUrl}/attachments/${up.id}?${signature}&width=400`, { headers: { 'tailscale-user-login': LOGIN } })).status).toBe(404)
})

let ffmpeg = true
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  ffmpeg = false
}

test.skipIf(!ffmpeg)('a video by its id alone gives its poster only: a still with no name, and nothing to play', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poster-by-id-')), 'clip.mp4')
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1', '-c:v', 'mpeg4', '-f', 'mp4', file])
  const clip = await upload('hidden-clip.mp4', 'video/mp4', fs.readFileSync(file))
  const poster = await phone.fetch(`/attachments/${clip.id}?poster=1`)
  expect([poster.status, poster.headers.get('content-type'), poster.headers.get('content-disposition')]).toEqual([200, 'image/jpeg', 'inline'])
  expect((await sharp(Buffer.from(await poster.arrayBuffer())).metadata()).format).toBe('jpeg')
  expect((await phone.fetch(`/attachments/${clip.id}`)).status).toBe(404)
  // No still to be made (a file that only says it is a video): 404, never the file.
  const fake = await upload('not-a-clip.mp4', 'video/mp4', Buffer.from('not a video'))
  const none = await phone.fetch(`/attachments/${fake.id}?poster=1`)
  expect([none.status, none.headers.get('cache-control')]).toEqual([404, 'no-store'])
}, 60_000)

// The Workspace's list draws a sound small: its loudness bytes, as a voice note's, and never the sound itself.
test.skipIf(!ffmpeg)('a sound gives its shape: quiet, then loud, made once, and nothing where there is none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waves-'))
  const make = (name: string, ...args: string[]) => {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', "aevalsrc='if(lt(t,2),0.01,0.6)*sin(440*2*PI*t)':s=44100:d=4", ...args, path.join(dir, name)])
    return fs.readFileSync(path.join(dir, name))
  }
  for (const [name, type, ...args] of [['tune.mp3', 'audio/mpeg'], ['agent.mp3', 'audio/mpeg3'], ['tune.wav', 'audio/wav'], ['tune.m4a', 'audio/mp4', '-c:a', 'aac'], ['tune.ogg', 'audio/ogg']] as const) {
    const up = await upload(name, type, make(name, ...args))
    const res = await phone.fetch(`${up.url}&waves=1`)
    expect([name, res.status, res.headers.get('content-type')]).toEqual([name, 200, 'application/octet-stream'])
    expect(res.headers.get('cache-control')).toContain('immutable')
    const levels = [...Buffer.from(await res.arrayBuffer())]
    expect(levels.length).toBeGreaterThanOrEqual(39)
    expect(levels.length).toBeLessThanOrEqual(42)
    const mean = (of: number[]) => of.reduce((a, b) => a + b, 0) / of.length
    // 36 dB between the two, 3 bytes per dB (waveform.ts).
    expect(mean(levels.slice(25, 37)) - mean(levels.slice(3, 17))).toBeGreaterThan(90)
    const kept = path.join(t.paths.attachments, up.id, '.previews', 'waves')
    expect((fs.statSync(kept).mode & 0o777).toString(8)).toBe('600')
    // Not without a signature or a session, and not by its id alone.
    expect((await fetch(`${t.hub.localUrl}${up.url.split('?')[0]}?waves=1`, { headers: { 'tailscale-user-login': LOGIN } })).status).toBe(404)
    expect((await phone.fetch(`/attachments/${up.id}?waves=1`)).status).toBe(404)
  }
  // A long one is at most 256 levels.
  const long = await upload('long.mp3', 'audio/mpeg', make('long.mp3', '-af', 'aloop=loop=-1:size=176400', '-t', '60', '-b:a', '32k'))
  expect((await (await phone.fetch(`${long.url}&waves=1`)).arrayBuffer()).byteLength).toBe(256)
  // One that only says it is a sound, and a playlist: 404, never the file, and nothing it names is read.
  for (const [name, type, words] of [['fake.mp3', 'audio/mpeg', 'not a sound'], ['list.m3u8', 'application/x-mpegurl', '#EXTM3U\nfile:///etc/hostname'], ['words.txt', 'text/plain', 'words']] as const) {
    const none = await phone.fetch(`${(await upload(name, type, Buffer.from(words))).url}&waves=1`)
    expect([name, none.status, none.headers.get('cache-control')]).toEqual([name, 404, 'no-store'])
  }
  expect((await phone.json('/client/state')).features).toContain('sound-waves')
}, 60_000)

test('a sound whose reading was ended half way has no shape, not half of one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'half-')), reader = path.join(dir, 'reader')
  const read = (end: string) => { fs.writeFileSync(reader, `#!/bin/sh\nhead -c 160000 /dev/zero\n${end}\n`, { mode: 0o755 }); return soundWaves(reader, 'any', 'mp3') }
  expect(await read('exit 0')).toHaveLength(100)
  await expect(read('exit 1')).rejects.toThrow('could not be read')
  await expect(read('kill -9 $$')).rejects.toThrow('could not be read')
})

// MOT102: a picture's place shows its colours until it is there, as Discord's app does.
test('a picture seen once carries its colours with its message, for the app only and never for a spoiler', async () => {
  const [channel] = (await phone.json('/client/state')).channels as Array<{ id: string }>
  const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#3355cc' } }).jpeg().toBuffer()
  const files = [await upload('sky.jpg', 'image/jpeg', photo), await upload('SPOILER_end.jpg', 'image/jpeg', photo), await upload('gone.jpg', 'image/jpeg', photo)]
  const sent = await phone.json(`/client/channels/${channel!.id}/messages`, { method: 'POST', json: { content: 'three', attachmentIds: files.map((f) => f.id) } })
  type Sent = { id: string; attachments: Array<{ id: string; filename: string; tint?: string; width?: number; height?: number }> }
  const read = async () => ((await phone.json(`/client/channels/${channel!.id}/messages`)) as { messages: Sent[] }).messages.find((m) => m.id === sent.id)!.attachments
  expect((await read()).map((a) => a.tint)).toEqual([undefined, undefined, undefined])
  for (const a of await read()) {
    const { url } = a as unknown as { url: string }
    if (a.filename !== 'gone.jpg') expect((await phone.fetch(`${url}&width=400`)).status).toBe(200)
  }
  await waitFor(async () => Boolean((await read())[0]!.tint))
  const [sky, spoiler, unseen] = await read()
  expect([spoiler!.tint, unseen!.tint]).toEqual([undefined, undefined])
  const tint = Buffer.from(sky!.tint!, 'base64')
  const { data, info } = await sharp(tint).raw().toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([16, 12])
  expect(data[2]! > data[0]! + 60).toBe(true)
  expect(sky!.tint!.length).toBeLessThan(400)
  // Colours a sender put beside a file itself (a copied message keeps what it came with) are not the hub's.
  const foreign = files.map(({ id }, i) => ({ id, filename: ['sky.jpg', 'SPOILER_end.jpg', 'gone.jpg'][i], size: 1, url: '/x', tint: 'x"), url("https://cdn.discordapp.com/x' }))
  await t.hub.twin.prisma.message.update({ where: { id: sent.id }, data: { attachments: JSON.stringify(foreign) } })
  expect((await read()).map((a) => a.tint)).toEqual([sky!.tint, undefined, undefined])
  // These came without their size: the hub says the one it knows, so the room is there before the picture.
  expect((await read()).map((a) => [a.width, a.height])).toEqual([[1600, 1200], [1600, 1200], [1600, 1200]])
  await t.hub.twin.prisma.message.update({ where: { id: sent.id }, data: { attachments: JSON.stringify(foreign.map(({ tint: _, ...a }) => a)) } })
  // What a bot reads is Discord's shape, and what is stored is the message as it was sent.
  const row = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: sent.id } })
  expect(row.attachments).not.toContain('tint')
  const author = await t.hub.twin.prisma.user.findUniqueOrThrow({ where: { id: row.authorId } })
  expect(JSON.stringify(messageToAPI(row, author, undefined))).not.toContain('tint')
})

test('a large picture as an agent is shown it: made with the upload, 2000 at most, upright, and marked as such', async () => {
  const shot = await sharp({ create: { width: 1320, height: 2868, channels: 4, background: '#3a7' } }).png().toBuffer()
  const up = await upload('shot.png', 'image/png', shot)
  const made = path.join(t.paths.attachments, up.id, '.previews', 'agent.jpg')
  await waitFor(() => fs.existsSync(made))
  const res = await phone.fetch(`${up.url}&agent=1`)
  expect([res.status, res.headers.get('content-type'), res.headers.get('x-vocorum-copy')]).toEqual([200, 'image/jpeg', 'agent'])
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  expect([meta.format, meta.width, meta.height, meta.chromaSubsampling]).toEqual(['jpeg', 921, 2000, '4:4:4'])
  // Held sideways, as a phone keeps its photos.
  const photo = await sharp({ create: { width: 4032, height: 3024, channels: 3, background: '#3a7' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const upright = await sharp(Buffer.from(await (await phone.fetch(`${(await upload('photo.jpg', 'image/jpeg', photo)).url}&agent=1`)).arrayBuffer())).metadata()
  expect([upright.width, upright.height, upright.orientation]).toEqual([1500, 2000, undefined])
  // The file itself is as it was sent.
  expect(Buffer.from(await (await phone.fetch(up.url)).arrayBuffer()).equals(shot)).toBe(true)
})

test('no copy for the agent of what will do as it is, or can be seen through; and no way past the signature', async () => {
  const none = async (name: string, type: string, data: Buffer) => (await phone.fetch(`${(await upload(name, type, data)).url}&agent=1`)).status
  expect(await none('fits.jpg', 'image/jpeg', await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#3a7' } }).jpeg().toBuffer())).toBe(404)
  expect(await none('clear.png', 'image/png', await sharp({ create: { width: 3000, height: 1000, channels: 4, background: '#0000' } }).png().toBuffer())).toBe(404)
  expect(await none('notes.txt', 'text/plain', Buffer.from('words'))).toBe(404)
  expect(await none('broken.png', 'image/png', Buffer.from('not a picture'))).toBe(404)
  const up = await upload('shot.jpg', 'image/jpeg', await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#3a7' } }).jpeg().toBuffer())
  expect((await fetch(`${t.hub.localUrl}${up.url.split('?')[0]}?agent=1`, { headers: { 'tailscale-user-login': LOGIN } })).status).toBe(404)
})
