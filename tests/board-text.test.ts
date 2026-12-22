// A Board as ordinary Markdown: every kind of block says what it said, in lists, tables and code.
import { expect, test } from 'vitest'
import { BLOCK_KINDS } from '../src/board-blocks.ts'
import { boardText } from '../src/board-text.ts'

const block = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const at = (s: string) => `2026-11-28T10:${s}Z`
const CASES: Record<string, [unknown, string]> = {
  step: [{ label: 'Running the suite', state: 'done', tool: 'bash', started: at('00:00'), ended: at('01:05'), detail: '1,204 tests' }, '**Running the suite**: Done, bash, 1m 5s, 1,204 tests'],
  steps: [{ items: [{ label: 'Read | write', tool: 'read', outcome: 'done', started: at('00:00'), ended: at('00:09') }, { label: 'Fix it', active: true }, { label: 'Ship' }] }, '1. Read \\| write: Done, read, 9s\n2. Fix it: Running\n3. Ship: Pending'],
  status: [{ items: [{ label: 'Branch', value: 'main' }, { label: 'Tests', value: 12, tone: 'ok' }] }, '- **Branch**: main\n- **Tests**: 12'],
  progress: [{ items: [{ label: 'Plan', value: 4, max: 6, detail: 'two left' }] }, '- **Plan**: 4 of 6, two left'],
  files: [{ items: [{ path: 'src/a_b.ts', change: 'M', add: 3, del: 1 }, { path: 'b.ts', change: 'R', from: 'old.ts' }] }, '| File | Change | Lines |\n| --- | --- | --- |\n| src/a\\_b.ts | Changed | +3 -1 |\n| old.ts to b.ts | Renamed |   |'],
  diff: [{ path: 'a.ts', add: 1, del: 1, patch: '@@ -1 +1 @@\n-a\n+`b`' }, '**a.ts** +1 -1\n\n```diff\n@@ -1 +1 @@\n-a\n+`b`\n```'],
  tests: [{ passed: 10, failed: 1, skipped: 2, ms: 4200, command: 'pnpm test', failures: [{ name: 'adds', message: 'expected 2' }] }, '**Tests**: 10 passed, 1 failed, 2 skipped, 4.2s\n\n```\npnpm test\n```\n\n- adds: expected 2'],
  table: [{ columns: ['Name', 'Size'], rows: [['a|b', 1], ['b', null]] }, '| Name | Size |\n| --- | --- |\n| a\\|b | 1 |\n| b |   |'],
  chart: [{ labels: ['Mon', 'Sun'], series: [{ name: 'Bundle', values: [1, 2] }], unit: 'KB' }, '|   | Bundle |\n| --- | --- |\n| Mon | 1KB |\n| Sun | 2KB |'],
  image: [{ file: 'shot.png', alt: 'The page' }, 'The page\n\nFile in this thread: shot.png'],
  preview: [{ title: 'Site', url: 'https://example.com/a', shots: ['desktop.png'], note: 'As built' }, '**Site** <https://example.com/a>\n\nAs built\n\nFile in this thread: desktop.png'],
  log: [{ title: 'build', lines: ['one', '```', 'two'], total: 900, file: 'build.log' }, '**build**\n\n````\none\n```\ntwo\n````\n\nThe last 3 of 900 lines.\n\nFile in this thread: build.log'],
  actions: [{ id: 'go', prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it' }, { id: 'wait', label: 'Wait', send: 'Wait' }] }, 'Ship it?\n\n- Ship\n- Wait (chosen)'],
  requests: [{ items: [{ id: 'm1', at: at('04:00'), words: 'Make it *faster*', asks: [{ id: 'a1', text: 'Faster', state: 'waiting-you', note: 'your pick' }] }] }, '> Make it \\*faster\\*\n\n28 Nov 2026, 10:04 UTC\n- **Waiting on you**: Faster (your pick)'],
}

test('every kind of block is written out', () => {
  expect(Object.keys(CASES).sort()).toEqual([...BLOCK_KINDS].sort())
  for (const [kind, [value, text]] of Object.entries(CASES)) expect(boardText(block(kind, value), { go: 'wait' }), kind).toBe(text)
})

test('its own Markdown stays as written, with a block between its lines on lines of its own', () => {
  expect(boardText(`## Now\nTwo things.\n${block('status', { items: [{ label: 'Tests', value: 'green' }] })}\n- [x] One\n\n\`\`\`sh\nls\n\`\`\``))
    .toBe('## Now\nTwo things.\n\n- **Tests**: green\n\n- [x] One\n\n```sh\nls\n```')
})

test('a block that is not one stays as it was sent, and a removed secret is said', () => {
  const wrong = block('steps', { items: [] })
  expect(boardText(wrong)).toBe(wrong)
  expect(boardText(block('status', { items: [{ label: 'Key', value: '[redacted]' }], redacted: true }))).toContain('left out')
})

test('blank lines inside the document and its code are kept', () => {
  const log = block('log', { lines: ['one', '', '', '', 'two'] })
  expect(boardText(`Top\n\n\n\nBelow\n${log}`)).toBe('Top\n\n\n\nBelow\n\n```\none\n\n\n\ntwo\n```')
})
