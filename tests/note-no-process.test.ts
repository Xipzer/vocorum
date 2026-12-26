import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub } from './helpers.ts'

// Node throws at once where the computer has no memory for one more process.
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), spawn: () => { throw new Error('spawn ENOMEM') } }))

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => void (t = await startTestHub()))
afterAll(async () => void (await t?.cleanup()))

test('a voice note comes in all the same where no process can be started to make it on its way', async () => {
  const device = await pairedDevice(t.hub), note = crypto.randomBytes(1000)
  const begun = await device.fetch(`/client/uploads/parts?${new URLSearchParams({ key: 'draft:note-9', size: String(note.length), voice: '1', durationSecs: '3.2', waveform: 'AAEC' })}`, { method: 'POST', headers: { 'content-type': 'audio/mp4', 'x-filename': 'voice-message.m4a' } })
  const { id } = await begun.json() as { id: string }
  expect((await device.fetch(`/client/uploads/parts/${id}?at=0`, { method: 'PUT', body: new Uint8Array(note) })).status).toBe(200)
  expect(await (await device.fetch(`/client/uploads/parts/${id}/done`, { method: 'POST' })).json()).toMatchObject({ size: note.length, filename: 'voice-message.m4a' })
})
