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
