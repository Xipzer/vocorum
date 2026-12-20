// Voice notes recorded before the waveform took Discord's loudness scale are made again from their
// audio: the stored row and the message both, and a note already on the scale is left alone.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { fillMirroredWaveforms, oldScale, rebuildOldWaveforms, waveformOfFile } from '../src/voice-waveforms.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let ffmpeg = true
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  ffmpeg = false
}

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice
let general: string

beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
})

afterAll(async () => {
  await t.cleanup()
})

// A tone peaking at a tenth of full scale (lavfi's sine is an eighth), two seconds: on Discord's scale every 100ms is 216 + 60 log10(0.0707), 147.
const tone = () => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000', '-af', 'volume=0.8', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1'])

async function note(waveform: string) {
  const form = new FormData()
  form.append('file', new Blob([tone()], { type: 'audio/ogg' }), 'voice-message.ogg')
  form.append('voice', '1')
  form.append('durationSecs', '2')
  form.append('waveform', waveform)
  const upload = await phone.json('/client/uploads', { method: 'POST', body: form })
  const message = await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { attachmentIds: [upload.id], voice: true } })
  return { attachment: String(upload.id), message: String(message.id) }
}

const bytes = (base64: string) => [...Buffer.from(base64, 'base64')]

test('the two scales are told apart by their bytes', () => {
  expect(oldScale(Buffer.from([0, 12, 255, 40]).toString('base64'))).toBe(true)
  expect(oldScale(Buffer.from([0, 150, 216, 170]).toString('base64'))).toBe(false)
  expect(oldScale('')).toBe(false)
})

test.skipIf(!ffmpeg)('an older note gets the waveform of its audio, in its row and its message; a newer one is left alone', async () => {
  // The old scale: the loudest stretch is 255 and the rest a share of it.
  const old = await note(Buffer.from(Array.from({ length: 20 }, (_, i) => (i === 9 ? 255 : 30))).toString('base64'))
  const kept = Buffer.from(Array.from({ length: 20 }, () => 150)).toString('base64')
  const recent = await note(kept)
  const lines: string[] = []
  expect(await rebuildOldWaveforms(t.hub, (line) => lines.push(line))).toBe(1)
  expect(lines).toEqual(['[voice] 1 of 1 older voice notes have Discord\'s waveform now'])

  const made = (await t.hub.store.getAttachment(old.attachment))!.waveform!
  // Every 100ms of the steady tone is 147 (a step either way for the encoder), 20 of them.
  expect(bytes(made).length).toBeGreaterThanOrEqual(19)
  expect(bytes(made).length).toBeLessThanOrEqual(21)
  for (const b of bytes(made).slice(1, -1)) expect(Math.abs(b - 147)).toBeLessThanOrEqual(2)
  expect((await t.hub.store.getAttachment(recent.attachment))!.waveform).toBe(kept)

  const { messages } = (await phone.json(`/client/channels/${general}/messages`)) as { messages: Array<{ id: string; attachments: Array<{ id: string; waveform?: string }> }> }
  expect(messages.find((m) => m.id === old.message)!.attachments[0]!.waveform).toBe(made)
  expect(messages.find((m) => m.id === recent.message)!.attachments[0]!.waveform).toBe(kept)

  // Once: a second start finds nothing left to make.
  expect(await rebuildOldWaveforms(t.hub, (line) => lines.push(line))).toBe(0)
}, 60_000)

// A note as the mirror kept it from 2 Dec: its row owned by mirror-voice, no levels in the row or in
// its message.
async function mirrored() {
  const made = await note(Buffer.from(Array.from({ length: 20 }, () => 150)).toString('base64'))
  await t.hub.store.db.execute({ sql: 'UPDATE attachments SET uploaded_by = ?, waveform = NULL WHERE id = ?', args: [`mirror-voice:${made.message}`, made.attachment] })
  const row = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: made.message } })
  const list = (JSON.parse(row.attachments) as Array<Record<string, unknown>>).map(({ waveform: _w, ...a }) => a)
  await t.hub.twin.prisma.message.update({ where: { id: made.message }, data: { attachments: JSON.stringify(list) } })
  return made
}

test.skipIf(!ffmpeg)('a voice note mirrored without levels gets them from its audio: counted first, then in its row and its message, once', async () => {
  const one = await mirrored()
  const gone = await mirrored()
  const row = (await t.hub.store.getAttachment(gone.attachment))!
  fs.rmSync(path.join(t.paths.attachments, gone.attachment, row.filename), { force: true })

  // The count changes nothing.
  expect(await fillMirroredWaveforms(t.hub, { dry: true })).toEqual({ dry: true, found: 2, noFile: 1, filled: 0, failed: 0, messages: 0, ids: [], messageIds: [] })
  expect((await t.hub.store.getAttachment(one.attachment))!.waveform).toBeNull()

  expect(await fillMirroredWaveforms(t.hub, { dry: false })).toEqual({ dry: false, found: 2, noFile: 1, filled: 1, failed: 0, messages: 1, ids: [one.attachment], messageIds: [one.message] })
  const made = (await t.hub.store.getAttachment(one.attachment))!.waveform!
  for (const b of bytes(made).slice(1, -1)) expect(Math.abs(b - 147)).toBeLessThanOrEqual(2)
  const { messages } = (await phone.json(`/client/channels/${general}/messages`)) as { messages: Array<{ id: string; attachments: Array<{ id: string; waveform?: string }> }> }
  expect(messages.find((m) => m.id === one.message)!.attachments[0]!.waveform).toBe(made)
  expect(messages.find((m) => m.id === gone.message)!.attachments[0]!.waveform).toBeUndefined()

  // Again: only the note with no file is left, and it is left alone.
  expect(await fillMirroredWaveforms(t.hub, { dry: false })).toEqual({ dry: false, found: 1, noFile: 1, filled: 0, failed: 0, messages: 0, ids: [], messageIds: [] })
}, 60_000)

test.skipIf(!ffmpeg)('a mirror write to the message while its levels are filled in is kept, and so are the levels', async () => {
  const one = await mirrored()
  const prisma = t.hub.twin.prisma
  const entries = async () => JSON.parse((await prisma.message.findUniqueOrThrow({ where: { id: one.message } })).attachments) as Array<{ id: string; waveform?: string }>
  // A mirror write to the message, as the archive's or a catch-up's: it reads, and writes a moment later.
  let filling: Promise<unknown> = Promise.resolve()
  await t.hub.mirror.withMessage(one.message, async () => {
    const read = await entries()
    filling = fillMirroredWaveforms(t.hub, { dry: false })
    await waitFor(async () => Boolean((await t.hub.store.getAttachment(one.attachment))!.waveform))
    await new Promise((resolve) => setTimeout(resolve, 300))
    await prisma.message.update({ where: { id: one.message }, data: { attachments: JSON.stringify([...read, { id: '123456789012345678', filename: 'later.txt', size: 1, url: '', proxy_url: '' }]) } })
  })
  await filling
  const kept = await entries()
  expect(kept.map((a) => a.id)).toEqual([one.attachment, '123456789012345678'])
  expect(kept[0]!.waveform).toBe((await t.hub.store.getAttachment(one.attachment))!.waveform)
}, 60_000)

test.skipIf(!ffmpeg)('the audio is read in the format its type names: a concat list saved as a voice note is refused, a type with no format too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-format-'))
  try {
    fs.writeFileSync(path.join(dir, 'real.ogg'), tone())
    fs.writeFileSync(path.join(dir, 'real.webm'), execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path.join(dir, 'real.ogg'), '-c:a', 'copy', '-f', 'webm', 'pipe:1']))
    expect(bytes(await waveformOfFile(path.join(dir, 'real.ogg'), 'audio/ogg')).length).toBeGreaterThanOrEqual(19)
    // A device's note from a browser that records webm.
    expect(bytes(await waveformOfFile(path.join(dir, 'real.webm'), 'audio/webm; codecs=opus')).length).toBeGreaterThanOrEqual(19)
    // A list that names the note beside it, sent as audio/ogg: ffmpeg would read the other file.
    fs.writeFileSync(path.join(dir, 'note.ogg'), 'ffconcat version 1.0\nfile real.ogg\n')
    await expect(waveformOfFile(path.join(dir, 'note.ogg'), 'audio/ogg')).rejects.toThrow()
    await expect(waveformOfFile(path.join(dir, 'real.ogg'), 'audio/x-unknown')).rejects.toThrow(/no audio format/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
