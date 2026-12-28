// The page names the answer it has, and the hub says that it still holds (held-answers.ts): what is kept, and for whom.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import type { HubState } from '../web/src/api.ts'
import { changesOf } from '../src/changes.ts'

let hub: Map<string, { tag: string; text: string }>, had: Array<[string, string | null]>
beforeEach(() => {
  vi.resetModules()
  hub = new Map()
  had = []
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const said = new Headers(init.headers).get('x-vocorum-had'), one = hub.get(path)!
    had.push([path, said])
    return said === one.tag ? new Response('same', { headers: { 'content-type': 'application/vnd.vocorum.same', etag: one.tag } })
      : new Response(one.text, { headers: { 'content-type': 'application/json', ...(said !== null && { etag: one.tag }) } })
  })
})
afterEach(() => vi.unstubAllGlobals())
const page = async (id = '31') => {
  const { bindInput } = await import('../web/src/input-owner.ts'), { call } = await import('../web/src/api.ts')
  const as = (id: string) => bindInput({ me: { id }, bot: { id: '20' }, input_guild_id: '12' } as unknown as HubState)
  as(id)
  return { call, as }
}

test('an answer that still holds reads as the one before, each reader with one of its own', async () => {
  hub.set('/client/services', { tag: '"a"', text: '{"services":["one"]}' })
  const { call } = await page()
  const first = await call<{ services: string[] }>('/client/services')
  first.services.push('changed by who read it')
  expect(await call('/client/services')).toEqual({ services: ['one'] })
  hub.set('/client/services', { tag: '"b"', text: '{"services":["two"]}' })
  expect(await call('/client/services')).toEqual({ services: ['two'] })
  expect(await call('/client/services')).toEqual({ services: ['two'] })
  expect(had.map(([, tag]) => tag)).toEqual(['', '"a"', '"a"', '"b"'])
})

test('nothing is kept of the state, of who is signed in, of a change or of another account', async () => {
  const { call, as } = await page()
  for (const path of ['/client/state', '/client/auth/status', '/client/services', '/client/read']) hub.set(path, { tag: '"a"', text: '{"of":1}' })
  for (const path of ['/client/state', '/client/auth/status']) { await call(path); await call(path) }
  await call('/client/read', { method: 'PUT', json: {} })
  expect(had.map(([, tag]) => tag)).toEqual([null, null, null, null, null])
  await call('/client/services')
  as('32')
  await call('/client/services')
  as('31')
  await call('/client/services')
  expect(had.slice(5).map(([, tag]) => tag)).toEqual(['', '', ''])
})

test('no more is kept than a million and a half letters, the longest unused goes first, and no answer is that is long by itself', async () => {
  const { call } = await page(), text = (n: number) => JSON.stringify({ text: 'a'.repeat(n) })
  for (let i = 0; i < 5; i++) hub.set(`/client/channels/${i}/links`, { tag: `"${i}"`, text: text(350_000) })
  hub.set('/client/long', { tag: '"long"', text: text(500_000) })
  const links = (i: number) => call(`/client/channels/${i}/links`)
  for (const i of [0, 1, 2, 3, 0, 4]) await links(i)
  await call('/client/long')
  had.length = 0
  await call('/client/long')
  for (const i of [0, 3, 4, 2]) await links(i)
  expect(had.map(([, tag]) => tag)).toEqual(['', '"0"', '"3"', '"4"', '"2"'])
  had.length = 0
  await links(1)
  expect(had).toEqual([['/client/channels/1/links', '']])
})

test('what differs is put together with the answer it has, and the next change is told from that one', async () => {
  const path = '/client/channels/1/messages', rows = (from: number) => JSON.stringify({ messages: Array.from({ length: 20 }, (_, i) => ({ id: String(from + i), content: `Line ${from + i}, 🌊`, pinned: false })) })
  const texts = [rows(1), rows(3), rows(4), rows(9)], asked: Array<[string | null, string | null]> = []
  let now = 0, way: (changes: string) => [BodyInit, string] = (changes) => [changes, 'application/vnd.vocorum.changes']
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const headers = new Headers(init.headers), had = headers.get('x-vocorum-had')
    asked.push([had, headers.get('x-vocorum-changes')])
    const [body, kind] = had ? way(JSON.stringify(changesOf(texts[Number(had.slice(1, -1))]!, texts[now]!))) : [texts[now]!, 'application/json']
    return new Response(body, { headers: { 'content-type': kind, etag: `"${now}"` } })
  })
  const { call } = await page()
  expect(await call(path)).toEqual(JSON.parse(texts[0]!))
  now = 1
  expect(await call(path)).toEqual(JSON.parse(texts[1]!))
  // The answer of an app that hands it on packed.
  way = (changes) => [new Uint8Array(gzipSync(changes)), 'application/vnd.vocorum.changes+gzip']
  now = 2
  expect(await call(path)).toEqual(JSON.parse(texts[2]!))
  // Broken off on its way and handed on as if it were whole: no answer, and the one it has stays.
  const { ApiError } = await import('../web/src/api.ts')
  now = 3
  for (const cut of [0, 1, 20]) {
    way = (changes) => [changes.slice(0, cut), 'application/vnd.vocorum.changes']
    const refused = await call(path).then(() => null, (error: unknown) => error)
    expect(refused).toBeInstanceOf(ApiError)
    expect((refused as InstanceType<typeof ApiError>).status).toBe(0)
  }
  way = (changes) => [changes, 'application/vnd.vocorum.changes']
  expect(await call(path)).toEqual(JSON.parse(texts[3]!))
  expect(asked).toEqual([['', null], ['"0"', '1'], ['"1"', '1'], ['"2"', '1'], ['"2"', '1'], ['"2"', '1'], ['"2"', '1']])
})
