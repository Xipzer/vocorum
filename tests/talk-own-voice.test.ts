// A voice server of his own (src/talk/own-voice.ts), against a stand-in.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ownVoice } from '../src/talk/own-voice.ts'
import { waitFor } from './helpers.ts'

let server: http.Server
let address = ''
let works = true
const asked: Array<Record<string, string | number>> = []

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += String(chunk)
    asked.push({ path: req.url!, ...JSON.parse(body) })
    res.writeHead(works ? 200 : 500).end(Buffer.from(Int16Array.of(0, 16384, -32768).buffer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/audio/speech?model=1&voice=3&speed=1.4`
})
afterAll(() => void server.close())

test("it is asked for what its address says; what it cannot say, Talk's voice says; a sentence called off nobody", async () => {
  const otherwise: string[] = []
  const { voice } = ownVoice(address, async (text) => (otherwise.push(text), new Float32Array(1)), () => false)!
  expect([...(await voice('All is well.', new AbortController().signal))]).toEqual([0, 0.5, -1])
  expect(asked).toEqual([{ path: '/v1/audio/speech', model: '1', voice: '3', speed: 1.4, input: 'All is well.', response_format: 'pcm' }])
  works = false
  expect(await voice('And now?', new AbortController().signal)).toHaveLength(1)
  await expect(voice('Never mind.', AbortSignal.abort())).rejects.toThrow()
  expect(otherwise).toEqual(['And now?'])
  works = true
})

test("the voice chosen in the app takes the place of Kokoro's in its address from the next sentence on, and never of another kind's", async () => {
  let chosen: string | null = null
  const said = async (voice: string) => {
    asked.length = 0
    await ownVoice(address.replace('voice=3', `voice=${voice}`), async () => new Float32Array(0), () => false, () => chosen)!.voice('Hello.', new AbortController().signal)
    return asked[0]!['voice']
  }
  expect(await said('af_nova')).toBe('af_nova')
  chosen = 'am_puck'
  expect(await said('af_nova')).toBe('am_puck')
  expect(await said('alloy')).toBe('alloy')
  expect(asked[0]).toMatchObject({ speed: 1.4, model: '1' })
})

test('it is kept awake while a talk is open, and only then', async () => {
  let open = false
  asked.length = 0
  ownVoice(address, async () => new Float32Array(0), () => open, undefined, 100)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(asked).toEqual([])
  open = true
  await waitFor(() => asked.length > 1)
  open = false
})

test("an address it cannot use is said once and Talk speaks with its own voice; no address is ever in the log", async () => {
  const lines: string[] = []
  const spies = (['log', 'error', 'warn'] as const).map((name) => vi.spyOn(console, name).mockImplementation((...words) => void lines.push(words.join(' '))))
  try {
    const talk = async () => new Float32Array(1)
    for (const wrong of ['kokoro', 'file:///x', 'http://sam:secret@example.com/speech']) expect(ownVoice(wrong, talk, () => false)).toBeNull()
    expect(lines).toHaveLength(3)
    const { voice } = ownVoice('http://127.0.0.1:1/speech?key=secret', talk, () => false)!
    expect(await voice('Hello.', new AbortController().signal)).toHaveLength(1)
    expect(lines).toHaveLength(4)
    expect(lines.join()).not.toMatch(/secret|127\.0/)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
})
