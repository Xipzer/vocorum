// Voice notes recorded before the waveform took Discord's loudness scale are made again from their
// audio: the stored row and the message both, and a note already on the scale is left alone.
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { oldScale, rebuildOldWaveforms } from '../src/voice-waveforms.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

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
