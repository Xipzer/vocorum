// The words from NVIDIA's program (src/talk/nemo.ts), against a stand-in that talks as it does.
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { WebSocketServer, type WebSocket as Socket } from 'ws'
import { NemoWords } from '../src/talk/nemo.ts'
import { waitFor } from './helpers.ts'

test('its pieces begin words with a space, also where it began a new utterance, and sound from before it was ready is kept', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(server, 'listening')
  let heard = 0
  let program: Socket | null = null
  server.on('connection', (socket) => {
    program = socket
    socket.on('message', (data, binary) => binary && (heard += (data as Buffer).length))
  })
  const tell = (type: string, more: object = {}) => program!.send(JSON.stringify({ type, ...more }))
  const delta = (text: string, at: number) => tell('conversation.item.input_audio_transcription.delta', { delta: text, audio_processed: at })
  const words = new NemoWords(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`)
  await words.read(new Float32Array(1280))
  await waitFor(() => program)
  tell('session.created')
  await waitFor(() => heard === 2560)
  delta('Cos', 0.4)
  delta('ette', 0.6)
  delta(' is known to', 1)
  tell('conversation.item.input_audio_transcription.completed', { transcript: 'Cosette is known to', audio_processed: 1.8 })
  delta('Poor', 2.4)
  await waitFor(() => words.at === 2.4)
  expect(await words.read(new Float32Array(1280))).toEqual([' Cos', 'ette', ' is', ' known', ' to', ' Poor'])
  expect(await words.read(new Float32Array(1280))).toEqual([])
  // The line breaks: it listens on, on a new one, and counts on from there.
  const first = program
  program!.close()
  await words.read(new Float32Array(1280))
  await waitFor(() => program !== first)
  tell('session.created')
  await waitFor(() => heard === 4 * 2560)
  delta('Go', 0.08)
  await waitFor(() => words.at > 0.1 && words.at < 1)
  expect(await words.read(new Float32Array(1280))).toEqual([' Go'])
  // A new turn has a line of its own. What the old one still says is nobody's, and no sound is lost meanwhile.
  const old = program!, sent = heard
  words.reset()
  old.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'late' }))
  await words.read(new Float32Array(1280))
  await waitFor(() => program !== old)
  tell('session.created')
  await waitFor(() => heard === sent + 2560)
  delta('No', 0.08)
  await waitFor(() => words.at > 0.45)
  expect(await words.read(new Float32Array(1280))).toEqual([' No'])
  await waitFor(() => old.readyState === 3)
  // A line that takes sound and says nothing for 10 s of it is given up for a new one, once.
  const mute = program!
  for (let i = 0; i < 126; i++) await words.read(new Float32Array(1280))
  await waitFor(() => program !== mute)
  await waitFor(() => mute.readyState === 3)
  tell('session.created')
  const fresh = program
  for (let i = 0; i < 60; i++) await words.read(new Float32Array(1280))
  expect(program).toBe(fresh)
  words.close()
  await waitFor(() => program!.readyState === 3)
  const last = program
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(program).toBe(last)
  server.close()
})
