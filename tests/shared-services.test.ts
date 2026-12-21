// Services on the hub's computer that machines use through the hub (/hub/shared/<name>/...) with
// their own bot login, so a semi-trusted machine needs no other port. A whisper service passes its
// models list and transcriptions only; a semi-trusted machine uses only the services named for it.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { saveConfig } from '../src/config.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let upstream: http.Server
const seen: Array<{ method: string; url: string; type: string | undefined; auth: string | undefined; bytes: number }> = []
const login: Record<string, string> = {}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', type: req.headers['content-type'], auth: req.headers.authorization, bytes: Buffer.concat(chunks).length })
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'whisper-small' }] }))
      if (req.url === '/v1/audio/transcriptions') return res.end(JSON.stringify({ text: 'hello from the room' }))
      res.statusCode = 404
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  t = await startTestHub()
  for (const machine of ['desktop', 'kiosk', 'lobby']) {
    const minted = await t.hub.store.addBot(machine)
    login[machine] = `${minted.clientId}:${minted.secret}`
  }
  t.config.sharedServices = { whisper: { kind: 'whisper', url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1` } }
  t.config.semiTrusted = ['kiosk', 'lobby']
  t.config.semiServices = { lobby: ['whisper'] }
  saveConfig(t.paths, t.config)
  await t.hub.reload()
})

afterAll(async () => {
  await t.cleanup()
  await new Promise((resolve) => upstream.close(resolve))
})

const call = (path: string, init: { auth?: string; method?: string; body?: Buffer; type?: string } = {}) =>
  fetch(`${t.hub.localUrl}/hub/shared/${path}`, {
    method: init.method ?? 'GET',
    headers: { ...(init.auth && { authorization: init.auth }), ...(init.type && { 'content-type': init.type }) },
    ...(init.body && { body: init.body }),
  })

function multipart(bytes: number) {
  const boundary = 'testboundary'
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-small\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.ogg"\r\nContent-Type: audio/ogg\r\n\r\n`),
    Buffer.alloc(bytes, 7),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { body, type: `multipart/form-data; boundary=${boundary}` }
}

test('a machine transcribes through the hub with its own login, as an OpenAI key', async () => {
  const models = await call('whisper/models', { auth: `Bearer ${login['desktop']}` })
  expect(models.status).toBe(200)
  expect(await models.json()).toEqual({ data: [{ id: 'whisper-small' }] })
  const { body, type } = multipart(20_000)
  const res = await call('whisper/audio/transcriptions', { auth: `Bearer ${login['desktop']}`, method: 'POST', body, type })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ text: 'hello from the room' })
  const last = seen.at(-1)!
  expect(last).toMatchObject({ method: 'POST', url: '/v1/audio/transcriptions', type, bytes: body.length })
  // The machine's login stays at the hub.
  expect(last.auth).toBeUndefined()
  expect((await call('whisper/models', { auth: `Bot ${login['desktop']}` })).status).toBe(200)
})

test('no login, or a wrong one, reaches nothing', async () => {
  const before = seen.length
  expect((await call('whisper/models')).status).toBe(401)
  expect((await call('whisper/models', { auth: 'Bearer nope:nope' })).status).toBe(401)
  expect(seen.length).toBe(before)
})

test('only the models list and transcriptions pass', async () => {
  const before = seen.length
  const auth = `Bearer ${login['desktop']}`
  expect((await call('whisper/models/whisper-large', { auth, method: 'POST' })).status).toBe(404)
  expect((await call('whisper/audio/speech', { auth, method: 'POST', body: Buffer.from('{}'), type: 'application/json' })).status).toBe(404)
  expect((await call('whisper/audio/transcriptions', { auth })).status).toBe(404)
  expect((await call('whisper/../admin/state', { auth })).status).toBe(404)
  expect((await call('other/models', { auth })).status).toBe(404)
  expect(seen.length).toBe(before)
})

test('a semi-trusted machine uses only the services named for it', async () => {
  const before = seen.length
  expect((await call('whisper/models', { auth: `Bearer ${login['kiosk']}` })).status).toBe(403)
  expect(seen.length).toBe(before)
  const { body, type } = multipart(100)
  const res = await call('whisper/audio/transcriptions', { auth: `Bearer ${login['lobby']}`, method: 'POST', body, type })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ text: 'hello from the room' })
})
