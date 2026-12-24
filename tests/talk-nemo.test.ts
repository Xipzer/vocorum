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
  let ended = 0
  const words = new NemoWords(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, () => ended++)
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
  words.close()
  await waitFor(() => program!.readyState === 3)
  expect(ended).toBe(0)
  const second = new NemoWords(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, () => ended++)
  await waitFor(() => program!.readyState === 1)
  program!.close()
  await waitFor(() => ended === 1)
  second.close()
  server.close()
})
