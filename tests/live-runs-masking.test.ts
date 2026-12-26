// A live run's reasoning, masked as it grows (src/live-runs.ts, with the masking of
// src/workspace-board.ts). The bot sends it a piece at a time, many times a second, and the hub
// masks on its only thread: the work for a piece must grow with the line it adds to, not with
// the run so far. And what a reader is sent must be, after every piece, what masking the whole
// text from its start gives: the hub did that before, and it is what these tests compare with.
// The run's tools, at the end: the bot sends them all with every change to one.
// No hub is started here: the handler takes each PUT as the route gives it, and what it sends to
// readers is kept. Times are compared with each other, as for the board
// (tests/workspace-board-masking.test.ts), so a busy machine does not fail them.
import type http from 'node:http'
import { Readable } from 'node:stream'
import { expect, test } from 'vitest'
import type { Hub } from '../src/hub.ts'
import { LiveRuns, type LiveView } from '../src/live-runs.ts'
import { maskSecrets } from '../src/mask-secrets.ts'

type Reasoning = { block: string; offset: number; text: string }

// One thread's live run with no hub around it, and every event its readers were sent.
function liveRun() {
  const sent: LiveView[] = []
  const hub = {
    twin: { prisma: { channel: { findUnique: async () => ({ type: 11, guildId: '1' }) } } },
    agentChats: { has: () => true },
    machineInGuild: async () => true,
    sessions: { summaryOf: () => undefined, liveChanged: () => undefined },
    events: { send: (_: string, d: LiveView) => void sent.push(d) },
  } as unknown as Hub
  const runs = new LiveRuns(hub)
  let seq = 0
  // One PUT /hub/live/1 with this reasoning (left out when undefined); answers the length the hub now has.
  const put = async (reasoning: Reasoning | null | undefined, tools?: unknown[]) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ seq: ++seq, run: 'exec_1', reasoning, tools }))]), { method: 'PUT', headers: {} }) as unknown as http.IncomingMessage
    return ((await runs.handleBot(req, '/hub/live/1', 'fixture-runner')) as { length: number }).length
  }
  const reasoning = (view: LiveView | undefined) => (view && view.run !== null ? view.reasoning : null)
  return { put, sent, last: () => reasoning(sent.at(-1)), read: () => reasoning(runs.read('1')) }
}

// The hub as it was: the whole text masked at every delta, and readers sent it from where it
// first differs from what they have.
function maskedWhole() {
  let raw = '', shown = ''
  return (offset: number, text: string) => {
    raw = raw.slice(0, offset) + text
    const now = maskSecrets(raw)
    let same = 0
    while (same < now.length && now.charCodeAt(same) === shown.charCodeAt(same)) same++
    shown = now
    return { offset: same, text: now.slice(same), all: now, length: raw.length }
  }
}

// A run and that hub side by side: every delta goes to both, and the event a reader is sent and
// the whole state one opening the thread would get are the same, character for character. One that
// changes nothing of what is shown is not sent.
function checked() {
  const run = liveRun(), whole = maskedWhole()
  let held = ''
  const send = async (offset: number, text: string) => {
    const expected = whole(offset, text)
    const context = `offset ${offset}, ${JSON.stringify(text)}`
    const before = run.sent.length
    expect(await run.put({ block: 'r1', offset, text }), context).toBe(expected.length)
    const same = before > 0 && expected.all === held
    expect(run.sent.length - before, context).toBe(same ? 0 : 1)
    if (!same) expect(run.last(), context).toEqual({ block: 'r1', offset: expected.offset, text: expected.text })
    expect(run.read(), context).toEqual({ block: 'r1', offset: 0, text: expected.all })
    // What a reader holds after applying the event as the apps do.
    const event = run.last()!
    if (!same) held = held.slice(0, event.offset) + event.text
    expect(held, context).toBe(expected.all)
    return expected.length
  }
  return { send, held: () => held }
}

const S = 'hunter2hunter2hunter2'
const KEY_LINE = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj'
// Key and token shapes, put together here so that none stands in this file as a whole.
const shaped = {
  openai: `sk-proj-${'a1B2c3D4'.repeat(5)}`,
  github: `ghp_${'A1b2C3d4E5'.repeat(4)}`,
  pat: `github_pat_${'A1b2C3d4_5'.repeat(5)}`,
  aws: `AKIA${'ABCDEFGH'.repeat(2)}`,
  google: `AIza${'a1B2c3D'.repeat(5)}`,
  slack: ['xoxb', '1'.repeat(12), 'a1B2c3D4'.repeat(3)].join('-'),
  telegram: `${'1'.repeat(9)}:AA${'a1B2c3D4'.repeat(4)}x`,
  discord: ['M' + 'a1B2c3D4'.repeat(3), 'a1B2c3', 'a1B2c3D4'.repeat(4)].join('.'),
  web: [`eyJ${'a1B2c3D4'.repeat(3)}`, `eyJ${'a1B2c3D4'.repeat(3)}`, 'a1B2c3D4'.repeat(3)].join('.'),
}
// Lines that hold a secret of each kind the masker knows, and what of each must never be shown.
const secrets: Array<[line: string, secret: string]> = [
  [`API_KEY=${S}`, S],
  [`  + export DB_PASSWORD = two words here`, 'two words'],
  ['seed: abandon ability able about above absent', 'ability able'],
  [`x passphrase := correct horse battery`, 'horse battery'],
  [`const token = "${S} and more";`, S],
  [`let dbPassword = '${S}'`, S],
  [`"apiKey": "${S}",`, S],
  [`const token = decode(\n  '${S}',\n)`, S], [`login --password ${S} --now`, S], [`curl -u admin:${S} x`, S], [`password:\n  ${S}`, S], [`{\\"token\\": \\"a ${S}\\"}`, S], [`{"tokens":1200,"password":"a ${S}"}`, S], [`password:\n  - other\n  - ${S}`, S], [`const apiKey = opts.key ||\n  '${S}'`, S],
  [`run --api-key=${S} now`, S],
  [`curl -H "X-Api-Key: ${S}" https://example.com`, S],
  [`secret: str = "${S}"`, S],
  [`{"path":"a","patch":"context\\nDB_PASSWORD=${S}"}`, S],
  [`Authorization: Bearer ${S}`, S],
  [`"Proxy-Authorization": "Basic ${S}"`, S],
  [`sent as Bearer ${S} today`, S],
  [`postgres://app:${S}@db.example.test/x`, S],
  ...Object.values(shaped).map((value): [string, string] => [`it printed ${value} to the log`, value]),
  [`-----BEGIN PRIVATE KEY-----\n${KEY_LINE}\n${KEY_LINE}\n-----END PRIVATE KEY-----`, KEY_LINE],
  [`key: -----BEGIN OPENSSH PRIVATE KEY-----${KEY_LINE}-----END OPENSSH PRIVATE KEY----- done`, KEY_LINE],
]

test('every kind of secret is one the masker hides when it arrives whole', () => {
  for (const [line, secret] of secrets) {
    expect(line, line).toContain(secret)
    expect(maskSecrets(`Reading the config.\n${line}\nThen the next step.\n`), line).not.toContain(secret)
  }
})

test('a secret split across two deltas is masked, wherever the split falls', async () => {
  for (const [line, secret] of secrets) {
    const text = `Reading the config.\n${line}\nThen the next step.\n`
    for (let split = 0; split <= text.length; split++) {
      const run = checked()
      await run.send(await run.send(0, text.slice(0, split)), text.slice(split))
      expect(run.held(), `${line} split at ${split}`).not.toContain(secret)
    }
  }
})

test('a secret in text that was masked long before stays masked, whatever follows it', async () => {
  const run = checked()
  let length = await run.send(0, 'Reading the config.\n')
  for (const [line] of secrets) length = await run.send(length, `${line}\n`)
  // A reader that opens the thread now, and every one that was following, as more is written.
  const more = ['Then the next step', '.\n', 'KEY', '=', 'value\n', '\n', '-----END PRIVATE KEY-----\n', '"', ' and so on', '\n', 'x'.repeat(2000), '\n', `API_KEY=${S}`, ' ', '\n']
  for (let round = 0; round < 20; round++) {
    for (const piece of more) {
      length = await run.send(length, piece)
      for (const [line, secret] of secrets) expect(run.held(), line).not.toContain(secret)
    }
  }
})

test('a private key block is hidden from its first line until its end line comes, however many deltas later', async () => {
  const run = checked()
  let length = await run.send(0, 'The key file reads:\n-----BEGIN RSA PRIVATE KEY-----\n')
  expect(run.held()).toBe('The key file reads:\n[redacted]')
  for (let i = 0; i < 40; i++) {
    length = await run.send(length, `${KEY_LINE}\n`)
    // An end line for another kind of key does not end this one.
    if (i === 20) length = await run.send(length, '-----END PRIVATE KEY-----\nAPI_KEY=abc\n')
    expect(run.held()).toBe('The key file reads:\n[redacted]')
  }
  // The end line itself in two deltas, then text on the same line and after it.
  length = await run.send(length, '-----END RSA PRIV')
  expect(run.held()).toBe('The key file reads:\n[redacted]')
  length = await run.send(length, 'ATE KEY----- and that is all of it.\n')
  expect(run.held()).toBe('The key file reads:\n[redacted] and that is all of it.\n')
  // A block that ends on the line where the next begins, and one that never ends.
  length = await run.send(length, `-----BEGIN PRIVATE KEY-----\n${KEY_LINE}\n`)
  length = await run.send(length, `-----END PRIVATE KEY----- then -----BEGIN EC PRIVATE KEY-----\n${KEY_LINE}\n`)
  length = await run.send(length, 'Nothing after an open block is shown.\n')
  expect(run.held()).toBe('The key file reads:\n[redacted] and that is all of it.\n[redacted] then [redacted]')
  await run.send(length, '-----END EC PRIVATE KEY-----\nShown again.\n')
  expect(run.held()).toBe('The key file reads:\n[redacted] and that is all of it.\n[redacted] then [redacted]\nShown again.\n')
})

test('a key block that begins in the middle of a line leaves that line to be read whole when it ends', async () => {
  const run = checked()
  // An env line's value runs to the end of its line: what follows the block's end is part of it.
  let length = await run.send(0, 'Loaded.\nPASSWORD=before -----BEGIN PRIVATE KEY-----\n')
  length = await run.send(length, `${KEY_LINE}\n`)
  expect(run.held()).toBe('Loaded.\nPASSWORD=[redacted]')
  await run.send(length, '-----END PRIVATE KEY----- after\nDone.\n')
  expect(run.held()).toBe('Loaded.\nPASSWORD=[redacted]\nDone.\n')
})

test('a key block after encoded data, and one that encoded data cuts short, read as in the whole text', async () => {
  const run = checked()
  const picture = `data:image/png;base64,${'iVBORw0+Kgo/'.repeat(100)}`
  let length = await run.send(0, `The page inlines ${picture} twice.\nIts key: -----BEGIN PRIVATE KEY-----\n${KEY_LINE}\n`)
  length = await run.send(length, `${KEY_LINE}\n`)
  expect(run.held()).toBe(`The page inlines ${picture} twice.\nIts key: [redacted]`)
  // Encoded data is not read for secrets and a key block does not reach across it: the masker
  // hides the block up to the data, and reads what comes after the data as text again.
  length = await run.send(length, `${'abc+/'.repeat(300)}\n`)
  length = await run.send(length, `API_KEY=${S}\nMore.\n`)
  await run.send(length, '-----END PRIVATE KEY-----\nAnd more.\n')
  expect(run.held()).toBe(`The page inlines ${picture} twice.\nIts key: [redacted]${'abc+/'.repeat(300)}\nAPI_KEY=[redacted]\nMore.\n-----END PRIVATE KEY-----\nAnd more.\n`)
})

test('a delta sent again from before lines the hub has set aside is read from there', async () => {
  const run = checked()
  const length = await run.send(0, 'One.\nTwo.\nAPI_KEY=')
  // The answer to a delta is lost: the bot sends from the older length again, with what came since.
  await run.send(length, `${S}\nThree.\nFour`)
  await run.send(length, `${S}\nThree.\nFour and five.\nSix`)
  expect(run.held()).toBe('One.\nTwo.\nAPI_KEY=[redacted]\nThree.\nFour and five.\nSix')
  // The text changes far back, and then goes whole from its start (the hub refused an offset).
  await run.send(5, `Zwei.\nAPI_KEY=${S}`)
  expect(run.held()).toBe('One.\nZwei.\nAPI_KEY=[redacted]')
  await run.send(0, `Eins.\nZwei.\nAPI_KEY=${S}\nDrei.\n`)
  expect(run.held()).toBe('Eins.\nZwei.\nAPI_KEY=[redacted]\nDrei.\n')
})

// Any line can follow any other: the second, masked after the first was set aside, reads as the
// two masked together. These are the lines whose rules look at what is around them.
const awkward = [
  '', ' ', 'Then the next step.', `API_KEY=${S}`, 'API_KEY=', 'API_KEY', 'export API_KEY =', '=', `= ${S}`, S, `${S} two words`, 'export', '  + export ', 'KEY="an open quote', 'and its end"', `KEY='${S}`, "'",
  'seed: abandon ability', 'able about above', 'password: string', 'ent', 'password: str =', `token?: string | undefined`, '| null', 'secret: Optional[', 'str]',
  'const token = f(', `  '${S}',`, `'${S}')`, ')', '};', 'password =', 'mnemonic: [', '1148, 8512, 2003', 'const seed = opts.a ||', 'token: {', 'password:', '- name: DB_PASSWORD', '  value: hunter', '- hunter', '  - ', '-',
  'Authorization:', 'Authorization: Bearer', `Bearer ${S}`, 'Bearer', 'postgres://app:', `${S}@db.example.test/x`, `@host`, 'sk-', `proj-${'a1B2c3D4'.repeat(5)}`, 'eyJ' + 'a1B2c3D4'.repeat(3), '.eyJ' + 'a1B2c3D4'.repeat(3) + '.' + 'a1B2c3D4'.repeat(3),
  'Password', '========', '<h2>Password</h2>', '<p>', `<p>${S}</p>`, '| user | password |', '+------+------+', `| me | ${S} |`, 'user,password', `me,${S}`, 'Username / Password', `me / ${S}`, 'curl a \\', `  -u me:hunter`,
  'AKIA', 'ABCDEFGH'.repeat(2), '1'.repeat(9), `:AA${'a1B2c3D4'.repeat(4)}x`, 'x-api-', `key: ${S}`, '--api', `-key=${S}`, 'context\\', `nDB_PASSWORD=${S}`, `\\nDB_PASSWORD=${S}`, '[redacted]', 'KEY=[redacted]', `[redacted]${S}`,
  '-----BEGIN PRIVATE KEY-----', '-----BEGIN ', 'PRIVATE KEY-----', KEY_LINE, '-----END PRIVATE KEY-----', '-----END PRIVATE KEY----- and -----BEGIN PRIVATE KEY-----', '-----END RSA PRIVATE KEY-----', '-----END ',
  `data:image/png;base64,${'iVBORw0+Kgo/'.repeat(100)}`, 'abc+/'.repeat(300), 'abcde'.repeat(300), `${' '.repeat(70)}TOKEN=two words`, `${'x'.repeat(70)} TOKEN=two words`,
]

test('any line after any other reads as the two masked together', async () => {
  for (const first of awkward) {
    for (const second of awkward) {
      for (const third of ['', '\n', `\n-----END PRIVATE KEY-----\nAPI_KEY=${S}\n`]) {
        const run = checked()
        let length = await run.send(0, `${first}\n`)
        length = await run.send(length, second)
        await run.send(length, third)
      }
    }
  }
})

// The same numbers on every run, so a failure can be run again.
function random(seed: number) {
  let state = seed
  const next = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const below = (n: number) => Math.floor(next() * n)
  return { next, below, pick: <T>(list: readonly T[]) => list[below(list.length)]! }
}

// What a text is made of: words and marks, names, values, the parts of every key shape, key
// block lines, encoded data, and many line ends.
const parts = [
  ' ', ' ', ' ', '\n', '\n', '\n', '\n\n', '\t', 'the ', 'next step ', 'reads', 'x', '=', '=', ':', ': ', ' = ', ':=', '"', "'", '`', '-', '--', '\\n', '\\', ',', ';', ')', '(', '|', '@', '/', '.', '#', '?', '+ ',
  'API_KEY', 'export ', 'DB_PASSWORD', 'token', 'seed', 'passphrase', 'mnemonic', 'key', 'KEY', 'pass', 'sort_key', 'apiKey', 'x-api-key', 'secret', 'password', 'string', 'Optional[str]', 'str | None',
  '\\"', '\\"token\\": \\"', '\\" + \\"', '\\\\n', '"tokens":1200,', '"keys":[', '11,48,85,12', 'token = f(\n', 'password:\n', 'password: |-\n', '  hunter\n', '# ', '- name: ', '  value: ', '{"name":"', '","value":"', '--password ', '"--token", "', '("token", "', 'curl -u ', ' -u me:', '### Password\n', '**Password**\n', '- **Password**\n', '\n- ', 'Seed phrase: ', 'seed phrase:\n', '**Seed phrase**\n', ' ab', ' **', '\n| a | password |', '\n|---|---|\n', '\n| b | ', ' |', ' → ', 'https://rpc.x.io/v2/', '/a1b2c3d4e5f6a1b2c3d4e5f6', 'password is ', ' == "', 'IDENTIFIED BY ', '<password>', '</password>', ' value="', 'env["TOKEN"]', '[["token", ', '"]', ' => ', ':password', '["curl","-u","', 'git config ', ' <<< ', 'sudo -S', '7z a -p', '\n  || ', '\n  : ', '\n  .concat(', '"""\n', '\n```\n', '\n> ', '\n  prod: ', ' \\\n  ', '"type":"a",', '**', '**Password:** ', '| password | ', '</b>', 'mysql -p', 'echo ', ' | x --password-stdin', '-H "X-Token: ', 'Cookie: a=', '; sid=', `'"'"'`, 'secret = [\n', 'key = {\n', '\n})\n', ' ||\n', `'${S}'`, '1148, 8512', '{', '}', ']', '[', '// ',
  'Password\n', '=====', '---\n', '<h2>Password</h2>', '<th>Password</th>\n', '<p>', '<td>', '</p>', '+----+----+\n', '| user | password |\n', '| me | ', 'user,password\n', 'me,', 'user\tpassword\n', 'me\t', '│ user │ password │\n', '├────┼────┤\n', '│ me │ ', 'Username / Password: ', 'Username / Password\n', 'me / ', 'net user me ', 'psk=', 'pw: ', 'PIN: ', '482915', '"auth":"', 'me:', '@db.example.com:5432', 'https:\\/\\/me:', '%3A%2F%2Fme%3A', '%40', 'curl a \\\n', 'Password – ',
  S, 'abc12345', 'abc', '42', 'true', 'none', 'two words here', 'abandon ability able about', 'Authorization', 'Proxy-', 'Bearer ', 'Basic ', 'postgres://app:', '@db.example.test/x', 'https://',
  'sk-', 'proj-', 'ant-', 'a1B2c3D4'.repeat(3), 'a1B2c3D4'.repeat(5), 'ghp_', 'A1b2C3d4E5'.repeat(4), 'github_pat_', 'AKIA', 'ABCDEFGH'.repeat(2), 'AIza', 'a1B2c3D'.repeat(5), 'xoxb-', '1'.repeat(9), ':AA', 'eyJ', '.eyJ', 'M',
  '-----BEGIN ', 'RSA ', 'PRIVATE KEY', '-----', '-----END ', '-----BEGIN PRIVATE KEY-----\n', '-----END PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----', '-----END RSA PRIVATE KEY-----\n', `${KEY_LINE}\n`, KEY_LINE,
  '[redacted]', 'data:image/png;base64,', 'iVBORw0+Kgo/'.repeat(90), 'abcde'.repeat(210), '==', ' '.repeat(70),
]

test('any text, cut into deltas anywhere and sent again from any earlier point, reaches readers as the whole text masked', async () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const { next, below, pick } = random(seed)
    const text = Array.from({ length: 2 + below(50) }, () => pick(parts)).join('')
    const run = checked()
    let length = 0, at = 0
    while (at < text.length) {
      // Mostly a few characters, sometimes a long piece, sometimes nothing.
      const size = next() < 0.1 ? below(text.length) : next() < 0.05 ? 0 : 1 + below(40)
      const piece = text.slice(at, at + size)
      at += piece.length
      // Mostly from where the hub is. Sometimes from an earlier point: what was there again with
      // the piece after it (an answer was lost), or the piece alone (the text changed).
      const from = next() < 0.12 ? below(length + 1) : length
      const again = next() < 0.5 ? text.slice(Math.max(0, at - piece.length - (length - from)), at - piece.length) : ''
      length = await run.send(from, again + piece)
    }
  }
}, 600_000)

test('a list of two whose second stands open at a Windows line end reads the same live', async () => {
  const text = 'set [["token", "token\r\n]: x', run = liveRun()
  let length = 0
  for (const c of text) length = await run.put({ block: 'r1', offset: length, text: c })
  expect(run.read()).toEqual({ block: 'r1', offset: 0, text: maskSecrets(text) })
})

test('a new block starts afresh, a tools-only update leaves the text as it is, and no reasoning clears it', async () => {
  const run = liveRun()
  const first = `First thought.\nAPI_KEY=${S}\nSecond`
  expect(await run.put({ block: 'r1', offset: 0, text: first })).toBe(first.length)
  const shown = 'First thought.\nAPI_KEY=[redacted]\nSecond'
  expect(run.last()).toEqual({ block: 'r1', offset: 0, text: shown })
  // Tools alone: the text stands, and readers are sent nothing of it again.
  expect(await run.put(undefined, [{ id: 't1', name: 'bash', status: 'running' }])).toBe(first.length)
  expect(run.last()).toEqual({ block: 'r1', offset: shown.length, text: '' })
  expect(run.read()).toEqual({ block: 'r1', offset: 0, text: shown })
  // Another block: nothing of the first is kept, and readers get it from its start.
  await run.put({ block: 'r2', offset: 0, text: 'Other\nlines' })
  expect(run.last()).toEqual({ block: 'r2', offset: 0, text: 'Other\nlines' })
  expect(await run.put({ block: 'r2', offset: 11, text: ' here' })).toBe(16)
  expect(run.last()).toEqual({ block: 'r2', offset: 11, text: ' here' })
  expect(run.read()).toEqual({ block: 'r2', offset: 0, text: 'Other\nlines here' })
  await run.put(null)
  expect(run.last()).toBeNull()
  expect(run.read()).toBeNull()
})

// The text sent as the bot sends it: each piece from the length the hub last answered.
async function feed(text: string, piece: number) {
  const run = liveRun()
  let length = 0
  for (let i = 0; i < text.length; i += piece) length = await run.put({ block: 'r1', offset: length, text: text.slice(i, i + piece) })
  expect(length).toBe(text.length)
  return run
}

// `unit` repeated to `size` characters.
type Shape = (size: number) => string
const fill = (unit: string): Shape => (size) => unit.repeat(Math.max(1, Math.floor(size / unit.length)))
const paragraph = 'The failing test reads the channel before the write lands, so the count it sees is the old one. Moving the read after the await would hide that, not fix it: the write is not awaited anywhere, and the next caller has the same race. The store should hand back the row it wrote.\n\n'
const key = `-----BEGIN RSA PRIVATE KEY-----\n${`${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj'}\n`.repeat(25)}-----END RSA PRIVATE KEY-----\n`
const shapes: Record<string, Shape> = {
  'thought in paragraphs': fill(paragraph),
  'thought with a secret on every other line': fill(`Trying the request again with the new header.\nexport OPENAI_API_KEY=sk-proj-${'a1B2c3D4'.repeat(6)}\n`),
  'thought with key blocks that end': fill(paragraph + key),
}

// Time spent running, on this process's own CPU clock, in milliseconds.
const timed = async (work: () => Promise<unknown>) => { const started = process.cpuUsage(); await work(); const { user, system } = process.cpuUsage(started); return (user + system) / 1000 }
// Well under the 8 of a square.
const NEAR_LINEAR = 3
// A run of `large` characters against eight runs of an eighth of it, each sent in pieces of the
// same size: the same number of characters and of requests on both sides. 1 when the time grows
// with the length of the run, 8 when it grows with its square. Each side counts by the fastest
// of its rounds: three, then more for as long as it still looks slow, for up to half a minute.
async function growth(shape: Shape, large: number, piece: number) {
  const small = shape(large / 8), big = shape(large)
  expect(big.length).toBeGreaterThan(large * 0.9)
  await feed(small, piece)
  let eighths = Infinity, whole = Infinity
  const until = performance.now() + 30_000
  for (let i = 0; i < 3 || (whole >= eighths * NEAR_LINEAR && performance.now() < until); i++) {
    eighths = Math.min(eighths, await timed(async () => { for (let k = 0; k < 8; k++) await feed(small, piece) }))
    whole = Math.min(whole, await timed(() => feed(big, piece)))
  }
  console.log(`growth ${(whole / eighths).toFixed(2)}: one run ${whole.toFixed(0)} ms, eight of an eighth ${eighths.toFixed(0)} ms`)
  return whole / eighths
}

test.each(Object.entries(shapes))('the time to mask a run sent in small pieces grows with its length, not its square: %s', async (_, shape) => {
  expect(await growth(shape, 256 * 1024, 96)).toBeLessThan(NEAR_LINEAR)
}, 600_000)

// A run's tools come whole with every change to one of them: the bot sends its last fifty, each
// with its title and the end of its output.
const toolList = (tick: number, all: boolean) => {
  const line = 'src/live-runs.ts:120 ok  compiled in 40 ms, 12 of 40 files checked so far\n'
  return Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, name: 'bash', title: `pnpm test --run tests/live-runs.test.ts # ${i}`, status: 'running', progress: `${line.repeat(53)}tool ${i}, tick ${all || i === 49 ? tick : 0}` }))
}

test('a tool that reads as it did is not masked again: an update where one of fifty moved on costs far less than one where all did', async () => {
  const updates = async (all: boolean) => { const run = liveRun(); for (let tick = 0; tick < 60; tick++) await run.put(undefined, toolList(tick, all)) }
  await updates(false)
  // Each side counts by the fastest of its rounds: three, then more while it still looks slow.
  let one = Infinity, every = Infinity
  const until = performance.now() + 30_000
  for (let i = 0; i < 3 || (one >= every / 2 && performance.now() < until); i++) {
    one = Math.min(one, await timed(() => updates(false)))
    every = Math.min(every, await timed(() => updates(true)))
  }
  console.log(`one of fifty ${(one / 60).toFixed(2)} ms an update, all fifty ${(every / 60).toFixed(2)} ms: ${(one / every).toFixed(2)}`)
  expect(one / every).toBeLessThan(0.5)
}, 600_000)

test('a tool\'s title and output are masked when they first come, when they come again and when they change', async () => {
  const run = liveRun()
  const tools = () => (run.sent.at(-1) as { tools: Array<{ id: string; title: string | null; progress: string | null }> }).tools
  const sent = (list: Array<{ id: string; title?: string; progress?: string }>) => run.put(undefined, list.map((tool) => ({ name: 'bash', status: 'running', ...tool })))
  const list = [{ id: 't1', title: `curl -H "Authorization: Bearer ${S}" https://example.com`, progress: `API_KEY=${S}\nok` }, { id: 't2', title: 'pnpm test' }, { id: 't3', title: 'pnpm test', progress: 'ok' }]
  const masked = [{ id: 't1', name: 'bash', title: 'curl -H "Authorization: Bearer [redacted]" https://example.com', status: 'running', progress: 'API_KEY=[redacted]\nok' }, { id: 't2', name: 'bash', title: 'pnpm test', status: 'running', progress: null }, { id: 't3', name: 'bash', title: 'pnpm test', status: 'running', progress: 'ok' }]
  await sent(list)
  expect(tools()).toEqual(masked)
  // The same list again, and again after a list that held none of it.
  await sent(list)
  expect(tools()).toEqual(masked)
  await sent([{ id: 't9', title: 'ls' }])
  await sent(list)
  expect(tools()).toEqual(masked)
  // Output that goes on: a secret finished by what was added is hidden, in that tool only.
  await sent([list[0]!, list[1]!, { id: 't3', title: 'pnpm test', progress: `ok\nexport DB_PASSWORD=${S}` }])
  expect(tools()).toEqual([masked[0], masked[1], { ...masked[2], progress: 'ok\nexport DB_PASSWORD=[redacted]' }])
  // Reasoning alone: the tools stand as they were sent.
  await run.put({ block: 'r1', offset: 0, text: 'Thinking.' })
  expect(tools()).toEqual([masked[0], masked[1], { ...masked[2], progress: 'ok\nexport DB_PASSWORD=[redacted]' }])
})
