// How the time to mask a board grows with its size. Masking runs on the hub's only thread, so
// a board at the size limit must cost about eight times one an eighth of its size, whatever it
// is made of. The tests compare times with each other, not with a limit in milliseconds, so a
// busy machine does not fail them.
import { expect, test } from 'vitest'
import { BLOCK_BYTES, BOARD_BYTES, parseBlock } from '../src/board-blocks.ts'
import { findSecrets } from '../src/discord/local.ts'
import { PLAIN_MAX, plainText } from '../src/sessions.ts'
import { safeBoardUpload } from '../src/workspace-board.ts'

const header = '---\npanel: board\ntitle: t\nv: 1\n---\n'
// `unit` repeated to `size` characters, between a start and an end.
type Shape = (size: number) => string
const fill = (unit: string, start = '', end = 'x\n'): Shape => (size) => start + unit.repeat(Math.max(1, Math.floor((size - start.length - end.length) / unit.length))) + end
// A start whose length is a share of the size, then the unit.
const led = (lead: string, share: number, middle: string, unit: string, end = '\n'): Shape => (size) => fill(unit, lead.repeat(Math.floor((size * share) / lead.length)) + middle, end)(size)

// The fastest of five, in milliseconds.
function fastest(run: () => void) {
  let best = Infinity
  for (let i = 0; i < 5; i++) { const started = performance.now(); run(); best = Math.min(best, performance.now() - started) }
  return best
}
// Well under the 8 of a square, with room for a pattern whose cost is bounded but not flat.
const NEAR_LINEAR = 3
// The work at the large size against the same number of characters at an eighth of it: 1 when
// the time grows with the size, 8 when it grows with its square. A run that looks slow is tried
// again (another program may have had the processor), for up to three seconds.
function growth(work: (text: string) => void, shape: Shape, large: number) {
  const small = shape(large / 8), big = shape(large)
  expect(big.length).toBeGreaterThan(large * 0.9)
  expect(big.length).toBeLessThanOrEqual(large)
  work(small)
  const eighths = fastest(() => { for (let i = 0; i < 8; i++) work(small) })
  let best = Infinity
  const until = performance.now() + 3000
  for (let i = 0; i < 40 && best >= eighths * NEAR_LINEAR && (i === 0 || performance.now() < until); i++) {
    const started = performance.now()
    work(big)
    best = Math.min(best, performance.now() - started)
  }
  return best / eighths
}

const board = (body: string) => { try { safeBoardUpload(Buffer.from(header + body)) } catch (error) { if (!(error instanceof Response)) throw error } }
const masked = (body: string) => safeBoardUpload(Buffer.from(header + body)).toString().slice(header.length)
const name = (n: number) => 'A'.repeat(n)
const fenced = (unit: string, start: string, end: string, kind = 'log') => fill(unit, '```board:' + kind + '\n' + start, end + '\n```\n')

const hostile: Record<string, Shape> = {
  'ordinary text': fill('The quick brown fox jumps over the lazy dog.\n', '', ''),
  'one line of spaces': fill(' '),
  'one line of tabs': fill('\t'),
  'spaces and tabs in turn': fill(' \t'),
  'spaces, a diff mark, spaces': led(' ', 0.5, '+', ' ', 'x\n'),
  'lines of spaces': fill(' '.repeat(1000) + 'x\n', '', ''),
  'diff marks': fill('+ - '),
  'a secret word repeated, lower case': fill('token', '', '\n'),
  'a secret word repeated, upper case': fill('TOKEN', '', '\n'),
  'short secret words with underscores': fill('KEY_', '', '\n'),
  'short secret words after underscores': fill('_SEED', '', '\n'),
  'a long secret word and a space': fill('PASSWORD', '', ' \n'),
  'one very long name with a value': fill('A', '', '_TOKEN=value-of-the-name\n'),
  'one very long name after the word': fill('A', 'TOKEN', '=value-of-the-name\n'),
  'names at the length bound, no value': fill(`${name(64)}TOKEN${name(64)}\n`, '', ''),
  'names at the length bound, with spaces': fill(`  ${name(63)}_KEY_${name(63)}   \n`, '', ''),
  'lines of repeated secret words': fill('TOKEN'.repeat(26) + '\n', '', ''),
  'lines of repeated short words': fill('KEY_'.repeat(32) + '\n', '', ''),
  'export repeated': fill('export '),
  'export and a word repeated': fill('export token '),
  'a name and blank lines': fill('\n', 'API_KEY', '\n'),
  'names on their own lines': fill('KEY\n', '', ''),
  'names, spaces and line ends': fill('KEY \n \n', '', ''),
  'names and equals signs': fill('KEY=\n', '', ''),
  'the start of a web token repeated': fill('eyJ', '', '\n'),
  'web token starts with dots': fill('eyJaaaaaaaaaa.eyJ', '', '\n'),
  'web token starts, one dot, a long run': led('eyJ', 1 / 64, '.eyJ', 'a'),
  'web token starts and a long run, repeated': fill('eyJ'.repeat(340) + '.eyJ' + 'a'.repeat(3000) + '\n', '', ''),
  'key prefixes': fill('sk-', '', '\n'),
  'other key prefixes': fill('xoxb-ghp_AKIA', '', '\n'),
  'one more key prefix': fill('github_pat_', '', '!\n'),
  'letters that start a bot token': fill('MNO', '', '\n'),
  'digits and colons': fill('12345678:AA', '', '\n'),
  'the start of a key block repeated': fill('-----BEGIN '),
  'a key block header with no end': fill('PRIVATE KEY ', '-----BEGIN '),
  'key block headers and long names': fill('-----BEGIN ' + 'A '.repeat(400), '', '\n'),
  'key blocks that never end': fill('-----BEGIN PRIVATE KEY-----\n-----END\n', '', ''),
  'a key block and ends for another': fill('-----END ' + 'A '.repeat(200) + 'PRIVATE KEY\n', '-----BEGIN ' + 'A '.repeat(200) + 'PRIVATE KEY-----\n', ''),
  'a fenced block of spaces': fenced(' ', '{"lines":["', '"]}'),
  'a fenced block of tabs': fenced('\t', '"', '"'),
  'a fenced block of quotes and spaces': fenced('" \t', '', ''),
  'a fenced block of escaped lines': fenced('\\n ', '"', '"'),
  'a fenced block of secret words': fenced('token', '"\\n', '"'),
  'a fenced block of escaped words': fenced('\\ntoken', '"', '"', 'status'),
  // The pattern for a block's raw JSON starts again at every quote and escaped line end.
  'a fenced block of quotes, each before a long run of letters': fenced('"' + name(200), '', ''),
  'a fenced block of quotes, each before a run at the name bound': fenced('"' + name(64), '', ''),
  'a fenced block of quotes, each before secret words': fenced('"' + 'token'.repeat(40), '', ''),
  'a fenced block of quotes, each before short words': fenced('"' + 'KEY_'.repeat(40), '', ''),
  'a fenced block of quotes, each before spaces and letters': fenced('"' + ' '.repeat(100) + 'export ' + name(100), '', ''),
  'a fenced block of escaped line ends, each before a long run of letters': fenced('\\n' + 'password'.repeat(30), '"', '"'),
  'a fenced block of quotes and diff marks': fenced('"+ -', '', ''),
  'fences': fill('```board:log\n```\n', '', ''),
  'tildes': fill('~'),
}

test.each(Object.entries(hostile))('masking time grows with the size of the board, not its square: %s', (_, shape) => {
  expect(Buffer.byteLength(header + shape(BOARD_BYTES - header.length))).toBeLessThanOrEqual(BOARD_BYTES)
  expect(growth(board, shape, BOARD_BYTES - header.length)).toBeLessThan(NEAR_LINEAR)
}, 600_000)

test('validating a block grows with its size, whatever its text is made of', () => {
  for (const unit of [' ', '\t', ' \n', '\n', ' x', '\t\n ']) {
    const shape: Shape = (size) => JSON.stringify({ path: 'a.ts', patch: unit.repeat(Math.floor((size - 64) / (JSON.stringify(unit).length - 2))) + 'x' })
    expect(growth((body) => void parseBlock('diff', body), shape, BLOCK_BYTES)).toBeLessThan(NEAR_LINEAR)
  }
}, 600_000)

test('the import scanner grows with the size of a message', () => {
  for (const unit of ['TOKEN', 'KEY_', 'eyJ', 'A', 'KEY\n', 'PASS \n', 'A_KEY_', 'MNO']) {
    expect(growth((content) => void findSecrets({ content }), fill(unit, '', '\n'), BOARD_BYTES)).toBeLessThan(NEAR_LINEAR)
  }
}, 600_000)

test('the session summary reads the start of a long message, and all of one that fits', () => {
  for (const unit of ['[', '[a](', '*a ', '_a ', '`a ', '||a ', '**a ', '```', '# ', ' ', '\n']) {
    expect(growth((text) => void plainText(text), fill(unit, 'x', ''), 1024 * 1024)).toBeLessThan(NEAR_LINEAR)
  }
  expect(plainText('**bold** [link](https://example.test/a) `code`')).toBe('bold link code')
  expect(plainText('a'.repeat(PLAIN_MAX + 10))).toHaveLength(PLAIN_MAX)
}, 600_000)

test('what is masked is what was masked before the patterns were bounded', () => {
  // Indents and diff marks, in every order the prefix allows.
  expect(masked('API_TOKEN=abc\n  + export DB_PASSWORD = x\n- SECRET_KEY=1\n \t-\t KEY=1\n\t \t+seed = 9\n   passes=12\nmonkey=1\n+ + TOKEN=1\na TOKEN=1\n'))
    .toBe('[redacted]\n[redacted]\n[redacted]\n[redacted]\n[redacted]\n   passes=12\nmonkey=1\n+ + TOKEN=1\na TOKEN=1\n')
  // A name is a secret's name with up to 64 characters on each side of the word.
  expect(masked(`${name(63)}_TOKEN_${name(63)}=v\n${name(63)}_KEY=v\nKEY_${name(64)}=v\n`)).toBe('[redacted]\n[redacted]\n[redacted]\n')
  // The same inside a block's raw JSON, after a quote or an escaped line end.
  const log = (...lines: string[]) => '```board:log\n' + JSON.stringify({ lines }) + '\n```'
  expect(masked(log('  + API_TOKEN=abc def'))).toBe('```board:log\n{"redacted":true,"lines":["  + [redacted]"]}\n```')
  expect(masked(log('- export DB_PASSWORD = x', 'monkey=1'))).toBe('```board:log\n{"redacted":true,"lines":["- [redacted]","monkey=1"]}\n```')
  // A web token, also right after other text and with a long header.
  const part = (n: number) => 'eyJ' + 'a'.repeat(n)
  expect(masked(`id ${part(20)}.${part(20)}.${'s'.repeat(20)} end\n`)).toBe('id [redacted] end\n')
  expect(masked(`${part(5000)}.${part(2000)}.${'s'.repeat(20)}\n`)).toBe('[redacted]\n')
  expect(masked(`key_${part(3)}${part(20)}.${part(20)}.${'s'.repeat(20)}.x\n`)).toBe('key_[redacted].x\n')
  // Trailing space is cut from a block's text as before, and only there.
  expect(parseBlock('diff', JSON.stringify({ path: 'a', patch: '\n\n+a  \n  +b \t\n \n' }))).toMatchObject({ block: { patch: '+a  \n  +b' } })
  expect(parseBlock('log', JSON.stringify({ lines: ['  a  b \t', ' '] }))).toMatchObject({ block: { lines: ['  a  b', ''] } })
})
