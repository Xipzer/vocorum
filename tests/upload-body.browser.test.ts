// The Mac app's web view delivers a form that holds a file to the app as an empty body,
// so the client must send every form as bytes with the boundary from the same encoder.

import { afterEach, expect, test, vi } from 'vitest'

type Sent = { url: string; headers: Headers; body: unknown }
let sent: Sent[] = []
const answer = JSON.stringify({ id: '1' })

// A browser's upload goes by a request that says how far it has gone; the app's by fetch, which it takes over.
class Request {
  upload = {}
  status = 200
  responseText = answer
  headers = new Headers()
  url = ''
  onload?: () => void
  open(_method: string, url: string) { this.url = url }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value) }
  send(body: unknown) { sent.push({ url: this.url, headers: this.headers, body }); queueMicrotask(() => this.onload?.()) }
}
afterEach(() => vi.unstubAllGlobals())

test.each(['browser', 'app'])('a file leaves the %s as its own bytes, and a voice note as a form encoded to bytes', async (where) => {
  sent = []
  vi.resetModules()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, ...(where === 'app' && { __TAURI_INTERNALS__: { invoke: () => new Promise(() => {}), transformCallback: () => 0 } }) }))
  vi.stubGlobal('XMLHttpRequest', Request)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (where === 'browser') throw new Error('not by fetch')
    // The app is also asked about itself (/app/info).
    if (init?.method === 'POST') sent.push({ url, headers: new Headers(init.headers), body: init.body })
    return new Response(answer, { headers: { 'content-type': 'application/json' } })
  })
  const { api } = await import('../web/src/api.ts')
  // A file: the bytes are the body (any size, written to disk as they arrive), named in a header.
  await api.upload(new Blob(['abc'], { type: 'audio/webm' }), 'my note.webm')
  const file = sent[0]!
  expect(file.url).toBe('/client/uploads')
  expect([file.headers.get('content-type'), file.headers.get('x-filename')]).toEqual(['audio/webm', 'my%20note.webm'])
  if (where === 'app') expect(file.body).toBeInstanceOf(ArrayBuffer)
  expect(await new Response(file.body as BodyInit).text()).toBe('abc')
  // A voice note: a form, sent as bytes with its own boundary.
  sent = []
  await api.upload(new Blob(['abc'], { type: 'audio/webm' }), 'note.webm', { durationSecs: 2, waveform: 'AAAA' })
  const { url, headers, body } = sent[0]!
  expect(url).toBe('/client/uploads')
  expect(body).toBeInstanceOf(ArrayBuffer)
  const type = headers.get('content-type')!
  expect(type).toMatch(/^multipart\/form-data; boundary=/)
  const form = await new Response(body as ArrayBuffer, { headers: { 'content-type': type } }).formData()
  expect((form.get('file') as File).size).toBe(3)
  expect(form.get('voice')).toBe('1')
})
