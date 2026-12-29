// The page names the answer it has, and the hub says that it still holds (held-answers.ts): what is kept, and for whom.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import type { HubState } from '../web/src/api.ts'
import { changesOf, CUT } from '../src/changes.ts'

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

test('what a page asks before it knows whose it is, is kept for the first account and for no other', async () => {
  const begins = async () => {
    vi.resetModules()
    had.length = 0
    const { bindInput } = await import('../web/src/input-owner.ts'), { call } = await import('../web/src/api.ts')
    return { call, as: (id: string) => bindInput({ me: { id }, bot: { id: '20' }, input_guild_id: '12' } as unknown as HubState) }
  }
  hub.set('/client/services', { tag: '"a"', text: '{"of":1}' })
  // Answered before it is known, and after.
  let { call, as } = await begins()
  await call('/client/services')
  as('31')
  await call('/client/services')
  expect(had.map(([, tag]) => tag)).toEqual(['', '"a"'])
  ;({ call, as } = await begins())
  const late = call('/client/services')
  as('31')
  await late
  await call('/client/services')
  expect(had.map(([, tag]) => tag)).toEqual(['', '"a"'])
  // Another one by then.
  ;({ call, as } = await begins())
  const later = call('/client/services')
  as('31')
  as('32')
  await later
  await call('/client/services')
  expect(had.map(([, tag]) => tag)).toEqual(['', ''])
  ;({ call, as } = await begins())
  await call('/client/services')
  as('31')
  as('32')
  await call('/client/services')
  expect(had.map(([, tag]) => tag)).toEqual(['', ''])
})

test('no more is kept than a million and a half letters, the longest unused goes first, and no answer is that is long by itself', async () => {
  vi.stubGlobal('CompressionStream', undefined)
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

test('what is kept is packed once nothing else is to do: millions of letters of chats are all told from what the page has', async () => {
  const { call } = await page(), path = (i: number) => `/client/channels/${i}/messages?limit=50`
  const chat = (i: number) => ({ messages: Array.from({ length: 1000 }, (_, n) => ({ id: String(i * 1000 + n), content: `Message ${n} of chat ${i}, with a few words more – as they are written` })) })
  for (let i = 0; i < 30; i++) {
    hub.set(path(i), { tag: `"${i}"`, text: JSON.stringify(chat(i)) })
    await call(path(i))
    await new Promise((done) => setTimeout(done, 60))
  }
  expect([...hub.values()].reduce((n, { text }) => n + text.length, 0)).toBeGreaterThan(2_500_000)
  had.length = 0
  for (let i = 0; i < 30; i++) expect(await call(path(i))).toEqual(chat(i))
  // And once more, from what stayed packed.
  for (let i = 0; i < 30; i++) expect(await call(path(i))).toEqual(chat(i))
  expect(had.map(([, tag]) => tag)).toEqual([...hub.values(), ...hub.values()].map(({ tag }) => tag))
})

test('what differs time after time is told from what is packed, and put together right however often', async () => {
  const path = '/client/channels/1/messages?limit=50', rows = (from: number) => JSON.stringify({ messages: Array.from({ length: 200 }, (_, i) => ({ id: String(from + i), content: `Message ${from + i}, with a few words more – as they are written` })) })
  const texts: string[] = Array.from({ length: 20 }, (_, i) => rows(1 + i * 3)), sizes: number[] = []
  let now = 0
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const said = new Headers(init.headers).get('x-vocorum-had'), changes = said ? JSON.stringify(changesOf(texts[Number(said.slice(1, -1))]!, texts[now]!)) : undefined
    sizes.push((changes ?? texts[now]!).length)
    return new Response(changes ?? texts[now]!, { headers: { 'content-type': changes ? 'application/vnd.vocorum.changes' : 'application/json', etag: `"${now}"` } })
  })
  const { call } = await page()
  for (; now < texts.length; now++) {
    expect(await call(path)).toEqual(JSON.parse(texts[now]!))
    if (now % 9 === 0) await new Promise((done) => setTimeout(done, 80))
  }
  expect(Math.max(...sizes.slice(1))).toBeLessThan(sizes[0]! / 10)
})

test('the newest page of a chat is told from the last answer in whatever words it was asked for, and an older page only from itself', async () => {
  const { call } = await page(), chat = '/client/channels/40/messages?limit=50'
  const all = [`${chat}&read=7&jobs=1`, chat, `${chat}&read=9`, `${chat}&before=7`, `${chat}&after=7`, `${chat}&thread_card=1`, '/client/channels/41/messages?limit=50', '/client/channels/40/messages?limit=100']
  all.forEach((path, i) => hub.set(path, { tag: `"${i}"`, text: JSON.stringify({ messages: [i] }) }))
  for (const path of all) expect(await call(path)).toEqual({ messages: [all.indexOf(path)] })
  expect(had.map(([, tag]) => tag)).toEqual(['', '"0"', '"1"', '', '', '', '', ''])
  had.length = 0
  for (const path of all) await call(path)
  expect(had.map(([, tag]) => tag)).toEqual(['"2"', '"0"', '"1"', '"3"', '"4"', '"5"', '"6"', '"7"'])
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

test('a page that moves to a new version hands them to the next one: for the same person, once, and not what was asked ahead without them', async () => {
  const session = new Map<string, string>()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) })
  const chat = (i: number) => `/client/channels/${i}/messages?limit=50`, text = (i: number) => JSON.stringify({ messages: Array.from({ length: 300 }, (_, n) => `Message ${n} of chat ${i} – as written`) })
  for (const i of [1, 2]) hub.set(chat(i), { tag: `"${i}"`, text: text(i) })
  const before = async () => {
    vi.resetModules()
    const { call } = await page()
    for (const i of [1, 2]) await call(chat(i))
    await new Promise((done) => setTimeout(done, 150))
    ;(await import('../web/src/held-answers.ts')).handOver()
    vi.resetModules()
    had.length = 0
  }
  await before()
  // Before it knows whose it is, too.
  const { call } = await import('../web/src/api.ts')
  expect(await call(chat(1))).toEqual(JSON.parse(text(1)))
  const { bindInput } = await import('../web/src/input-owner.ts')
  bindInput({ me: { id: '31' }, bot: { id: '20' }, input_guild_id: '12' } as unknown as HubState)
  await call(chat(2))
  expect(had.map(([, tag]) => tag)).toEqual(['"1"', '"2"'])
  expect(session.size).toBe(0)

  await before()
  const other = await page('32')
  for (const i of [1, 2]) await other.call(chat(i))
  expect(had.map(([, tag]) => tag)).toEqual(['', ''])

  await before()
  // Taken as the page begins, also by one on which nobody is signed in.
  expect(session.size).toBe(1)
  vi.resetModules()
  await import('../web/src/api.ts')
  expect(session.size).toBe(0)

  // Another version may cut a text otherwise.
  await before()
  session.set('held:handed', JSON.stringify([...JSON.parse(session.get('held:handed')!).slice(0, 3), '0']))
  const newer = await page()
  await newer.call(chat(1))
  expect(had).toEqual([[chat(1), '']])
  expect(readFileSync(new URL('../web/public/theme.js', import.meta.url), 'utf8')).toContain(`handed[3] === '${CUT}'`)

  // One that cannot be read is asked for whole the next time.
  await before()
  const [whose, all, who, cut] = JSON.parse(session.get('held:handed')!)
  session.set('held:handed', JSON.stringify([whose, all.map(([path, tag]: string[]) => [path, tag, btoa('broken')]), who, cut]))
  const broken = await page()
  await expect(broken.call(chat(1))).rejects.toThrow()
  expect(await broken.call(chat(1))).toEqual(JSON.parse(text(1)))

  await before()
  vi.stubGlobal('askedAhead', { [`${chat(1)}&read=5&jobs=1`]: { headers: { 'x-vocorum-had': '' } }, [`${chat(2)}&read=5&jobs=1`]: { headers: { 'x-vocorum-had': '"2"' } } })
  const next = await page()
  for (const i of [1, 2]) await next.call(chat(i))
  expect(had.map(([, tag]) => tag)).toEqual(['', '"2"'])
})
