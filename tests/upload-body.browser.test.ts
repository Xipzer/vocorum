// The Mac app's web view delivers a form that holds a file to the app as an empty body,
// so the client must send every form as bytes with the boundary from the same encoder.

import { expect, test, vi } from 'vitest'

test('a file leaves the client as its own bytes, and a voice note as a form encoded to bytes', async () => {
  const sent: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return new Response(JSON.stringify({ id: '1' }), { headers: { 'content-type': 'application/json' } })
  })
  const { api } = await import('../web/src/api.ts')
  // A file: the bytes are the body (any size, written to disk as they arrive), named in a header.
  await api.upload(new Blob(['abc'], { type: 'audio/webm' }), 'my note.webm')
  const file = sent[0]!
  expect(file.url).toBe('/client/uploads')
  const headers = new Headers(file.init.headers)
  expect([headers.get('content-type'), headers.get('x-filename')]).toEqual(['audio/webm', 'my%20note.webm'])
  expect(await new Response(file.init.body as BodyInit).text()).toBe('abc')
  // A voice note: a form, sent as bytes with its own boundary.
  sent.length = 0
  await api.upload(new Blob(['abc'], { type: 'audio/webm' }), 'note.webm', { durationSecs: 2, waveform: 'AAAA' })
  const { url, init } = sent[0]!
  expect(url).toBe('/client/uploads')
  expect(init.body).toBeInstanceOf(ArrayBuffer)
  const type = new Headers(init.headers).get('content-type')!
  expect(type).toMatch(/^multipart\/form-data; boundary=/)
  const form = await new Response(init.body as ArrayBuffer, { headers: { 'content-type': type } }).formData()
  expect((form.get('file') as File).size).toBe(3)
  expect(form.get('voice')).toBe('1')
  vi.unstubAllGlobals()
})
