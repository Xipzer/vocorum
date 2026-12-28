// What differs between two answers to the same question (src/changes.ts): put together again it is the new one to the letter.
import { randomBytes } from 'node:crypto'
import type http from 'node:http'
import v8 from 'node:v8'
import vm from 'node:vm'
import { expect, test } from 'vitest'
import { changesOf, withChanges } from '../src/changes.ts'
import { CHANGED, endJson, SAME } from '../src/http.ts'

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}
const WORDS = ['harbour', 'boats, nets and rope', '', '🌊🚤', '"quoted", \\ and \n a line', 'tide,,,', '👩‍👩‍👧', 'ß', '\ud83c', '\u2028', '0', '[1,2]']
const message = (i: number, says: string) => ({
  id: String(700_000_000_000_000_000n + BigInt(i) * 4_194_304_007n), type: 0, content: says, channel_id: '700000000000000001', timestamp: new Date(1_600_000_000_000 + i * 61_000).toISOString(),
  edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], reactions: i % 7 ? [] : [{ emoji: { id: null, name: '🌊' }, count: i % 5, me: false }],
  pinned: false, flags: 0, components: [], author: { id: String(41 + (i % 3)), username: `sam${i % 3}`, avatar: null, bot: i % 3 === 0 },
})
const again = (before: string, now: string) => withChanges(before, JSON.parse(JSON.stringify(changesOf(before, now))))

test('any two answers: what differs makes the new one of the old one', () => {
  const next = seeded(20), upTo = (n: number) => Math.floor(next() * n), word = () => WORDS[upTo(WORDS.length)]!
  const rows: Array<(i: number) => unknown> = [(i) => message(i, `${word()} ${word()}`), (i) => i % 4, word, () => ({}), () => 'the same row', () => [null, true, [word()]]]
  let made = 0
  for (let round = 0; round < 150; round++) {
    const row = rows[round % rows.length]!, whole = (list: unknown[]) => JSON.stringify(round % 2 ? { messages: list, more: list.length > 9 } : list)
    let list: unknown[] = Array.from({ length: upTo(40) }, () => row(made++)), before = whole(list)
    for (let edits = 0; edits < 6; edits++) {
      const at = upTo(list.length), other = upTo(list.length), kind = upTo(6)
      if (kind === 0) list = [...list, ...Array.from({ length: 1 + upTo(3) }, () => row(made++))]
      else if (kind === 1) list = list.slice(1 + upTo(3))
      else if (kind === 2 && list.length) list = list.with(at, typeof list[at] === 'object' ? { ...list[at], content: word(), pinned: true } : word())
      else if (kind === 3 && list.length) list = list.with(at, list[other]).with(other, list[at])
      else if (kind === 4 && list.length) list = list.toSpliced(at, 0, list[other], list[other])
      else if (kind === 5) list = next() < 0.2 ? [] : list.toReversed()
      const now = whole(list)
      if (again(before, now) !== now) expect(again(before, now)).toBe(now)
      if (edits % 2) before = now
    }
  }
})

test('texts without a comma, empty ones, and the same one twice', () => {
  const texts = ['', ',', ',,,,,', 'a', '{"text":"no comma"}', '🌊', 'a,b,c,d', 'a,b,c,d,', 'a,a,a,a,a,a,a,a', JSON.stringify([message(1, ''), message(1, '')])]
  for (const before of texts) for (const now of texts) expect(again(before, now)).toBe(now)
  expect(changesOf('a', '')).toEqual([])
  const list = JSON.stringify(Array.from({ length: 30 }, (_, i) => message(i, 'the same words')))
  expect(changesOf(list, list)).toHaveLength(1)
})

test('of a page of fifty messages with two new ones little more than the two is said', () => {
  const page = (from: number) => JSON.stringify({ messages: Array.from({ length: 50 }, (_, i) => message(from + i, `Line ${from + i}, about the ${WORDS[(from + i) % WORDS.length]}`)) })
  const before = page(100), now = page(102), changes = JSON.stringify(changesOf(before, now))
  expect(withChanges(before, JSON.parse(changes))).toBe(now)
  expect(changes.length).toBeLessThan(now.length / 5)
  expect(changes.length).toBeLessThan(2.5 * now.length / 50)
})

test('the hub keeps eight million bytes of answers and no more, the longest unnamed go first', async () => {
  const get = (text: string, had = '') => new Promise<{ kind: string; tag: string }>((resolve) => {
    let head: Record<string, string> = {}
    const req = { method: 'GET', headers: { 'accept-encoding': 'br', 'x-vocorum-had': had, 'x-vocorum-changes': '1' } }
    endJson({ req, writeHead: (_: number, said: Record<string, string>) => { head = said }, end: () => resolve({ kind: head['content-type']!, tag: head['etag']! }) } as unknown as http.ServerResponse, 200, text)
  })
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void, bytes = () => { gc(); return process.memoryUsage().arrayBuffers }, began = bytes()
  const page = (from: number) => JSON.stringify(Array.from({ length: 20 }, (_, i) => message(from + i, `Line ${from + i}`)))
  const named = await get(page(0)), left = await get(page(500))
  // Short ones take what they are long, and not the room they were packed in.
  await Promise.all(Array.from({ length: 1000 }, (_, i) => get(page(1000 + i))))
  await expect.poll(() => bytes() - began).toBeLessThan(8_000_000)
  expect((await get(page(501), left.tag)).kind).toBe(CHANGED)
  for (let i = 0; i < 100; i++) {
    await get(JSON.stringify(randomBytes(100_000).toString('base64')))
    if (i % 10 === 0) expect((await get(page(0), named.tag)).kind).toBe(SAME)
  }
  await expect.poll(() => bytes() - began).toBeLessThan(12_000_000)
  expect((await get(page(1), named.tag)).kind).toBe(CHANGED)
  expect((await get(page(501), left.tag)).kind).toBe('application/json')
})
