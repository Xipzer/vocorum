// The app's one line to the hub is full, and it answers a small question itself: no connection. That is a wait, not a failure.
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HubState } from '../web/src/api.ts'
import type { LoadRecord } from '../web/src/load-record.ts'

const LOST = "Can't reach the hub. Check the connection and try again."
const full = (reason: string | null = null) => new Response(JSON.stringify({ error: LOST, reason }), { status: 502 })
let answers: Array<() => Response>, asked: string[], packs: Array<string | null>
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  asked = []
  packs = []
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), clearTimeout: (t: number) => clearTimeout(t) }))
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { asked.push(path); packs.push(new Headers(init?.headers).get('x-vocorum-packed')); return (answers.length > 1 ? answers.shift()! : answers[0]!)() })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const hub = (id: string) => ({ me: { id }, bot: { id: '20' }, input_guild_id: '12' }) as unknown as HubState
async function page(away = false) {
  const { bindInput } = await import('../web/src/input-owner.ts')
  bindInput(hub('31'))
  const at = await import('../web/src/api.ts'), record = await import('../web/src/load-record.ts'), told: LoadRecord[] = [], is = { away }
  at.awayBy(() => is.away)
  record.onLoadRecord((r) => told.push(r))
  return { bindInput, told, is, seen: record.errorSeen, ...at }
}
const outcome = (p: Promise<unknown>) => { const o: { found?: unknown; failed?: number } = {}; p.then((v) => { o.found = v }, (e: { status: number }) => { o.failed = e.status }); return o }

test.each([null, 'no-connection'])('is asked again until it has its turn, and only the wait is told (reason %s)', async (reason) => {
  answers = [() => full(reason), () => full(reason), () => new Response('{"found":1}')]
  const { call, told } = await page(), it = outcome(call('/client/search?q=heron'))
  await vi.advanceTimersByTimeAsync(5000)
  expect(it).toEqual({ found: { found: 1 } })
  expect(asked).toHaveLength(3)
  expect(told).toMatchObject([{ k: 'load-wait', s: 'line', c: 3 }])
})

test('fails at once with the hub away, and as it goes away', async () => {
  answers = [() => full()]
  const { call, is, told, seen } = await page(true)
  const first = outcome(call('/client/search?q=heron'))
  await vi.advanceTimersByTimeAsync(0)
  expect(first).toEqual({ failed: 502 })
  expect(asked).toHaveLength(1)
  seen({} as Element)
  expect(told).toMatchObject([{ k: 'load-error', s: 'away', c: 1 }])
  is.away = false
  const second = outcome(call('/client/search?q=heron'))
  await vi.advanceTimersByTimeAsync(3000)
  expect(second).toEqual({})
  is.away = true
  await vi.advanceTimersByTimeAsync(4000)
  expect(second).toEqual({ failed: 502 })
})

test("what the hub itself answers is an answer, and a change or a look whether the hub is there goes once", async () => {
  const { call, fetchFile } = await page()
  for (const [status, body] of [[502, { error: 'Studio did not answer.' }], [502, { error: LOST, reason: 'machine-away' }], [500, { error: LOST }], [404, { error: 'Unknown message' }]] as const) {
    answers = [() => new Response(JSON.stringify(body), { status })]
    asked = []
    const it = outcome(call('/client/search?q=heron')), file = fetchFile('/attachments/1/a.png')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(it).toEqual({ failed: status })
    expect((await file).status).toBe(status)
    expect(asked).toHaveLength(2)
  }
  answers = [() => full()]
  asked = []
  const all = [outcome(call('/client/auth/status', { once: true })), outcome(call('/app/x', { method: 'POST' }))]
  await vi.advanceTimersByTimeAsync(20_000)
  expect(all).toEqual([{ failed: 502 }, { failed: 502 }])
  expect(asked).toHaveLength(2)
})

test('goes at once as the hub is back, and starts anew with the short pauses', async () => {
  answers = [() => full(), () => full(), () => full(), () => full(), () => full(), () => new Response('{"found":1}')]
  const { call, lineLost, lineBack, told } = await page(), it = outcome(call('/client/search?q=heron'))
  lineLost()
  // Asked at 0, 500, 1500 and 3500 ms; the next would come at 7500.
  await vi.advanceTimersByTimeAsync(3600)
  expect(asked).toHaveLength(4)
  lineBack()
  await vi.advanceTimersByTimeAsync(0)
  expect(asked).toHaveLength(5)
  // Not there yet for this one after all: again after half a second, not after four.
  await vi.advanceTimersByTimeAsync(500)
  expect(it).toEqual({ found: { found: 1 } })
  expect(told).toMatchObject([{ k: 'load-wait', c: 6, ms: 4100 }])
  // Nobody pauses any more: nothing is asked again.
  lineBack()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(asked).toHaveLength(6)
})

test('ends with its asker: called off, another account, and after three minutes', async () => {
  answers = [() => full()]
  const { bindInput, call } = await page(), stop = new AbortController()
  const off = outcome(call('/client/a', { signal: stop.signal })), late = outcome(call('/client/b'))
  await vi.advanceTimersByTimeAsync(1000)
  stop.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(off).toHaveProperty('failed')
  await vi.advanceTimersByTimeAsync(170_000)
  expect(late).toEqual({})
  await vi.advanceTimersByTimeAsync(20_000)
  expect(late).toEqual({ failed: 502 })
  const other = outcome(call('/client/c'))
  await vi.advanceTimersByTimeAsync(100)
  bindInput(hub('32'))
  answers = [() => new Response('{"found":1}')]
  await vi.advanceTimersByTimeAsync(5000)
  expect(other).toEqual({ failed: 502 })
})

test('a packed answer is unpacked by the page, and one cut short is a lost connection', async () => {
  const bytes = gzipSync(JSON.stringify({ found: 'words '.repeat(500) })), type = { headers: { 'content-type': 'application/gzip' } }
  answers = [() => new Response(bytes, type), () => new Response(bytes.subarray(0, bytes.length - 12), type)]
  vi.useRealTimers()
  const { call } = await page(true)
  expect(await call('/client/search?q=heron')).toEqual({ found: 'words '.repeat(500) })
  await expect(call('/client/search?q=heron')).rejects.toMatchObject({ status: 0, message: LOST })
})

test('an app that cannot unpack what came whole is asked for plain answers from then on', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} })
  answers = [() => new Response('{}')]
  vi.useRealTimers()
  const { call } = await page()
  // What the app's own part of the page asks as it starts is no question to the hub.
  packs = []
  answers = [() => new Response('no gzip', { headers: { 'content-type': 'application/gzip' } }), () => new Response('{"found":1}')]
  expect(await call('/client/search?q=heron')).toEqual({ found: 1 })
  expect(await call('/client/search?q=heron')).toEqual({ found: 1 })
  expect(packs).toEqual(['gzip', null, null])
})

const broken = (): Response => { throw new TypeError('Failed to fetch') }
const half = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"found":')); setTimeout(() => c.error(new TypeError('network error')), 10) } }))
const short = () => new Response('{"found":')
const none = () => new Response('')
test.each([['before its first byte', broken], ['within its headers', none], ['in the middle', half], ['in the middle, unsaid', short]] as const)('an answer that broke off %s is asked for once more, and only then is it an error', async (_, cut) => {
  answers = [cut, () => new Response('{"found":1}')]
  const { call, told, seen } = await page(), it = outcome(call('/client/search?q=heron'))
  await vi.advanceTimersByTimeAsync(2000)
  expect(it).toEqual({ found: { found: 1 } })
  expect(asked).toHaveLength(2)
  expect(told).toMatchObject([{ k: 'load-wait', s: 'cut', c: 2 }])
  answers = [cut]
  asked = []
  const twice = outcome(call('/client/search?q=heron'))
  await vi.advanceTimersByTimeAsync(900)
  expect(twice).toEqual({ failed: 0 })
  expect(asked).toHaveLength(2)
  seen({} as Element)
  expect(told.at(-1)).toMatchObject({ k: 'load-error', s: 'cut', c: 2 })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(asked).toHaveLength(2)
})

test('a hub that refuses as it starts again, in a browser: what was asked waits for it, or until the app says that it is away', async () => {
  answers = [broken]
  const { awayBy, call, is, lineBack } = await page()
  awayBy(() => is.away, () => true)
  const it = outcome(call('/client/inbox'))
  await vi.advanceTimersByTimeAsync(2900)
  expect(it, 'said to have failed as the hub restarted').toEqual({})
  answers = [() => new Response('{"found":1}')]
  lineBack()
  await vi.advanceTimersByTimeAsync(0)
  expect(it, 'it went on waiting though the hub was back').toEqual({ found: { found: 1 } })
  answers = [broken]
  const left = outcome(call('/client/inbox'))
  await vi.advanceTimersByTimeAsync(3000)
  is.away = true
  await vi.advanceTimersByTimeAsync(4000)
  expect(left).toEqual({ failed: 0 })
})

test('an answer that broke off is not asked for again by a change, a look whether the hub is there, one called off, or with the hub away', async () => {
  answers = [half]
  const { call, is } = await page(), stop = new AbortController()
  const all = [outcome(call('/client/x', { method: 'PUT', json: {} })), outcome(call('/client/x', { method: 'DELETE' })), outcome(call('/client/auth/status', { once: true })), outcome(call('/client/a', { signal: stop.signal }))]
  await vi.advanceTimersByTimeAsync(100)
  stop.abort()
  await vi.advanceTimersByTimeAsync(20_000)
  for (const one of all) expect(one).toHaveProperty('failed')
  expect(asked).toHaveLength(4)
  is.away = true
  expect(outcome(call('/client/b'))).toEqual({})
  await vi.advanceTimersByTimeAsync(20_000)
  expect(asked).toHaveLength(5)
})

test('a file read whole is asked for once more where its bytes broke off, and a page of HTML in place of an answer is not', async () => {
  answers = [half, () => new Response('all of it', { headers: { 'content-type': 'text/plain' } })]
  const { call, wholeFile } = await page()
  const file = wholeFile('/attachments/1/a.txt')
  await vi.advanceTimersByTimeAsync(2000)
  expect(await (await file).text()).toBe('all of it')
  expect((await file).headers.get('content-type')).toBe('text/plain')
  answers = [() => new Response('<!doctype html>')]
  asked = []
  const html = outcome(call('/client/unknown'))
  await vi.advanceTimersByTimeAsync(5000)
  expect(html).toHaveProperty('failed')
  expect(asked).toHaveLength(1)
})
