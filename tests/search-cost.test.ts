// What a search reads. All searches wait for one thread (aside.ts), so
// a search that reads every message of every chat holds up the next: at 650k messages each
// Media, Files, Links or Pins tab did for half a second, and Search asks for media as it opens.
// Here: a tab reads its own kind, words in a thread are looked for among that thread's messages,
// and what comes back is what reading everything would give.

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startTestHub } from './helpers.ts'
import { parseQuery, snippet } from '../src/search.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub() })
afterAll(() => t.cleanup())

const DAY = 86_400_000
const START = Date.parse('2026-03-01T00:00:00Z')
const WORDS = ['harbour', 'harvest', 'tram', 'orchard', 'pear', 'timetable']
type Made = { id: string; channel: string; author: string; bot: boolean; ts: number; words: string[]; kinds: Set<string> }
const made: Made[] = []
// Twelve threads, each a day or two long, beside two channels that ran through it all.
const chats = ['501', '502', ...Array.from({ length: 12 }, (_, i) => String(601 + i))]
let seed = 7
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647

beforeAll(async () => {
  // Its rows are of no message: written once the hub has looked through what it had at its start.
  await t.hub.search.flush()
  const kinds = ['has_file', 'has_image', 'has_video', 'has_voice', 'has_link', 'pinned'] as const
  const db = t.hub.store.db
  for (let i = 0; i < 4000; i++) {
    const thread = rnd() < 0.5 ? Math.floor(rnd() * 12) : -1
    const channel = thread < 0 ? chats[rnd() < 0.5 ? 0 : 1]! : chats[2 + thread]!
    const ts = START + Math.floor((thread < 0 ? rnd() * 24 : thread * 2 + rnd() * 2) * DAY)
    const id = String((BigInt(ts - 1420070400000) << 22n) + BigInt(i))
    made.push({ id, channel, ts, author: rnd() < 0.3 ? '71' : '72', bot: rnd() < 0.8, words: WORDS.filter(() => rnd() < 0.3), kinds: new Set(kinds.filter(() => rnd() < 0.04)) })
  }
  await db.batch(made.flatMap((m) => [
    { sql: 'INSERT INTO message_index (id, channel_id, author_id, bot, ts, has_file, has_image, has_video, has_voice, has_link, pinned) VALUES (CAST(? AS INTEGER), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', args: [m.id, m.channel, m.author, m.bot ? 1 : 0, m.ts, ...kinds.map((k) => (m.kinds.has(k) ? 1 : 0))] },
    { sql: 'INSERT INTO message_fts (rowid, body) VALUES (CAST(? AS INTEGER), ?)', args: [m.id, m.words.join(' ')] },
  ]), 'write')
  made.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1))
}, 60_000)

type Options = Omit<Parameters<typeof t.hub.search.search>[1], 'userId' | 'channels'>
const search = (q: string, channels: string[], options: Options = {}) => t.hub.search.search(q, { userId: '71', channels: new Set(channels), ...options })
// The plans of what a search asked of the index.
async function plans(q: string, channels: string[]) {
  const db = t.hub.store.db, asked = vi.spyOn(db, 'executeAside')
  await search(q, channels)
  const reads = asked.mock.calls.map(([s]) => s as { sql: string; args?: never[] }).filter((s) => typeof s === 'object' && /AS message_id|count\(\*\) n FROM/.test(s.sql))
  asked.mockRestore()
  expect(reads.length).toBeGreaterThan(0)
  return Promise.all(reads.map(async ({ sql, args }) => (await db.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows.map((r) => String(r['detail'])).join(' | ')))
}

test.each([
  ['has:file', 'attached'], ['has:image', 'attached'], ['has:video', 'attached'], ['has:media', 'attached'], ['has:attachment', 'attached'],
  ['has:link', 'linked'], ['has:pin', 'pinned'],
])('%s reads the rows of its kind, not every chat', async (q, own) => {
  for (const plan of await plans(q, chats)) {
    expect(plan).toContain(`SCAN i USING INDEX message_index_${own}`)
  }
})

test('a kind in one small chat reads that chat, not every one of its kind', async () => {
  const named = vi.spyOn(t.hub.threadNames, 'everCalled').mockReturnValue(['601'])
  const found = await search('has:media in:harbour', chats)
  for (const plan of await plans('has:media in:harbour', chats)) expect(plan).toContain('SEARCH i USING INDEX message_index_channel')
  named.mockRestore()
  expect(found.results.map((r) => r.messageId)).toEqual(made.filter((m) => m.channel === '601' && (m.kinds.has('has_image') || m.kinds.has('has_video'))).map((m) => m.id))
})

test('words in one thread are looked for between its first and last message', async () => {
  // `><` in an FTS5 plan: bounded below and above by row id.
  for (const plan of await plans('tram', ['605'])) expect(plan).toMatch(/SCAN f VIRTUAL TABLE INDEX \d+:[^|]*></)
})

test('a page far past the count reads that page, not every match before it', async () => {
  const db = t.hub.store.db, asked = vi.spyOn(db, 'executeAside')
  const found = await search('tram', chats, { offset: 1_000_000 })
  const rows = await Promise.all(asked.mock.results.map(async (r) => ((await r.value) as { rows: unknown[] }).rows.length))
  const limits = asked.mock.calls.map(([s]) => s as { sql: string; args: unknown[] }).filter((s) => /AS message_id/.test(s.sql)).map((s) => s.args.at(-2))
  asked.mockRestore()
  expect(found.results).toEqual([])
  expect(Math.max(...rows)).toBeLessThanOrEqual(5000)
  expect(limits).toEqual([5000, 25])
})

test('what comes back is what reading every message gives', async () => {
  const day = (n: number) => new Date(START + n * DAY).toISOString().slice(0, 10)
  const has = (m: Made, ...k: string[]) => k.some((x) => m.kinds.has(x))
  const cases: Array<[string, (m: Made) => boolean]> = [
    ['tram', (m) => m.words.includes('tram')],
    ['har', (m) => m.words.includes('harbour') || m.words.includes('harvest')],
    ['tram pear', (m) => m.words.includes('tram') && m.words.includes('pear')],
    ['tram has:media', (m) => m.words.includes('tram') && has(m, 'has_image', 'has_video')],
    ['tram author:user', (m) => m.words.includes('tram') && !m.bot],
    [`tram during:${day(5)}`, (m) => m.words.includes('tram') && m.ts >= START + 5 * DAY && m.ts < START + 6 * DAY],
    [`tram before:${day(3)}`, (m) => m.words.includes('tram') && m.ts < START + 3 * DAY],
    [`after:${day(20)}`, (m) => m.ts >= START + 21 * DAY],
    ['nowhere', () => false],
    ['has:file', (m) => has(m, 'has_file')],
    ['has:media', (m) => has(m, 'has_image', 'has_video')],
    ['has:attachment', (m) => has(m, 'has_file', 'has_image', 'has_video', 'has_voice')],
    ['has:link has:pin', (m) => has(m, 'has_link') && has(m, 'pinned')],
    [`has:link after:${day(10)}`, (m) => has(m, 'has_link') && m.ts >= START + 11 * DAY],
  ]
  for (const within of [chats, ['501'], ['605'], ['602', '603'], ['999']]) for (const [q, holds] of cases) for (const order of ['newest', 'oldest'] as const) {
    const want = made.filter((m) => within.includes(m.channel) && holds(m)).map((m) => m.id)
    if (order === 'oldest') want.reverse()
    for (const offset of [0, 25, 700]) {
      const found = await search(q, within, { order, offset })
      expect({ q, within: within.length, order, offset, total: found.total, ids: found.results.map((r) => r.messageId) })
        .toEqual({ q, within: within.length, order, offset, total: want.length, ids: want.slice(offset, offset + 25) })
    }
  }
  // Any word that is not a filter's own keeps finding nothing alone, and is left out beside words.
  expect((await search('has:nothing-known', chats)).total).toBe(0)
  expect((await search('tram has:nothing-known', ['605'])).total).toBe((await search('tram', ['605'])).total)
}, 60_000)

// An agent's message can be 90,000 characters long, and a page has 25 of them.
test('the words shown for a hit are cut without reading the rest of a long message', () => {
  const long = `${'vor '.repeat(300)}Größe ${'später '.repeat(15_000)}`
  const folded = vi.spyOn(String.prototype, 'normalize')
  const shown = snippet(long, parseQuery('größe'))
  const reads = folded.mock.calls.length
  folded.mockRestore()
  expect(shown).toBe(`…vor vor vor vor **Größe** ${'später '.repeat(11).trim()}…`)
  expect(reads).toBeLessThan(40)
})
