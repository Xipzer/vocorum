// The microphone chosen in Settings, Voice & Video is the one a voice message is recorded with.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('a voice message opens the microphone chosen in Settings', async () => {
  const p = await f.page('desktop')
  try {
    await p.addInitScript(() => {
      const asked: unknown[] = []
      Object.assign(window, { asked })
      const media = navigator.mediaDevices
      media.enumerateDevices = async () => [['head', 'Headset'], ['desk', 'Desk microphone']].map(([deviceId, label]) => ({ kind: 'audioinput', deviceId, label, groupId: '' }) as MediaDeviceInfo)
      media.getUserMedia = async (c) => {
        asked.push((c?.audio as MediaTrackConstraints).deviceId ?? null)
        throw new DOMException('Denied', 'NotAllowedError')
      }
    })
    const asked = () => p.evaluate(() => (window as unknown as { asked: unknown[] }).asked)
    const record = () => p.getByRole('button', { name: 'Record a voice message' }).click()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await record()
    await expect.poll(asked).toEqual([null])
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Voice & Video$/ }).click()
    const mics = p.getByRole('radiogroup', { name: 'Microphone', exact: true })
    expect(await mics.getByRole('radio', { name: 'System default' }).isChecked()).toBe(true)
    await mics.locator('label', { hasText: 'Desk microphone' }).click()
    expect(await mics.getByRole('radio', { name: 'Desk microphone' }).isChecked()).toBe(true)
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await record()
    await expect.poll(asked).toEqual([null, 'desk'])
  } finally { await p.context().close() }
}, 60_000)

// WebKit on Linux names a rate of 0, and its MediaRecorder takes nothing from such a microphone every other time and
// hands over whole seconds only. (Measured in the Linux app; here its answers are stood in for.)
test.skipIf(!behaviour)('a microphone that names no sample rate is recorded from the sound graph, to the end of the last word', async () => {
  const p = await f.page('desktop')
  try {
    await p.addInitScript(() => {
      const takes: Array<{ direct: boolean; mime: string; from: number; long?: number }> = []
      Object.assign(window, { takes })
      let mic: MediaStream
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext(), out = audio.createMediaStreamDestination(), tone = audio.createOscillator()
        tone.connect(out)
        tone.start()
        out.stream.getAudioTracks()[0]!.getSettings = () => ({ sampleRate: 0 })
        return (mic = out.stream)
      }
      const supported = MediaRecorder.isTypeSupported.bind(MediaRecorder)
      MediaRecorder.isTypeSupported = (t) => t.startsWith('audio/mp4') && supported('audio/webm')
      const { start, stop } = MediaRecorder.prototype
      window.MediaRecorder = class extends MediaRecorder {
        asked: string
        constructor(stream: MediaStream, o?: MediaRecorderOptions) { super(stream); this.asked = o?.mimeType ?? '' }
        override start(ms?: number) { takes.push({ direct: this.stream === mic, mime: this.asked, from: performance.now() }); start.call(this, ms) }
        override stop() { const t = takes.at(-1)!; t.long ??= performance.now() - t.from; stop.call(this) }
      }
    })
    const takes = () => p.evaluate(() => (window as unknown as { takes: Array<{ direct: boolean; mime: string; long?: number }> }).takes)
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const n of [1, 2]) {
      await p.getByRole('button', { name: 'Record a voice message' }).click()
      await expect.poll(async () => (await takes()).length).toBe(n)
      await p.waitForTimeout(700)
      await p.getByRole('button', { name: 'Send voice message' }).click()
      await expect.poll(async () => (await takes())[n - 1]!.long).toBeGreaterThan(1700)
      await p.locator('.message .voice-play, .message .voice-message, .message .voice-wave').nth(n - 1).waitFor()
    }
    expect((await takes()).map(({ direct, mime }) => ({ direct, mime }))).toEqual([{ direct: false, mime: 'audio/mp4;codecs=opus' }, { direct: false, mime: 'audio/mp4;codecs=opus' }])
    // Dropped: nothing to keep, so it ends at once.
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await expect.poll(async () => (await takes()).length).toBe(3)
    await p.keyboard.press('Escape')
    await expect.poll(async () => (await takes())[2]!.long).toBeLessThan(1000)
  } finally { await p.context().close() }
}, 60_000)
