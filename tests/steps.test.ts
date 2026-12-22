import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import type { Message } from '../web/src/api.ts'
import { sentAt } from '../web/src/per-message.ts'
import { isRetryOnly } from '../web/src/resume.ts'
import { isToolOnly, stepEntries, stepLines, stepText, thoughtStep, wholeSteps } from '../web/src/steps.ts'

const fixture: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/kimaki-steps.json'), 'utf8'))
const bot = (content: string, i: number) => ({ id: String(i), content, author: { id: '1', username: 'kimaki', bot: true }, attachments: [], embeds: [], components: [], timestamp: '2026-08-01T10:00:00Z', type: 0 }) as unknown as Message

for (const [era, contents] of Object.entries(fixture)) {
  test(`tool lines written ${era} fold into one run between the agent's text`, () => {
    const messages = contents.map(bot)
    expect(messages.map(isToolOnly)).toEqual([false, true, true, true, true, true, false])
    const lines = stepLines(messages.slice(1, 6))
    expect(lines).toHaveLength(6)
    expect(lines.every((l) => l.startsWith('-# '))).toBe(true)
    expect(stepText(lines.at(-1)!)).toMatch(/^(bash|shell) Run the map check again$/)
  })
}

test('text, attachments and messages from people are never steps', () => {
  expect(isToolOnly(bot('┣ bash _ls_\nThen the summary.', 0))).toBe(false)
  expect(isToolOnly(bot('Bullet ┣ in prose', 0))).toBe(false)
  expect(isToolOnly({ ...bot('┣ bash _ls_', 0), author: { id: '2', username: 'alice' } } as unknown as Message)).toBe(false)
  expect(isToolOnly({ ...bot('┣ bash _ls_', 0), attachments: [{ id: '1', filename: 'a.png' }] } as unknown as Message)).toBe(false)
})

test('thinking and thought lines are steps in the same run, in the order they come', () => {
  const messages = ['Checking the cache.', '-# ┣ shell _List the cache_', '-# thought · 34s · Check the cache first', '-# ┣ read _cache.ts_', '-# thinking · 12s · Compare the two keys', 'The keys differ.'].map(bot)
  expect(messages.map(isToolOnly)).toEqual([false, true, true, true, true, false])
  expect(stepLines(messages.slice(1, 5)).map(thoughtStep)).toEqual([null, { live: false, seconds: 34, headline: 'Check the cache first' }, null, { live: true, seconds: 12, headline: 'Compare the two keys' }])
})

test('thought lines without a headline, with odd spacing, in italics or in the old bare form', () => {
  const read = (line: string) => (isToolOnly(bot(line, 0)) ? thoughtStep(line) : 'not a step')
  expect(read('-# thought · 34s')).toEqual({ live: false, seconds: 34, headline: '' })
  expect(read('-#   thought·34s·  Check  the cache ')).toEqual({ live: false, seconds: 34, headline: 'Check the cache' })
  expect(read('-# thought  ·  34 s  ·  Check · then write')).toEqual({ live: false, seconds: 34, headline: 'Check · then write' })
  expect(read('-# *thought · 5s · Check `cache.ts`*')).toEqual({ live: false, seconds: 5, headline: 'Check cache.ts' })
  expect(read('-# thinking')).toEqual({ live: true, seconds: null, headline: '' })
  expect(read('-# *thinking*')).toEqual({ live: true, seconds: null, headline: '' })
  expect(read('-# thinking · 3s')).toEqual({ live: true, seconds: 3, headline: '' })
  expect(read('-# thinking…')).toEqual({ live: true, seconds: null, headline: '' })
})

test('prose that starts with "thought" is not a step, and tool lines are not thoughts', () => {
  expect(isToolOnly(bot('-# thought you would like this', 0))).toBe(false)
  expect(isToolOnly(bot('-# thoughts · 3s', 0))).toBe(false)
  expect(isToolOnly(bot('thought · 34s · Check the cache', 0))).toBe(false)
  expect(thoughtStep('-# ┣ shell _thinking about it_')).toBeNull()
  expect(thoughtStep('┣ bash _ls_')).toBeNull()
})

test('a stretch its machine told keeps the lines only the chat has, each where it came, and says nothing twice', () => {
  const at = (ms: number) => String(BigInt(ms) << 22n)
  const line = (ms: number, content: string) => ({ ...bot(content, 0), id: at(ms) }) as Message
  const chat = stepEntries([
    line(1_100, '-# thought · 4s · Look first'),
    line(2_300, '-# ┣ shell _Build it_ (background)\n-# ┣ shell _Run the check_'),
    line(5_000, '-# shell finished: Build it'),
    line(6_200, '-# ┣ shell _Run the check_'),
  ])
  const T = 1_420_070_400_000
  const told = [
    { id: 'p/1/0', at: T + 1_000, line: '-# thought · 5s · Look first', text: 'Look first, then build.' },
    { id: 't/1/a', at: T + 1_500, line: '-# ┣ read _notes.md_' },
    { id: 't/1/b', at: T + 2_000, line: '-# ┣ shell _Build it_ (background)' },
    { id: 't/1/c', at: T + 2_200, line: '-# ┣ shell _Run the check_' },
    { id: 't/2/d', at: T + 6_000, line: '-# ┣ shell _Run the check_' },
  ]
  expect(wholeSteps(chat, told)).toEqual([
    { id: 'p/1/0', line: '-# thought · 5s · Look first', text: 'Look first, then build.' },
    { id: 't/1/a', line: '-# ┣ read _notes.md_' },
    { id: 't/1/b', line: '-# ┣ shell _Build it_ (background)' },
    { id: 't/1/c', line: '-# ┣ shell _Run the check_' },
    { id: at(5_000), line: '-# shell finished: Build it' },
    { id: 't/2/d', line: '-# ┣ shell _Run the check_' },
  ])
})

// An open chat asks these of every loaded row each time a message arrives or changes: a row's words
// are read once, however long the chat is, and a changed message is read again.
const row = (content: string) => {
  let reads = 0
  const m = { id: '1', timestamp: '2026-12-22T00:00:00.000Z', author: { id: '2', bot: true }, attachments: [], components: [], embeds: [], get content() { reads++; return content } } as unknown as Message
  return { m, reads: () => reads }
}

test.each([['tool steps', isToolOnly, '-# ┣ shell ls'], ['a retry', isRetryOnly, '-# retrying in 2s (attempt #3)']])('%s: a row is read once, and a changed one again', (_, is, words) => {
  const shown = row(words)
  expect(is(shown.m)).toBe(true)
  const once = shown.reads()
  for (let i = 0; i < 100; i++) is(shown.m)
  expect(shown.reads()).toBe(once)
  expect(is(row('Done.').m)).toBe(false)
  expect(is({ ...shown.m, content: 'Done.' })).toBe(false)
})

test('the time a message was sent is what its timestamp says', () => {
  expect(sentAt(row('Done.').m)).toBe(Date.UTC(2026, 11, 22))
})
