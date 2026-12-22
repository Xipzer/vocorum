// The shared Board block validator: strict JSON, capped schemas, text fallback, bounded work.
import { expect, test } from 'vitest'
import { BLOCK_BYTES, BLOCK_KINDS, BOARD_BLOCKS, CAPS, admit, blockText, fenceOf, parseBlock, splitBoard, type Block } from '../src/board-blocks.ts'
import { safeBoardUpload } from '../src/workspace-board.ts'

const ok = (kind: string, value: unknown) => {
  const r = parseBlock(kind, JSON.stringify(value))
  if (!('block' in r)) throw new Error(r.invalid)
  return r.block
}
const bad = (kind: string, body: unknown) => {
  const r = parseBlock(kind, typeof body === 'string' ? body : JSON.stringify(body))
  expect('invalid' in r, JSON.stringify(body).slice(0, 120)).toBe(true)
  return 'invalid' in r ? r.invalid : ''
}
const header = (body: string) => `---\npanel: board\ntitle: Blocks\nv: 1\n---\n${body}`
const stored = (body: string) => {
  const out = safeBoardUpload(Buffer.from(header(body))).toString()
  return out.slice(out.indexOf('\n---\n') + 5)
}

test('every kind validates its documented example and drops nothing it was given', () => {
  const examples: Record<string, unknown> = {
    step: { id: 'now', label: 'Running the suite', state: 'running', tool: 'bash', started: '2026-11-28T10:00:00Z', detail: '1,204 tests' },
    steps: { id: 'steps', items: [{ label: 'Read the code', tool: 'read', outcome: 'done', started: '2026-11-28T10:00:00Z', ended: '2026-11-28T10:01:00Z' }, { label: 'Write the fix', outcome: 'running', active: true }, { label: 'Test' }] },
    status: { items: [{ label: 'Branch', value: 'main' }, { label: 'Tests', value: 1204, tone: 'ok' }] },
    progress: { items: [{ label: 'Plan', value: 4, max: 6 }] },
    files: { items: [{ path: 'src/a.ts', change: 'M', add: 3, del: 1 }, { path: 'src/b.ts', change: 'R', from: 'src/old.ts' }] },
    diff: { path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' },
    tests: { passed: 10, failed: 1, skipped: 2, ms: 4200, command: 'pnpm test', failures: [{ name: 'adds', message: 'expected 2' }] },
    table: { columns: ['Name', 'Size'], rows: [['a', 1], ['b', null]] },
    chart: { type: 'line', labels: ['Mon', 'Sun'], series: [{ name: 'Bundle', values: [1, 2, 3] }], unit: ' KB' },
    image: { file: 'shot.png', alt: 'The page' },
    preview: { title: 'Site', url: 'https://example.com/a?b=1', shots: ['desktop.png', 'phone.png'] },
    log: { title: 'build', lines: ['one', 'two'], total: 900, file: 'build.log' },
    actions: { prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it', style: 'primary' }] },
    requests: { id: 'ledger', items: [{ id: 'm1', at: '2026-11-28T10:04:00Z', words: 'Make it faster and say what it skips', message: '1234567890123456789', asks: [{ id: 'm1-a', text: 'Make it faster', state: 'doing' }, { id: 'm1-b', text: 'Say what it skips', state: 'waiting-you', note: 'Needs your pick' }] }] },
  }
  expect(Object.keys(examples).sort()).toEqual([...BLOCK_KINDS].sort())
  for (const [kind, value] of Object.entries(examples)) {
    const block = ok(kind, value)
    expect(block.kind).toBe(kind)
    // The canonical form parses back to the same block.
    const again = fenceOf(blockText(block))!
    expect(ok(again.kind, JSON.parse(again.body))).toEqual(block)
  }
  expect(ok('status', examples.status)).toMatchObject({ items: [{ label: 'Branch', value: 'main' }, { value: '1204', tone: 'ok' }] })
  expect(ok('step', { label: 'x' })).toEqual({ kind: 'step', label: 'x', state: 'running' })
  // A chart without labels is stored canonical too (its empty label list reads back).
  expect(stored(fence('chart', { series: [{ name: 'a', values: [1, 2] }] }))).toBe('```board:chart\n{"type":"bar","labels":[],"series":[{"name":"a","values":[1,2]}]}\n```')
  bad('chart', { labels: ['only one'], series: [{ name: 'a', values: [1, 2, 3] }] })
})

test('requests: ids on every item and ask, a note where something is waited on, and the caps', () => {
  const ask = (over: Record<string, unknown> = {}) => ({ id: 'a1', text: 'Do it', ...over })
  const item = (over: Record<string, unknown> = {}) => ({ id: 'm1', at: '2026-11-28T10:04:00Z', words: 'Do it please', asks: [ask()], ...over })
  expect(ok('requests', { items: [item()] })).toEqual({ kind: 'requests', items: [{ id: 'm1', at: '2026-11-28T10:04:00Z', words: 'Do it please', asks: [{ id: 'a1', text: 'Do it', state: 'open' }] }] })
  for (const state of ['waiting-you', 'waiting-agent']) {
    expect(bad('requests', { items: [item({ asks: [ask({ state })] })] })).toContain('needs a note')
    ok('requests', { items: [item({ asks: [ask({ state, note: 'Your pick of two' })] })] })
  }
  bad('requests', { items: [item({ id: undefined })] })
  bad('requests', { items: [item({ asks: [{ text: 'no id' }] })] })
  bad('requests', { items: [item({ asks: [ask(), ask()] })] })
  bad('requests', { items: [item({ asks: [ask({ id: 'm1' })] })] })
  bad('requests', { items: [item(), item()] })
  bad('requests', { items: [item({ at: 'yesterday' })] })
  bad('requests', { items: [item({ at: undefined })] })
  bad('requests', { items: [item({ message: 'not-an-id' })] })
  bad('requests', { items: [item({ asks: [ask({ state: 'struck' })] })] })
  bad('requests', { items: [item({ asks: [] })] })
  bad('requests', { items: [item({ words: 'x'.repeat(CAPS.words + 1) })] })
  bad('requests', { items: [item({ asks: [ask({ note: 'x'.repeat(CAPS.note + 1) })] })] })
  bad('requests', { items: [item({ asks: Array.from({ length: CAPS.asks + 1 }, (_, i) => ask({ id: `a${i}` })) })] })
  bad('requests', { items: Array.from({ length: CAPS.requests + 1 }, (_, i) => item({ id: `m${i}`, asks: [ask({ id: `m${i}-a` })] })) })
  ok('requests', { items: Array.from({ length: CAPS.requests }, (_, i) => item({ id: `m${i}`, asks: Array.from({ length: CAPS.asks }, (_, j) => ask({ id: `m${i}-${j}` })) })) })
})

test('the summary forms: a diffstat or an attached patch, the last log lines with a total', () => {
  expect(ok('diff', { path: 'web/big.ts', add: 900, del: 20, file: 'big.patch', summary: 'Generated code' })).toMatchObject({ add: 900, file: 'big.patch' })
  bad('diff', { path: 'web/big.ts' })
  bad('log', { lines: ['a', 'b'], total: 1 })
  bad('diff', { path: 'a', file: '../../etc/passwd' })
  bad('log', { lines: ['a'], file: 'logs/build.log' })
})

test('wrong types, unknown fields, out-of-range numbers and hostile text never validate', () => {
  bad('status', { items: [{ label: 'a', value: 'b' }], extra: 1 })
  bad('status', { items: [{ label: 'a', value: 'b', html: '<b>' }] })
  bad('status', { items: 'nope' })
  bad('status', { items: [] })
  bad('status', [1, 2])
  bad('status', 'not json at all {')
  bad('status', '{"items":[{"label":"a","value":"b"}]}garbage')
  bad('status', { items: [{ label: 'a', value: { toString: 'x' } }] })
  bad('status', { items: [{ label: 'a\u202eexe.txt', value: 'b' }] })
  bad('status', { items: [{ label: 'a', value: 'b\u0000' }] })
  bad('progress', { items: [{ label: 'a', value: NaN, max: 1 }] })
  bad('progress', { items: [{ label: 'a', value: 1, max: 0 }] })
  bad('progress', '{"items":[{"label":"a","value":1e400,"max":1}]}')
  bad('tests', { passed: -1, failed: 0 })
  bad('tests', { passed: 1.5, failed: 0 })
  bad('step', { label: 'x', state: 'exploded' })
  bad('step', { label: 'x', started: 'yesterday' })
  bad('step', { label: 'x', id: 'has space' })
  bad('step', { label: 'x', id: 'a'.repeat(33) })
  bad('step', { label: 'x', redacted: 'yes' })
  bad('steps', { items: [{ label: 'a', active: true }, { label: 'b', active: true }] })
  bad('table', { columns: ['a', 'b'], rows: [['only one']] })
  bad('chart', { series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [1, 2, 3] }] })
  bad('chart', { series: [{ name: 'a', values: [1, '2'] }] })
  bad('actions', { options: [{ id: 'a', label: 'A', send: 'x' }, { id: 'a', label: 'B', send: 'y' }] })
  bad('actions', { options: [{ label: 'A', send: 'x' }] })
  bad('widget', { anything: true })
  bad('__proto__', {})
  expect(bad('status', '{"__proto__":{"polluted":1},"items":[{"label":"a","value":"b"}]}')).toMatch(/unknown field/)
  expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
})

test('links are https only; media and full copies are thread files by name only', () => {
  for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'http://example.com', 'https://user:pw@example.com', '//example.com', 'https://exa mple.com', 'vbscript:x', 'file:///etc/passwd'])
    bad('preview', { title: 't', url })
  for (const file of ['../a.png', 'a/b.png', 'C:\\x.png', 'https://example.com/a.png', '.', '..', 'javascript:alert(1)'])
    bad('image', { file, alt: 'x' })
  expect(ok('image', { file: '<img src=x onerror=alert(1)>.png', alt: '"><script>' })).toMatchObject({ file: '<img src=x onerror=alert(1)>.png' })
})

test('every list and string has a cap; one over is refused', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `l${i}`, value: 'v' }))
  ok('status', { items: items(CAPS.statusItems) }); bad('status', { items: items(CAPS.statusItems + 1) })
  const files = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `f${i}` }))
  ok('files', { items: files(CAPS.files) }); bad('files', { items: files(CAPS.files + 1) })
  ok('log', { lines: Array(CAPS.logLines).fill('x') }); bad('log', { lines: Array(CAPS.logLines + 1).fill('x') })
  bad('log', { lines: ['x'.repeat(CAPS.logLine + 1)] }); bad('log', { lines: ['two\nlines'] })
  const rows = (n: number) => Array.from({ length: n }, () => ['a'])
  ok('table', { columns: ['a'], rows: rows(CAPS.rows) }); bad('table', { columns: ['a'], rows: rows(CAPS.rows + 1) })
  bad('table', { columns: Array(CAPS.columns + 1).fill('c'), rows: [] })
  ok('chart', { series: [{ name: 'a', values: Array(CAPS.points).fill(1) }] }); bad('chart', { series: [{ name: 'a', values: Array(CAPS.points + 1).fill(1) }] })
  ok('step', { label: 'x'.repeat(CAPS.label) }); bad('step', { label: 'x'.repeat(CAPS.label + 1) })
  const patch = (lines: number, width = 10) => Array.from({ length: lines }, () => '+' + 'x'.repeat(width - 1)).join('\n')
  ok('diff', { path: 'a', patch: patch(CAPS.patchLines) }); bad('diff', { path: 'a', patch: patch(CAPS.patchLines + 1) })
  bad('diff', { path: 'a', patch: patch(1, CAPS.patchLine + 1) })
  bad('diff', { path: 'a', patch: patch(40, 301) + '\n' + 'x' })
  ok('actions', { options: Array.from({ length: CAPS.options }, (_, i) => ({ id: `o${i}`, label: 'L', send: 's' })) })
  bad('actions', { options: Array.from({ length: CAPS.options + 1 }, (_, i) => ({ id: `o${i}`, label: 'L', send: 's' })) })
  expect(bad('log', ' '.repeat(BLOCK_BYTES + 1) + '{}')).toMatch(/larger than/)
})

test('hostile bodies finish quickly: deep nesting, huge arrays, long strings and random mutations', () => {
  const started = performance.now()
  bad('status', '['.repeat(BLOCK_BYTES - 1))
  bad('status', `{"items":${'['.repeat(10_000)}${']'.repeat(10_000)}}`)
  bad('table', `{"columns":["a"],"rows":[${Array(5000).fill('["x"]').join(',')}]}`)
  bad('status', JSON.stringify({ items: [{ label: 'a', value: 'x'.repeat(BLOCK_BYTES - 100) }] }))
  // Seeded mutations of every valid example: each result is a block or a reason, never a throw.
  let seed = 7
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n }
  const junk = ['<script>alert(1)</script>', 'javascript:alert(1)', '\u0000', '\u202e', -1, 1e308, null, true, [], {}, [[[[[]]]]], 'x'.repeat(500), '"', '\\', '</textarea>']
  const base: Record<string, string> = {
    status: '{"items":[{"label":"a","value":"b"}]}', diff: '{"path":"a","patch":"+x"}', table: '{"columns":["a"],"rows":[["x"]]}',
    chart: '{"series":[{"name":"a","values":[1,2]}]}', preview: '{"title":"t","url":"https://e.com"}', log: '{"lines":["x"]}', steps: '{"items":[{"label":"a"}]}',
  }
  for (let i = 0; i < 4000; i++) {
    const kind = Object.keys(base)[rand(Object.keys(base).length)]!
    const value = JSON.parse(base[kind]!) as Record<string, unknown>
    const key = Object.keys(value)[rand(Object.keys(value).length)]!
    value[rand(3) ? key : 'extra'] = junk[rand(junk.length)]
    const r = parseBlock(kind, JSON.stringify(value))
    // Markup is allowed only as text (the renderer escapes it); controls and other schemes never pass.
    if ('block' in r) expect(JSON.stringify(r.block)).not.toMatch(/\\u0000|\u202e/)
    if ('block' in r && r.block.kind === 'preview' && r.block.url !== undefined) expect(r.block.url).toMatch(/^https:\/\//)
  }
  expect(performance.now() - started).toBeLessThan(3000)
})

test('splitting keeps text exact; only a whole board fence is a block, ids are unique and the count is capped', () => {
  const doc = '## Now\nText\n```ts\nconst a = 1\n```\n```board:step\n{"label":"x"}\n```\n````board:log\n{"lines":["```"]}\n````\n```board:status\nunclosed'
  const parts = splitBoard(doc)
  expect(parts.map(p => p.text).join('\n')).toBe(doc)
  expect(parts.filter(p => p.fence).map(p => p.fence!.kind)).toEqual(['step', 'log'])
  expect(fenceOf('```board:step\n{}\n~~~')).toBeNull()
  expect(fenceOf('```board:step extra\n{}\n```')).toBeNull()
  const state = { blocks: 0, ids: new Set<string>() }
  const step = parseBlock('step', '{"id":"a","label":"x"}')
  expect('block' in admit(step, state)).toBe(true)
  expect(admit(step, state)).toEqual({ invalid: 'Another block already uses id "a"' })
  for (let i = 1; i < BOARD_BLOCKS; i++) admit(parseBlock('step', '{"label":"x"}'), state)
  expect('invalid' in admit(parseBlock('step', '{"label":"x"}'), state)).toBe(true)
})

test('on publish the hub stores valid blocks canonically, masks secrets in every kind and keeps invalid blocks as masked text', () => {
  const token = 'sk-' + 'a'.repeat(32), escaped = 'sk-\\u0061' + 'a'.repeat(31)
  const out = stored([
    '## Work',
    '```board:diff', JSON.stringify({ id: 'patch', path: 'src/env.ts', patch: `@@ -1,2 +1,2 @@\n-API_KEY=oldvalue123456\n+API_KEY=newvalue654321\n context\n+const key = "${token}"` }), '```',
    '```board:status', `{"items":[{"label":"Key","value":"${escaped}"}]}`, '```',
    '```board:log', JSON.stringify({ lines: ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----', 'done'] }), '```',
    '```board:tests', JSON.stringify({ passed: 1, failed: 1, failures: [{ name: 'auth', message: `got ${token}` }] }), '```',
    '```board:status', `{"items":[{"label":"Key","value":"x"}],"unknown":"\\nSECRET_TOKEN=hunter2hunter2 ${token}"}`, '```',
    '```board:step', '{"label":"Not JSON\\n+DB_PASSWORD=hunter2hunter2', '```',
    '```board:step', JSON.stringify({ label: '<script>alert(1)</script>', state: 'running', redacted: true }), '```',
  ].join('\n'))
  for (const secret of ['oldvalue123456', 'newvalue654321', token, 'a'.repeat(31), 'MIIEvQ', 'hunter2hunter2']) expect(out).not.toContain(secret)
  const parts = splitBoard(out).filter(p => p.fence)
  const parsed = parts.map(p => parseBlock(p.fence!.kind, p.fence!.body))
  const blocks = parsed.flatMap(r => ('block' in r ? [r.block] : [])) as Block[]
  expect(blocks.map(b => b.kind)).toEqual(['diff', 'status', 'log', 'tests', 'step'])
  // Masking marks the block; a block the producer marked keeps the mark.
  expect(blocks.map(b => b.redacted)).toEqual([true, true, true, true, true])
  const diff = blocks[0] as Extract<Block, { kind: 'diff' }>
  expect(diff.patch!.split('\n')).toEqual(['@@ -1,2 +1,2 @@', '-API_KEY=[redacted]', '+API_KEY=[redacted]', ' context', '+const key = "[redacted]"'])
  expect(blocks[4]).toMatchObject({ label: '<script>alert(1)</script>' })
  // Two blocks did not validate: they stay fenced text. The one that is JSON has its decoded
  // strings masked; the one that is not is masked as the text it is.
  expect(parsed.filter(r => 'invalid' in r)).toHaveLength(2)
  expect(out).toContain('"unknown":"\\nSECRET_TOKEN=[redacted]"')
  expect(out).toContain('{"label":"Not JSON\\n+DB_PASSWORD=[redacted]')
  // Canonical: a second publish of the stored text is byte for byte the same.
  expect(stored(out)).toBe(out)
})

test('no schema change: a hub from before blocks upgrades in place and its rows still read after a rollback', async () => {
  const { default: fs } = await import('node:fs'), { default: os } = await import('node:os'), { default: path } = await import('node:path')
  const { HubStore } = await import('../src/store.ts'), { WorkspaceBoards } = await import('../src/workspace-board.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-upgrade-')), store = new HubStore(`file:${path.join(dir, 'hub.db')}`)
  // The tables exactly as the previous release created them, with a board it stored.
  await store.db.batch([
    'CREATE TABLE panels(thread TEXT PRIMARY KEY,machine TEXT NOT NULL,author TEXT NOT NULL,message TEXT NOT NULL,v INTEGER NOT NULL)',
    'CREATE TABLE panel_versions(thread TEXT NOT NULL,v INTEGER NOT NULL,title TEXT NOT NULL,markdown TEXT NOT NULL,updated_at TEXT NOT NULL,attachment TEXT NOT NULL UNIQUE,PRIMARY KEY(thread,v))',
    'CREATE TABLE panel_seen(device TEXT NOT NULL,thread TEXT NOT NULL,v INTEGER NOT NULL,PRIMARY KEY(device,thread))',
    "INSERT INTO panels VALUES('1','m','2','3',1)",
    { sql: "INSERT INTO panel_versions VALUES('1',1,'Old',?,'2026-11-01T00:00:00.000Z','4')", args: ['## Now\n```board:step\n{ "label": "written before blocks existed" }\n```'] },
  ])
  const schema = async () => (await store.db.execute("SELECT name, sql FROM sqlite_master WHERE name LIKE 'panel%' ORDER BY name")).rows.map(r => [r['name'], r['sql']])
  const before = await schema()
  const boards = new WorkspaceBoards({ store } as never)
  await boards.init(); await boards.init()
  // The tables the previous release made are untouched; phase 2 only adds its own.
  const after = await schema()
  expect(after.filter(([name]) => before.some(([n]) => n === name))).toEqual(before)
  expect(after.map(([name]) => name).filter(n => !before.some(([b]) => b === n)).filter(n => !String(n).startsWith('sqlite_'))).toEqual(['panel_actions', 'panel_blocks', 'panel_choices', 'panel_documents', 'panel_open'])
  const read = await boards.read('1', 'device')
  const old = read.board!.versions[0]!.markdown as string
  expect(parseBlock('step', splitBoard(old).find(p => p.fence)!.fence!.body)).toEqual({ block: { kind: 'step', label: 'written before blocks existed', state: 'running' } })
  // What this release writes uses the same columns, so the previous release's statements still work.
  await store.db.execute({ sql: 'INSERT INTO panel_versions VALUES(?,?,?,?,?,?)', args: ['1', 2, 'New', stored(fence('status', { items: [{ label: 'a', value: 'b' }] })), '2026-11-28T00:00:00.000Z', '5'] })
  const prior = await store.db.execute({ sql: 'SELECT v,title,markdown,updated_at FROM panel_versions WHERE thread=? ORDER BY v', args: ['1'] })
  expect(prior.rows.map(r => r['v'])).toEqual([1, 2])
  expect(await boards.carriers(['3', '4'])).toEqual(new Set(['3']))
  store.close(); fs.rmSync(dir, { recursive: true, force: true })
})
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'

test('PASS, KEY and SEED count only as a whole part of a name; the longer words anywhere; in plain text and every block kind', () => {
  // Each name with a value that could be a secret: the name decides.
  const value = 'hunter2hunter2'
  const kept = ['passes', 'keyboard', 'monkey', 'Passport', 'seeded', 'keyring', 'passcodes', 'pwdx', 'MONKEY', 'apiKeyboard', 'bypass', 'hotkeys'].map(name => `${name}=${value}`)
  const redacted = ['api_key', 'db_pass', 'PASS', 'KEY_ID', 'SEED', 'my_passwords', 'auth_token', 'Client_Secret', 'SSH_KEYS', 'API_KEYS', 'DB_PASSWD', 'GPG_PASSPHRASE', 'DB_PWD', 'WALLET_SEEDS',
    'ssh_keys', 'db_passwd', 'app_passcode', 'apiKey', 'sshKeys', 'dbPwd', 'walletSeed', 'accessToken', 'clientSecret', 'privateKey', 'apiKeyId'].map(name => `${name}=${value}`)
  const where: Record<string, (s: string) => unknown> = {
    step: s => ({ label: s }), steps: s => ({ items: [{ label: s }] }), status: s => ({ items: [{ label: 'a', value: s }] }),
    progress: s => ({ items: [{ label: s, value: 1, max: 2 }] }), files: s => ({ items: [{ path: s }] }), diff: s => ({ path: 'a', patch: `@@ -1 +1 @@\n+${s}` }),
    tests: s => ({ passed: 1, failed: 1, failures: [{ name: 'a', message: s }] }), table: s => ({ columns: ['a'], rows: [[s]] }),
    chart: s => ({ series: [{ name: s, values: [1, 2] }] }), image: s => ({ file: 'a.png', alt: s }), preview: s => ({ title: 't', note: s }),
    log: s => ({ lines: [s] }), actions: s => ({ options: [{ id: 'a', label: 'A', send: s }] }),
    requests: s => ({ items: [{ id: 'm', at: '2026-11-28T10:00:00Z', words: 'w', asks: [{ id: 'a', text: 't', state: 'done', note: s }] }] }),
  }
  expect(Object.keys(where).sort()).toEqual([...BLOCK_KINDS].sort())
  for (const probe of [...kept, ...redacted]) {
    const secret = redacted.includes(probe)
    const plain = stored(`## Now\n${probe}\n- ${probe}`)
    expect(plain.includes(value), `plain: ${probe}`).toBe(!secret)
    // The name stays readable; only the value goes.
    if (secret) expect(plain).toBe(`## Now\n${probe.replace(value, '[redacted]')}\n- ${probe.replace(value, '[redacted]')}`)
    for (const [kind, make] of Object.entries(where)) {
      const out = stored(fence(kind, make(probe)))
      const part = splitBoard(out).find(p => p.fence)!
      const r = parseBlock(part.fence!.kind, part.fence!.body)
      expect('block' in r, `${kind}: ${probe}`).toBe(true)
      expect(JSON.stringify('block' in r && r.block).includes(value), `${kind}: ${probe}`).toBe(!secret)
      expect('block' in r && r.block.redacted === true, `${kind}: ${probe}`).toBe(secret)
    }
  }
  // A diff line that empties a token holds no secret: it stays readable beside the one that had it.
  const diff = parseBlock('diff', splitBoard(stored(fence('diff', { path: '.env', patch: '@@ -1 +1 @@\n-GITHUB_TOKEN=old-token-1\n+GITHUB_TOKEN=' }))).find(p => p.fence)!.fence!.body)
  expect(diff).toMatchObject({ block: { patch: '@@ -1 +1 @@\n-GITHUB_TOKEN=[redacted]\n+GITHUB_TOKEN=', redacted: true } })
})

test('the import scanner flags the whole-part names and their common forms, uppercase as before', async () => {
  const { findSecrets } = await import('../src/discord/local.ts')
  const kinds = (content: string) => findSecrets({ content }).map(s => s.kind)
  for (const name of ['API_KEY', 'DB_PASS', 'SEED', 'KEY_ID', 'MY_PASSWORD', 'AUTH_TOKEN', 'SSH_KEYS', 'API_KEYS', 'DB_PASSWD', 'GPG_PASSPHRASE', 'DB_PWD', 'WALLET_SEEDS', 'PASSCODE'])
    expect(kinds(`${name}=abcdefgh1234`), name).toEqual(['env_secret'])
  for (const content of ['KEYBOARD=abcdefgh1234', 'PASSES=abcdefgh1234', 'PWDX=abcdefgh1234', 'api_key=abcdefgh1234', 'API_KEY=short']) expect(kinds(content), content).toEqual([])
})

test('the scanner flags every name the previous release flagged (a superset), over a corpus of names', async () => {
  const { SECRET_PATTERNS } = await import('../src/discord/local.ts')
  // The env_secret pattern exactly as public main had it before the whole-part rule.
  const before = /^[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|SEED|MNEMONIC|PRIVATE)[A-Z0-9_]*\s*=\s*\S{8,}/gm
  const now = SECRET_PATTERNS['env_secret']!
  const hit = (re: RegExp, line: string) => { re.lastIndex = 0; return re.test(line) }
  const prefixes = ['', 'A', 'X_', 'API_', 'SSH_', 'DB_', 'GPG_', 'MON', 'TURN', 'BY', 'MY_APP_', 'WALLET_', 'AWS_SECRET_', '_', '9']
  const words = ['KEY', 'KEYS', 'PASS', 'PASSWD', 'PASSWDS', 'PASSPHRASE', 'PASSCODE', 'PWD', 'SEED', 'SEEDS', 'TOKEN', 'TOKENS', 'SECRET', 'PASSWORD', 'MNEMONIC', 'PRIVATE',
    'KEYBOARD', 'KEYRING', 'PASSES', 'PASSENGER', 'PASSPORT', 'SEEDLING', 'MONKEY', 'TURNKEY', 'BYPASS', 'BOARD', 'NAME', 'PATH']
  const suffixes = ['', '_ID', 'S', '_FILE', 'X', '2', '_OLD', 'ING']
  let flaggedBefore = 0, added = 0
  for (const p of prefixes) for (const w of words) for (const x of suffixes) for (const value of ['abcdefgh1234', 'short']) {
    const line = `${p}${w}${x}=${value}`
    const was = hit(before, line), is = hit(now, line)
    if (was) { flaggedBefore++; expect(is, line).toBe(true) }
    if (is && !was) added++
  }
  expect(flaggedBefore).toBeGreaterThan(1000)
  // It also flags names the old pattern missed, such as a bare TOKEN or KEY_ID.
  expect(added).toBeGreaterThan(0)
  for (const line of ['TOKEN=abcdefgh1234', 'KEY_ID=abcdefgh1234', 'PWD=abcdefgh1234']) expect(hit(before, line) || !hit(now, line), line).toBe(false)
})
