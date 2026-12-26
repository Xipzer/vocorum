// How the time to mask a text grows with its size. Masking runs on the hub's only thread, so
// a text at the size limit must cost about eight times one an eighth of its size, whatever it
// is made of. The tests compare times with each other, not with a limit in milliseconds, so a
// busy machine does not fail them.
import { expect, test } from 'vitest'
import { BLOCK_BYTES, parseBlock } from '../src/board-blocks.ts'
import { findSecrets } from '../src/discord/local.ts'
import { PLAIN_MAX, plainText } from '../src/sessions.ts'
import { maskSecrets } from '../src/mask-secrets.ts'
import { maskBlocks as masked } from './masked-blocks.ts'
import { inTurn } from './helpers.ts'

// The largest text the hub masks at once.
const TEXT_BYTES = 1024 * 1024
// `unit` repeated to `size` characters, between a start and an end.
type Shape = (size: number) => string
const fill = (unit: string, start = '', end = 'x\n'): Shape => (size) => start + unit.repeat(Math.max(1, Math.floor((size - start.length - end.length) / unit.length))) + end
// A start whose length is a share of the size, then the unit.
const led = (lead: string, share: number, middle: string, unit: string, end = '\n'): Shape => (size) => fill(unit, lead.repeat(Math.floor((size * share) / lead.length)) + middle, end)(size)

// Time spent running, on this process's own CPU clock (user and system), in milliseconds.
// Masking is synchronous and runs on one thread: its CPU time is the work itself, and does not
// grow while other programs have the processor, as the wall clock does.
const timed = (run: () => void) => { const started = process.cpuUsage(); run(); const { user, system } = process.cpuUsage(started); return (user + system) / 1000 }
// Well under the 8 of a square, with room for a pattern whose cost is bounded but not flat.
const NEAR_LINEAR = 3
// The work at the large size against the same number of characters at an eighth of it: 1 when
// the time grows with the size, 8 when it grows with its square. A loaded machine still adds
// a little CPU time (caches emptied by other programs, the collector), only ever more, so each
// size counts by the fastest of its runs. The two are run in turn, so a busy stretch falls on
// both: three rounds, then more for as long as it still looks slow, for up to half a minute.
// A square stays near 8 however often it is run.
function growth(work: (text: string) => void, shape: Shape, large: number) {
  const small = shape(large / 8), big = shape(large)
  expect(big.length).toBeGreaterThan(large * 0.9)
  expect(big.length).toBeLessThanOrEqual(large)
  work(small)
  let eighths = Infinity, whole = Infinity
  const until = performance.now() + 30_000
  for (let i = 0; i < 3 || (whole >= eighths * NEAR_LINEAR && performance.now() < until); i++) {
    eighths = Math.min(eighths, timed(() => { for (let k = 0; k < 8; k++) work(small) }))
    whole = Math.min(whole, timed(() => work(big)))
  }
  return whole / eighths
}

const name = (n: number) => 'A'.repeat(n)
const fenced = (unit: string, start: string, end: string, kind = 'log') => fill(unit, '```board:' + kind + '\n' + start, end + '\n```\n')

const hostile: Record<string, Shape> = {
  'ordinary text': fill('The quick brown fox jumps over the lazy dog.\n', '', ''),
  'values before their names': fill('"value": "x1y2z3w4", "type": "a", '),
  'values with fields under them': fill('value: x1y2z3w4\ntype: a\n'),
  'many values on one line': fill('value: 0 } '),
  'words that are something': fill('x1y2z3w4 is the '),
  'variables in quotes that never close': fill('-e "API_TOKEN=x y '),
  'inputs that never name themselves': fill('<input value="x" '),
  'a password of words, line after line': fill('password: blue horse 7\n', '', ''),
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
  // name = value, name: value, "name": "value": names of every kind, with and without a value.
  'short assignments': fill('a='),
  'a secret name assigned again and again': fill('KEY='),
  'a secret name and a colon': fill('key: '),
  'a secret name, a colon and an equals sign': fill('key:=key::key=='),
  'assignments of a value that goes': fill('API_KEY=abc12345 '),
  'assignments of a value that stays': fill('max_tokens=4096 '),
  'quoted names and values': fill('"apiKey": "abc12345", '),
  'a quote that never closes after each name': fill('KEY="'),
  'three kinds of quote that never close': fill('KEY=\'a KEY=`b KEY="c '),
  'one long name, then a value': fill('A', '', '_KEY=abc12345\n'),
  'names at the scan bound with a value': fill(`${name(155)}_KEY=1 `),
  'names past the scan bound with a value': fill(`${name(170)}_KEY=1 `),
  'letters and hyphens': fill('a-'),
  'secret words and hyphens': fill('KEY-'),
  'secret words and dots': fill('key.'),
  'escaped line ends before a name': fill('\\nKEY='),
  'escaped line ends and tabs': fill('\\n\\t'),
  'credentials with one character': fill('pwd=1 '),
  'qualified keys': fill('api_key=ab '),
  'harmless keys': fill('sort_key=ab '),
  'camelCase keys of many words': fill('openaiApiKeyFile=x '),
  'counted names with counts': fill('pass=12 seed=42 '),
  'token counts': fill('token_count=0 '),
  'a credential and a very long run of stars': fill('*', 'password=', '\n'),
  'a credential and a very long run of hyphens, then a letter': fill('-', 'pwd: ', 'x\n'),
  'strong env lines that start with a state': fill('PASSWORD=none of it\n', '', ''),
  'a strong env line with a state and a very long run of spaces': fill(' ', 'PASSWORD=ok', 'x\n'),
  'names of many short words at the bound': fill(`${'a_'.repeat(70)}key=1 `),
  'hyphenated names': fill('x-api-key: ab '),
  'a very long run of hyphens before a name': fill('-', '', 'key=1\n'),
  'hyphens and words before a name, again and again': fill('a-b-key=1 '),
  'capital letters in rows before a key': fill('ABCDEFGHIJKLMNOPQRSTUVWXYZAbKey=1 '),
  'strong names with short values': fill('pwd=abcd '),
  'strong names after a colon': fill('password: word '),
  'strong names with words that are no values': fill('pass: ok. '),
  'a strong name and one very long run of full stops': fill('.', 'pass: ', 'x\n'),
  'a strong name and a word, then full stops': fill('.', 'pass: ok', '\n'),
  'a strong name and one very long word': fill('a', 'pwd=', '\n'),
  'strong camelCase names with short values': fill('dbPass=abcd '),
  'the plural that is weak': fill('TOKENS'),
  'the plural assigned': fill('tokens=abcd '),
  'the singular before a letter s, at the name bound': fill(`${name(60)}TOKENS${name(60)}=abcd `),
  'strong env lines with short values of several words': fill('PASS=a b c\n', '', ''),
  'a block of pairs under strong labels': fenced('{"label":"Password","value":"abcd"},', '{"items":[', '{"label":"a","value":"b"}]}', 'status'),
  'a block of rows under a strong column': fenced('["abcd"],', '{"columns":["pwd"],"rows":[', '["a"]]}', 'table'),
  'types after a colon': fill('password: string '),
  'unions of types': fill('token: string | undefined '),
  'generic types': fill('secret: Optional[List[str]] '),
  'a type and one very long run of spaces': fill(' ', 'password: str', 'x\n'),
  'a type and a bar, then a very long run of spaces': fill(' ', 'password: str |', 'x\n'),
  'a type and a union that never ends': fill('str | ', 'password: ', '\n'),
  'a generic that never closes': fill('Optional[', 'password: ', '\n'),
  'a generic of arguments that never closes': fill('str, ', 'password: Optional[', '\n'),
  'a type with suffixes that never end': fill('[]', 'password: str', '\n'),
  'types that are almost types': fill('password: Optional[str, x] '),
  'type words alone': fill('string '),
  'generic names alone': fill('Optional[Promise<Array<'),
  'types with defaults': fill('secret: str = abcd '),
  'a type, an equals sign and a very long run of spaces': fill(' ', 'secret: str =', 'x\n'),
  'optional fields': fill('token?: '),
  'question marks': fill('?'),
  'seed phrases, one to a line': fill('seed: abandon ability able\n', '', ''),
  'seed phrases along one line': fill('seed: ab cd '),
  'short seeds far apart on one line': fill('seed: ab' + ' '.repeat(64)),
  'one seed phrase of very many words': fill('word ', 'mnemonic: ', '\n'),
  'a one word seed and a very long run of spaces': fill(' ', 'seed: abandon', '\n'),
  'one word seeds, one to a line': fill('walletSeed=abandon\n', '', ''),
  'numeric seeds with words after them': fill('seed: 42 is fine '),
  'env lines with values of several words': fill('KEY=two words here\n', '', ''),
  'env lines with values too short to be secrets': fill('KEY=a b\n', '', ''),
  'short spaced values far apart on one line': fill('KEY=a b' + ' '.repeat(64)),
  'one env line with a very long value of words': fill('word ', 'KEY=', '\n'),
  'one env line with a short value and a very long run of spaces': fill(' ', 'KEY=a b', '\n'),
  'a name and one very long value': fill('x', 'KEY=', '\n'),
  'a name and one very long value with a digit': fill('x1', 'KEY=', '\n'),
  'a name and one very long quoted value': fill('x', 'KEY="', '\n'),
  'a name and one very long number': fill('1,', 'KEY=', '\n'),
  'a name and a number that ends in letters': fill('TZ', 'KEY=1', '!\n'),
  'a value of closing brackets': fill(']', 'KEY=a', '\n'),
  'a value of brackets that close what it opens': fill(')', 'KEY=(', '\n'),
  'a value of quotes': fill('"', 'KEY=a', '\n'),
  'spaces after the equals sign': fill(' ', 'KEY=', 'x\n'),
  'a name, an equals sign and blanks': fill('KEY= \t'),
  'backslashes in a quoted value': fill('\\', 'KEY="', '\n'),
  'escaped quotes in a quoted value': fill('\\"', 'KEY="', '\n'),
  'stylesheet properties named as keys': fill('--voice-key: #36363b;'),
  'a stylesheet property and one long value of words': fill('red ', '--voice-key: ', '\n'),
  'a stylesheet property and one very long word': fill('a-', '--voice-key: ', '\n'),
  'a stylesheet property and a function that never closes': fill('rgb(', '--voice-key: ', '\n'),
  'a stylesheet property and a very long run of spaces': fill(' ', '--voice-key: red', 'x\n'),
  'a stylesheet property and many functions that close': fill('a() ', '--voice-key: ', '\n'),
  'a stylesheet property and many known functions that close': fill('rgb(0) ', '--voice-key: ', '\n'),
  'many stylesheet properties that end late': fill('--voice-key: ' + 'rgb(0) '.repeat(40) + ';'),
  'stylesheet properties that never end': fill('--a-key: red '),
  'code that works a seed out': fill('seed = seed + 1; '),
  'declared keys of many calls': fill('const key = a.b(c).d(e); '),
  'code that never ends, after a declared key': fill('a + ', 'const key = ', '\n'),
  'declared keys inside each other': fill('const key = (key = '),
  'code that is almost code': fill('const token = f(a b); '),
  'functions named as keys': fill('key: (a, b, c) => a, '),
  'a function whose arguments never end': fill('a, ', 'key: (', '\n'),
  'placeholders in a declared key': fill('const key = `${a.b}`; '),
  'an object of numbers under a seed': fill('seed: { value: 0 } '),
  'an object of numbers that never closes': fill('a: 1, ', 'seed: { ', '\n'),
  'words with something between them under a key': fill('key: `a:${b.c}` '),
  'a key of bytes that never closes': fill('11, ', 'const secretKey = [', '\n'),
  'a key of bytes with no spaces': fill('11,', 'secretKey=[', ']\n'),
  'many short keys of bytes': fill('secretKey = [1, 2, 3, 4] '),
  'a key that asks for names again and again': fill("const key = a.closest('b') "),
  'credentials with a default, again and again': fill("const token = a.b || 'hunter2'; "),
  'credentials with quotes that never close': fill('const token = a.b || "x '),
  'a credential and a statement that never ends': fill("f('ab', ", 'const token = ', '\n'),
  'credentials with a remark on one line': fill('const token = a.b; // word '),
  'a credential and one very long remark': fill('word ', 'const token = a.b; // ', '\n'),
  'objects under a credential': fill('dbPass = { a: { b: '),
  'camelCase words': fill('aKey'),
  'camelCase names assigned': fill('aKeyPassSeed='),
  'capital words': fill('KeyPassSeedPwd'),
  // Authorization headers, bearer tokens and URLs.
  'the header name repeated': fill('Authorization: '),
  'the header name with no space': fill('Authorization:'),
  'the header and one long credential': fill('a', 'Authorization: ', '\n'),
  'the header and a long run of scheme letters': fill('a-', 'Authorization: ', ' \n'),
  'the header with its scheme repeated': fill('Authorization: Bearer '),
  'half the header name': fill('Proxy-Author'),
  'the word Bearer': fill('Bearer '),
  'a tool and many flags': fill('-u ', 'curl '),
  'tools without a flag': fill('mysql redis-cli gh secret set docker login '),
  'echo and pipes': fill('echo a | '),
  'cookies': fill('a1b2=c3d4;', 'Cookie: '),
  'the word cookie': fill('Cookie: a='),
  'headers in quotes that never close': fill('-H "X-Token: '),
  'addresses with a user': fill('https://a1b2c3d4'),
  'bold names': fill('**token:** '),
  'stars after a name': fill('*', 'token'),
  'rows of a table': fill('| token | a1b2 |\n'),
  'one row of many cells': fill('| token '),
  'strings open over lines': fill('password="a\n'),
  'one string open over all lines': fill('a1 b2\n', 'password="'),
  'fences below a name': fill('password:\n```\n'),
  'one fence never closed': fill('a1b2\n', 'password:\n```\n'),
  'a map of values': fill('  a: b1\n', 'password:\n'),
  'maps in maps': fill('password:\n '),
  'quotes in a chat': fill('> password:\n'),
  'lines that begin with a mark': fill('  || a\n', 'const token = a\n'),
  'backslashes at the end': fill('--token \\\n'),
  'fields without a value': fill('{"name":"password","type":"a","kind":"b"},'),
  'names in brackets': fill('env["TOKEN"] = a.b; '),
  'lists of two': fill('["token", "x-1"], '),
  'lists that never close': fill('["token", "x-1", '),
  'tools as lists': fill('"curl", "-u", '),
  'a list of one tool and many flags': fill('"-u", ', '"curl", '),
  'settings without a value': fill('git config --global token '),
  'values fed to a tool': fill('--password-stdin <<< '),
  'sudo and spaces': fill('sudo '),
  'curl and cookies': fill('curl -b a1=b2 '),
  'symbols of Ruby': fill(':password => a.b, '),
  'names that could be cut into fields': fill('name: tokenabcdeabcdeabcdeabcdeabcdeabcdeabcdeabcde'),
  'fields with nothing between them': fill('x-api-key:AA'),
  'names beside words': fill('password is '),
  'names beside a quote that never closes': fill('password "a '),
  'long names beside words': fill('a_password '),
  'tags of a secret': fill('<password>'),
  'one tag of many attributes': fill(' name="a"', '<property'),
  'open brackets of tags': fill('<a '),
  'headings of a password': fill('### Password\n', '\n'),
  'points of a password': fill('- **Password**\n', '\n'),
  'seed phrases': fill('Seed phrase: abandon ability able about '),
  'one long seed phrase': fill('abandon ', '\nSeed phrase: '),
  'fences under a password': fill('### Password\n```\n', '\n'),
  'headings with nothing below': fill('**Password**\n\n', '\n'),
  'a long cell under a password': fill(' ', '\n| password |\n|---|\n| a', 'b |\n'),
  'rows under a password': fill('| a | b2c3d4e |\n', '\n| user | password |\n|---|---|\n', ''),
  'tables of passwords': fill('| a | password |\n|---|---|\n| b | c1d2e3f |\n\n', '\n', ''),
  'rules of a table': fill('|---|---|\n', '\n| a | password |\n', ''),
  'a rule that never ends': fill('---|', '\n| password |\n|', 'x\n'),
  'dashes': fill('-', '\n| password |\n|', '|\n'),
  'logins without a tool': fill('-u me:'),
  'addresses with a key': fill('https://rpc.x.io/v2/a1b2c3d4e5f6a1b2c3d4e5f6 '),
  'one long address': fill('a1/', 'https://rpc.x.io/'),
  'addresses that run together': fill('https://rpc.x.io'),
  'pairs without a value': fill('name: token\n'),
  'pairs on one line': fill('{"name":"token","value":'),
  'a pair and one long name': fill('a', 'name: '),
  'flags without a value': fill('--token '),
  'a flag and one long name': fill('a-', '--token-'),
  'flags in quotes': fill('"--token", "'),
  'calls that never close': fill('("token", "'),
  'the word curl': fill('curl -u '),
  'one curl and many colons': fill('a: -u b', 'curl '),
  'quotes as a shell writes them': fill(`'"'"'`, `--token '`),
  'escaped quotes that never close': fill('\\\\"token\\\\":\\\\"a'),
  'escaped literals added up under a name': fill('\\\\"token\\\\"=\\\\"a\\\\"+'),
  'one escaped literal and a long line': fill('\\\\"token\\\\"=\\\\"\\\\" + b '),
  'long runs of backslashes after a name': fill('\\\\', '"token":'),
  'lists in JSON that never close': fill('"token":['),
  'numbers behind a seed': fill('12,', 'seed='),
  'names whose lines stay open': fill('token = f(\n'),
  'names with nothing behind them': fill('token:\n'),
  'names in a string that never ends, on one line': fill('//\\"token\\": \\"'),
  'names with a YAML block mark behind them': fill('token: |\n'),
  'one YAML block of many lines': fill('  abc def\n', 'token: |\n'),
  'a name with nothing behind it and long words below': fill(`password:\n${'x'.repeat(300)} y\n`),
  'a name with nothing behind it and short words below': fill(`mnemonic:\n${'abc '.repeat(90)}1\n`),
  'addresses without a scheme that never reach their host': fill('me:hunter2'.repeat(20) + ' '),
  'an address in JSON that never ends': fill(':\\/\\/me:x'),
  'an address in an address that never ends': fill('%3A%2F%2Fme%3Ax'),
  'network users': fill('net user me x9 '),
  'user and password headings': fill('user / password\n'),
  'user and password headings on one line': fill('login & pw: '),
  'commands over many lines': fill('curl https://example.com \\\n'),
  'many logins under one command over many lines': fill(' -u me:hunter \\\n', 'curl a \\\n'),
  'names that may be underlined': fill('Password\n'),
  'underlined names and empty lines': fill('Password\n====\n\n'),
  'headings of a page': fill('<h2>Password</h2>'),
  'headings of a page over many lines': fill('<h2>Password</h2>\n<p>\n'),
  'heads of lists': fill('user,password\n'),
  'a list whose head names a password': fill('me,hunter2x9\n', 'user,password\n'),
  'a head of many fields': fill('password,', '', 'a\nb\n'),
  'rules of a drawn table': fill('+---+---+\n', '| user | password |\n'),
  'one long rule': fill('+---', '', '\n'),
  'a drawn table': fill('| me | hunter2x9 |\n', '| user | password |\n+---+---+\n'),
  'names of every strength whose lines stay open': fill('token = [\nseed: {\nkey = f(\nsecretNames: {\n'),
  'names one after another on one line': fill('key: '),
  'names and brackets one after another on one line': fill('token = ( '),
  'names in one long open line': fill('token=(', 'a\n'),
  'an open line and a long one of quotes': fill("'a',", 'token = f(\n'),
  'open lines and long lines in turn': fill(`token = [\n${'x '.repeat(500)}\n`),
  'Bearer and one long token': fill('a', 'Bearer ', '!\n'),
  'Bearer and tokens one short of the length': fill('Bearer aaaaaaaaaaaaaaa '),
  'URL schemes': fill('a://'),
  'URLs with a user and a password and no host': fill('a://b:c '),
  'URLs with a password at the bound': fill(`x://u:${'p'.repeat(1100)} `),
  'a URL with one long user': fill('a', 'x://', ':b\n'),
  'a URL and colons': fill('a:', 'x://', '\n'),
  'scheme letters and marks': fill('ab+.-'),
  'dotted words': fill('a.'),
  'URLs with passwords': fill('x://a:b@c '),
  // Blocks whose JSON is read and masked string by string, also when they stay text.
  'a block of many short strings': fenced('"a",', '{"lines":[', '"a"]}'),
  'a block of many strings that are assignments': fenced('"API_KEY=abc12345",', '{"lines":[', '"a"]}'),
  'a block of label and value pairs': fenced('{"label":"API_KEY","value":"abc12345"},', '{"items":[', '{"label":"a","value":"b"}]}', 'status'),
  'a block of table rows': fenced('["API_KEY","abc12345"],', '{"columns":["a","b"],"rows":[', '["a","b"]]}', 'table'),
  'a block of table columns named as secrets': fenced('"token",', '{"rows":[["abc12345"]],"columns":[', '"a"]}', 'table'),
  'a block of fields named as secrets': fenced('"apiKey":"abc12345",', '{', '"a":1}', 'status'),
  'a block of nested lists that never close': fenced('[', '{"a":', ''),
  'a block of nested lists': (size) => { const n = Math.floor((size - 40) / 2); return '```board:status\n{"a":' + '['.repeat(n) + ']'.repeat(n) + '}\n```\n' },
  'a block of nested objects': fenced('{"a":', '', '1'),
  'a block of one long string of assignments': fenced('KEY=abc12345 ', '{"lines":["', '"]}'),
  'a block that is one long escaped string': fenced('\\u0041', '{"label":"', '"}', 'step'),
}

test.each(inTurn(Object.entries(hostile), 80))('masking time grows with the size of the board, not its square: %s', (_, shape) => {
  expect(growth((text) => void masked(text), shape, TEXT_BYTES)).toBeLessThan(NEAR_LINEAR)
}, 600_000)

// A log has no cap of its own: one line of four megabytes, without a line end in it.
test.each([['escaped names whose string never ends', '//\\"token\\": \\"'], ['fields of JSON', '{"token":"abc12345","n":1},'], ['names with values', 'password=a1b2c3d4 '], ['flags', '--token '], ['names in a sentence', 'password is '], ['encoded data', 'QUJD+/']])('one line of four megabytes is masked in bounded time: %s', (_, unit) => {
  const shape = fill(unit, '', 'x')
  expect(growth(maskSecrets, shape, 4_000_000)).toBeLessThan(NEAR_LINEAR)
  expect(timed(() => { maskSecrets(shape(4_000_000)) })).toBeLessThan(10_000)
}, 600_000)

test('validating a block grows with its size, whatever its text is made of', () => {
  for (const unit of [' ', '\t', ' \n', '\n', ' x', '\t\n ']) {
    const shape: Shape = (size) => JSON.stringify({ path: 'a.ts', patch: unit.repeat(Math.floor((size - 64) / (JSON.stringify(unit).length - 2))) + 'x' })
    expect(growth((body) => void parseBlock('diff', body), shape, BLOCK_BYTES)).toBeLessThan(NEAR_LINEAR)
  }
}, 600_000)

test('the import scanner grows with the size of a message', () => {
  for (const unit of ['TOKEN', 'KEY_', 'eyJ', 'A', 'KEY\n', 'PASS \n', 'A_KEY_', 'MNO']) {
    expect(growth((content) => void findSecrets({ content }), fill(unit, '', '\n'), TEXT_BYTES)).toBeLessThan(NEAR_LINEAR)
  }
}, 600_000)

test('the session summary reads the start of a long message, and all of one that fits', () => {
  for (const unit of ['[', '[a](', '*a ', '_a ', '`a ', '||a ', '**a ', '```', '# ', ' ', '\n']) {
    expect(growth((text) => void plainText(text), fill(unit, 'x', ''), 1024 * 1024)).toBeLessThan(NEAR_LINEAR)
  }
  expect(plainText('**bold** [link](https://example.test/a) `code`')).toBe('bold link code')
  expect(plainText('a'.repeat(PLAIN_MAX + 10))).toHaveLength(PLAIN_MAX)
}, 600_000)

test('what is masked: a value that could be a secret, after a name that is one, wherever the name starts', () => {
  // Indents and diff marks, in every order: the name and what is before it stay, the value goes.
  expect(masked('API_TOKEN=abc12345\n  + export DB_PASSWORD = hunter2x\n- SECRET_KEY=k-1234\n \t-\t KEY=abcd1234\n\t \t+seed = "nine words"\n   passes=abc12345\nmonkey=abc12345\n+ + TOKEN=abc12345\na TOKEN=abc12345\n'))
    .toBe('API_TOKEN=[redacted]\n  + export DB_PASSWORD = [redacted]\n- SECRET_KEY=[redacted]\n \t-\t KEY=[redacted]\n\t \t+seed = "[redacted]"\n   passes=abc12345\nmonkey=abc12345\n+ + TOKEN=[redacted]\na TOKEN=[redacted]\n')
  // A name is a secret's name with up to 64 characters on each side of the word.
  expect(masked(`${name(63)}_TOKEN_${name(63)}=v1234567\n${name(63)}_KEY=v1234567\nKEY_${name(64)}=v1234567\n`)).toBe(`${name(63)}_TOKEN_${name(63)}=[redacted]\n${name(63)}_KEY=[redacted]\nKEY_${name(64)}=[redacted]\n`)
  expect(masked(`${name(65)}_TOKEN=v1234567\nA${name(160)}_KEY=v1234567\n`)).toBe(`${name(65)}_TOKEN=v1234567\nA${name(160)}_KEY=v1234567\n`)
  // The same inside a block, where each string is masked after it is decoded.
  const log = (...lines: string[]) => '```board:log\n' + JSON.stringify({ lines }) + '\n```'
  expect(masked(log('  + API_TOKEN=abc12345 def', 'run API_TOKEN=abc12345 pnpm test'))).toBe('```board:log\n{"redacted":true,"lines":["  + API_TOKEN=[redacted]","run API_TOKEN=[redacted] pnpm test"]}\n```')
  expect(masked(log('- export DB_PASSWORD = hunter2x', 'monkey=abc12345'))).toBe('```board:log\n{"redacted":true,"lines":["- export DB_PASSWORD = [redacted]","monkey=abc12345"]}\n```')
  // A web token, also right after other text and with a long header.
  const part = (n: number) => 'eyJ' + 'a'.repeat(n)
  expect(masked(`id ${part(20)}.${part(20)}.${'s'.repeat(20)} end\n`)).toBe('id [redacted] end\n')
  expect(masked(`${part(5000)}.${part(2000)}.${'s'.repeat(20)}\n`)).toBe('[redacted]\n')
  // Encoded data is not read for key shapes: an inlined picture's base64 that holds one by chance
  // stays as it is; a key in the text beside it is still masked.
  const picture = `data:image/png;base64,${'iVBORw0+Kgo/'.repeat(100)}AKIAABCDEFGHIJKLMNOP${'Qk9+P/'.repeat(100)}`
  expect(masked(`<img src="${picture}">\n`)).toBe(`<img src="${picture}">\n`)
  expect(masked(`${'abc+/'.repeat(300)}AKIAABCDEFGHIJKLMNOP${'abc+/'.repeat(300)} AKIAABCDEFGHIJKLMNOP\n`)).toBe(`${'abc+/'.repeat(300)}AKIAABCDEFGHIJKLMNOP${'abc+/'.repeat(300)} [redacted]\n`)
  expect(masked(`key_${part(3)}${part(20)}.${part(20)}.${'s'.repeat(20)}.x\n`)).toBe('key_[redacted].x\n')
  // Trailing space is cut from a block's text as before, and only there.
  expect(parseBlock('diff', JSON.stringify({ path: 'a', patch: '\n\n+a  \n  +b \t\n \n' }))).toMatchObject({ block: { patch: '+a  \n  +b' } })
  expect(parseBlock('log', JSON.stringify({ lines: ['  a  b \t', ' '] }))).toMatchObject({ block: { lines: ['  a  b', ''] } })
})

const S = 'hunter2hunter2hunter2'
const block = (kind: string, value: unknown) => '```board:' + kind + '\n' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n```'

test('a secret is found behind the marks a line can start with, after ":" as after "=", under a camelCase name, in a header and in a URL', () => {
  const lines = [`API_KEY=${S}`, `- API_KEY=${S}`, `* API_KEY=${S}`, `1. API_KEY=${S}`, `> API_KEY=${S}`, `> > API_KEY=${S}`, `$ export API_KEY=${S}`, `# API_KEY=${S}`, `ENV API_KEY=${S}`, `++ API_KEY=${S}`,
    `[10:00:01] API_KEY=${S}`, `2026-11-28T10:00:01Z API_KEY=${S}`, `| API_KEY=${S} |`, `\`API_KEY=${S}\``, `Run \`API_KEY=${S} pnpm test\` first`, `API_KEY: ${S}`, `password: ${S}`, `password := ${S}`,
    `"apiKey": "${S}"`, `apiKey=${S}`, `const token = "${S}";`, `let dbPassword = '${S}'`, `curl -H "X-Api-Key: ${S}" https://example.com`, `--api-key=${S}`, `url?access_token=${S}&page=2`,
    `Authorization: Bearer ${S}`, `authorization: ${S}`, `curl -H 'Authorization: Basic ${S}' https://example.com`, `"Proxy-Authorization": "Bearer ${S}"`, `sent as Bearer ${S} today`,
    `postgres://app:${S}@db.example.test/x`, `clone https://ci:${S}@git.example.test/a/b.git now`, `redis://:${S}@cache.example.test:6379`]
  for (const line of lines) {
    const out = masked(`## Now\n${line}\n`)
    expect(out, line).not.toContain(S)
    // Only the value goes: what is around it reads as before.
    // (An unquoted value runs to the next space, so the rest of a query string goes with it.)
    expect(out, line).toBe(`## Now\n${line.replace(S, '[redacted]').replace('&page=2', '')}\n`)
    // And the same as a line of a log, of a diff, and in a block that stays text.
    for (const text of [block('log', { lines: [line] }), block('diff', { path: 'a', patch: `@@ -1 +1 @@\n+\t${line}` }), block('diff', { path: 'a', patch: `+\t${line}`, typo: 1 }), block('note', { text: line })]) expect(masked(text), line).not.toContain(S)
  }
})

test('what stays readable: a state under any name, a count under a name that is not a credential, a type after a colon, and what is not an assignment', () => {
  const kept = [
    // The lines the audit found wrongly blanked, and the rule's own list, as written.
    'key = value', 'sort_key=name', 'primary_key=id', 'max_tokens=4096', 'tokens = 12,431 in', 'tokens = 12,431 in, 2,210 out', 'token_count=0', 'is_private=false', 'private = true', 'PASS = 12 FAIL = 0', 'pass: ok', 'seed=42', 'random_seed=1234',
    // A state, or text with no letter or digit, under any name.
    'secret_santa = on', 'token: undefined', 'secret: none', 'Password: required', 'password=none', 'API_KEY=unset', 'db_pass = disabled', 'GITHUB_TOKEN=', 'password = ""', 'password: ***', 'pwd=-', 'PWD=/', 'pwd: ~', 'api_key: ...',
    // Weak names: the bare KEY and KEYS, PRIVATE, TOKENS, a key, token or seed with only harmless words, and key_id.
    'Key: implement the parser first', 'the key: 32 bytes long', 'sort_key: name', 'key: value', 'keys = a, b', 'key=abc', 'KEY=hunter', 'max_tokens: many', 'tokens=plenty', 'is_private: maybe', 'private_ip = 10.0.0.5',
    'foreign_key=user_id', 'partition_key = region', 'cache_key: v2', 'public_key=abcdef', 'index_key=name', 'group_key=team', 'row_key=r1', 'map_key=a', 'lookup_key=slug', 'shortcut_key = ctrl', 'hot_key=f5', 'sortKey: name',
    'key_id=abc', 'keyId: k1', 'token_limit=8192', 'token_usage: 1,204', 'token_budget = 20k', 'total_token_count=0',
    // The same with hyphens; a diff's "-" before a bare name is not a word of it.
    '--sort-key=name', '--max-tokens=4096', '--seed=42', '--random-seed=1234', '-key = value', '-pass=12', '--key=abc',
    // Bare PASS and SEED with a number or an outcome: test output and generator seeds.
    'PASS: yes', 'pass: ok.', 'Pass: passed!', 'Pass: all 14 suites', 'pass: abc', 'pass_rate: 98.5%', 'pass_count: twelve', 'passRate: high', 'PASS = passed', 'pass=12', 'PASS: 12/14', 'seed: 42', 'SEED=7 for this run', 'seed: 42 is the default', 'seeds = 3', 'np_seed=0', 'torch_manual_seed: 1234', 'fail: failed',
    // After a colon a type is not a value, under any name.
    'password: string', 'token?: string', 'token?: string | undefined', 'apiToken: string | undefined', 'password: string;', '(password: string, token: Buffer) => void', 'password: Optional[str] = None', 'token: Promise<string | undefined>',
    'secret: Record<string, string[]>', 'pwd: varchar(255),', 'password: string  // the hash', 'secret: str  # set at start', 'seed: string', 'mnemonic: string[]', 'passphrase?: string | null', 'password: String!',
    'token: bytes', 'secret: any', 'password: text', 'dbPassword: Optional[List[str]]', 'tokens: Array<Record<string, number>>', 'private_key: Buffer', 'api_key: uuid', 'secret: str = None', 'token: string = ""',
    // A stylesheet's own properties, whatever their name: colours, lengths, words, functions.
    '--voice-key: #36363b;', '--private-reply-bg: rgb(88 101 242 / 12%);', '--voice-key: var(--group-line);', '--private-reply-bg: rgb(var(--accent-rgb) / 0.05);', ':root{--api-key:#fff;--token-gap:0 1px 2px var(--a)}', '  --secret-shadow: 0 1px 3px rgba(0, 0, 0, .4), inset 0 0 0 1px transparent ;', '--password-ink: color-mix(in srgb, white 20%, transparent)}',
    // Not an assignment, or not a name the rule knows.
    'if (token == expected12345) return', 'token => refresh12345(token)', 'Token::from12345(x)', 'Authorization: required for every route', 'Authorization: Bearer tokens are checked first', 'the bearer of bad news',
    'https://example.com:8080/a@b', 'see https://example.com/a?x=1', 'keyboard=us-intl-2', 'monkey=12345678', 'passes=12', 'bypass=on1234567']
  for (const line of kept) {
    expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${line}\n`)
    expect(masked(block('log', { lines: [line] })), line).toBe(block('log', { lines: [line] }))
  }
  // A Python diff that changes a limit reads as it was written, and is not marked.
  const patch = '@@ -3,3 +3,3 @@\n client.messages.create(\n-    max_tokens=1024,\n+    max_tokens=4096,\n )'
  expect(masked(block('diff', { path: 'llm.py', patch }))).toBe(block('diff', { path: 'llm.py', patch }))
})

test('what is masked under a credential: any value, a number, a date and one character included; a qualified key and a qualified PASS or SEED the same', () => {
  const lines: Array<readonly [string, string]> = [
    // The sixteen lines of the review, as written: each was hidden by the old rule.
    ['DB_PASSWORD=123456', 'DB_PASSWORD=[redacted]'], ['PASSCODE=0000', 'PASSCODE=[redacted]'], ['PWD=1234', 'PWD=[redacted]'], ['password=12345678', 'password=[redacted]'], ['export DB_PASSWORD=12345678', 'export DB_PASSWORD=[redacted]'],
    ['token=123456', 'token=[redacted]'], ['SECRET=2026-11-29', 'SECRET=[redacted]'], ['password=abc', 'password=[redacted]'], ["password='x y'", "password='[redacted]'"], ['PASSWORD=pass', 'PASSWORD=[redacted]'],
    ['api_key=hunter', 'api_key=[redacted]'], ['API_KEY=p@ss', 'API_KEY=[redacted]'], ['PRIVATE_KEY=letmein', 'PRIVATE_KEY=[redacted]'], ['ENCRYPTION_KEY=qwerty', 'ENCRYPTION_KEY=[redacted]'], ['SSH_KEY=admin', 'SSH_KEY=[redacted]'],
    ['OPENAI_API_KEY=secret', 'OPENAI_API_KEY=[redacted]'],
    // Credential words: no number is exempt, no value is too short, an outcome is a value.
    ['db_pass=hunter', 'db_pass=[redacted]'], ['DB_PASS=123456', 'DB_PASS=[redacted]'], ['password: correcthorse', 'password: [redacted]'], ['password: 123456', 'password: [redacted]'], ['pwd=letmein', 'pwd=[redacted]'], ['pwd=1', 'pwd=[redacted]'],
    ['secret: swordfish', 'secret: [redacted]'], ['token: abcdef', 'token: [redacted]'], ['token: abc', 'token: [redacted]'], ['password: pw1', 'password: [redacted]'], ['passphrase=failed', 'passphrase=[redacted]'], ['MNEMONIC = word', 'MNEMONIC = [redacted]'],
    ['passcode := open', 'passcode := [redacted]'], ['client_secret=test', 'client_secret=[redacted]'], ['x (pwd=letmein) y', 'x (pwd=[redacted]) y'], ['- dbPass: hunter', '- dbPass: [redacted]'], ['"accessToken": "abcd"', '"accessToken": "[redacted]"'],
    ['TOKEN_TTL=3600s', 'TOKEN_TTL=[redacted]'], ['token_expiry=2026-12-01T10:00:00Z', 'token_expiry=[redacted]'], ['tokenizer_steps=12', 'tokenizer_steps=[redacted]'], ['password="none of it"', 'password="[redacted]"'],
    // A value that only starts with a state is a value; one that is a state with a full stop is too.
    ['PASSWORD=none of your business', 'PASSWORD=[redacted]'], ['PASSWORD=12 monkeys', 'PASSWORD=[redacted]'], ['password: ok.', 'password: [redacted]'],
    // KEY with another word, unless that word is plainly harmless: an unknown one errs to strong.
    ['apiKey=abc', 'apiKey=[redacted]'], ['secret_key = 1', 'secret_key = [redacted]'], ['signing_keys: a,b', 'signing_keys: [redacted]'], ['KEY_SIZE=2048', 'KEY_SIZE=[redacted]'], ['PIN_KEY=123456', 'PIN_KEY=[redacted]'],
    ['public_api_key=abc', 'public_api_key=[redacted]'], ['key_ids=a1', 'key_ids=[redacted]'], ['sshKeyFile: id_ed25519', 'sshKeyFile: [redacted]'],
    // A name written with hyphens is judged whole, as one with underscores is.
    ['x-api-key: abc', 'x-api-key: [redacted]'], ['--api-key=abc', '--api-key=[redacted]'], ['run --db-pass=123456 now', 'run --db-pass=[redacted] now'], ['--wallet-seed=42', '--wallet-seed=[redacted]'],
    // PASS and SEED with another word, and bare with a value that is no number and no outcome.
    ['PASS=letmein', 'PASS=[redacted]'], ['Pass=all', 'Pass=[redacted]'], ['pass_rate=98.5%', 'pass_rate=[redacted]'], ['tests_pass: skipped', 'tests_pass: [redacted]'],
    // After a colon PASS and its outcome names are labels: weak, so only what looks like a secret goes.
    ['pass: hunter2', 'pass: [redacted]'], ['Pass: "correct horse"', 'Pass: "[redacted]"'], ['pass_count: a1b2c3d4', 'pass_count: [redacted]'], ['db_pass: abc', 'db_pass: [redacted]'], ['pass: str = abc', 'pass: str = [redacted]'], ['seed: abandon', 'seed: [redacted]'], ['SEED=0x1f2e', 'SEED=[redacted]'],
    ['wallet_seed=42', 'wallet_seed=[redacted]'], ['  walletSeed: abandon,', '  walletSeed: [redacted],'], ['random_seed=abc', 'random_seed=[redacted]'],
    // Weak names when the value looks like a secret.
    ['key=abc12', 'key=[redacted]'], ['KEY=abcdefghijklmnopqrstuvwxyz', 'KEY=[redacted]'], ['sort_key=hunter2hunter2', 'sort_key=[redacted]'], ['token_count=abc12345', 'token_count=[redacted]'], ['private: "changeme"', 'private: "[redacted]"'],
    // The price: a state that is not on the list, a type that is not on it, or the first word of a sentence under a credential goes as well.
    ["Secret: don't tell", 'Secret: [redacted] tell'], ['Token: valid', 'Token: [redacted]'], ['password: my secret phrase', 'password: [redacted] secret phrase'], ['apiKey: CryptoKey,', 'apiKey: [redacted],'],
    // A type word is a value after "=", and after a colon when it is not the whole value.
    ['password=string', 'password=[redacted]'], ['token = Buffer', 'token = [redacted]'], ['password: stringent', 'password: [redacted]'], ['password: string here', 'password: [redacted] here'],
    ['password: Optional[hunter]', 'password: [redacted]'], ['secret: uuid4hex', 'secret: [redacted]'],
    // The default after a type is judged as any assigned value.
    ['secret: str = "hunter2x"', 'secret: str = "[redacted]"'], ['secret: str = Field(...)', 'secret: str = [redacted]'], ['token?: string = abcd1234', 'token?: string = [redacted]'], ['token?: "abcd1234"', 'token?: "[redacted]"'],
    // A seed phrase or a passphrase of several words goes whole, wherever its name stands; also one that starts with a type word.
    ['seed: abandon ability able about above absent', 'seed: [redacted]'], ['seed: any ability able about', 'seed: [redacted]'], ['MNEMONIC=abandon ability able', 'MNEMONIC=[redacted]'],
    ['[10:00:01] walletSeed: abandon ability able', '[10:00:01] walletSeed: [redacted]'], ['x passphrase := correct horse battery', 'x passphrase := [redacted]'], ['  + backup_mnemonic: zoo zoo zoo wrong', '  + backup_mnemonic: [redacted]'],
    ['| SEEDS = abandon ability | ok |', '| SEEDS = [redacted]'], ['seed: ab cd', 'seed: [redacted]'], ['seed: abandon,', 'seed: [redacted],'], ['seed_phrase = "abandon ability able"', 'seed_phrase = "[redacted]"'],
    // Env lines: the value is the rest of the line, also when it is short.
    ['PASSWORD=my secret phrase', 'PASSWORD=[redacted]'], ['  - export DB_PASS = two words \t', '  - export DB_PASS = [redacted] \t'], ['+API_TOKEN=fixture value', '+API_TOKEN=[redacted]'], ['SEED=a b', 'SEED=[redacted]'], ['token = getToken(request)', 'token = [redacted]'],
    ['API_TOKEN="fixture value with spaces"', 'API_TOKEN="[redacted]"'], ['api_key=abc123', 'api_key=[redacted]']]
  for (const [line, out] of lines) {
    expect(masked(`${line}\n`), line).toBe(`${out}\n`)
    if (line === out) continue
    // A log line loses its trailing space; nothing else differs there or on a diff's line.
    expect(masked(block('log', { lines: [line] })), line).toBe(block('log', { redacted: true, lines: [out.trimEnd()] }))
    // (A line that has its own mark in front is not put behind a second one.)
    if (!/^[ +\-]/.test(line)) expect(masked(block('diff', { path: 'a', patch: `@@ -1 +1 @@\n+${line}` })), line).toBe(block('diff', { redacted: true, path: 'a', patch: `@@ -1 +1 @@\n+${out.trimEnd()}` }))
  }
})

test('a value beside a name: a status item, a table row or column, a JSON field; in valid blocks and in blocks that stay text', () => {
  const read = (text: string) => JSON.parse(masked(text).split('\n')[1]!) as Record<string, any>
  expect(read(block('status', { items: [{ label: 'API_KEY', value: S }, { label: 'apiKey', value: S }, { label: 'x-api-key', value: S }, { label: 'Password:', value: 'postgres' }, { label: 'Branch', value: S }] })).items.map((i: { value: string }) => i.value))
    .toEqual(['[redacted]', '[redacted]', '[redacted]', '[redacted]', S])
  // Under a strong label a short word goes too; under a weak one it stays.
  expect(read(block('status', { items: [{ label: 'Password', value: 'hunter' }, { label: 'Token', value: 'abcd' }, { label: 'Key', value: 'primary' }, { label: 'Tokens', value: 'plenty' }, { label: 'Pass', value: 'ok' }] })).items.map((i: { value: string }) => i.value))
    .toEqual(['[redacted]', '[redacted]', 'primary', 'plenty', 'ok'])
  expect(read(block('table', { columns: ['user', 'pwd', 'key'], rows: [['sam', 'letmein', 'name'], ['kim', 'failed', 'id'], ['lee', 'none', 'k1']] })).rows).toEqual([['sam', '[redacted]', 'name'], ['kim', '[redacted]', 'id'], ['lee', 'none', 'k1']])
  // A number written as text under a credential goes; under a seed or a count it stays.
  expect(read(block('status', { items: [{ label: 'Password', value: '123456' }, { label: 'api-key', value: 'abc' }, { label: 'Seed', value: '42' }, { label: 'Pass', value: 'failed' }, { label: 'Token count', value: 'abc12345' }, { label: 'token_count', value: '12' }] })).items.map((i: { value: string }) => i.value))
    .toEqual(['[redacted]', '[redacted]', '42', 'failed', 'abc12345', '12'])
  // A sentence, a number or a word under such a label is not a secret.
  const plain = { items: [{ label: 'Key', value: 'Use the new parser everywhere' }, { label: 'Tokens', value: '12,431 in' }, { label: 'Private', value: 'yes' }, { label: 'Seed', value: '42' }, { label: 'Token usage', value: S }] }
  expect(masked(block('status', plain))).toBe(block('status', plain))
  expect(read(block('table', { columns: ['name', 'value', 'note'], rows: [['API_KEY', S, 'rotate soon'], ['REGION', S, 'x'], ['DB_PASSWORD', 12345678, null]] })).rows).toEqual([['API_KEY', '[redacted]', 'rotate soon'], ['REGION', S, 'x'], ['DB_PASSWORD', 12345678, null]])
  expect(read(block('table', { columns: ['user', 'password'], rows: [['sam', S], ['kim', 'none']] })).rows).toEqual([['sam', '[redacted]'], ['kim', 'none']])
  expect(read(block('status', { items: [{ label: 'API_KEY', value: S }] })).redacted).toBe(true)
  // A block that is JSON and does not validate keeps its shape, with every decoded string masked.
  const invalid = read(block('status', `{"items":[{"label":"API_KEY","value":"${S}"}],"apiKey":"${S}","id":"sk-\\u0061${'a'.repeat(31)}","deep":{"list":["+\\tDB_PASSWORD=${S}",{"token":"${S}","count":3}]},"typo":1}`))
  expect(invalid).toEqual({ items: [{ label: 'API_KEY', value: '[redacted]' }], apiKey: '[redacted]', id: '[redacted]', deep: { list: ['+\tDB_PASSWORD=[redacted]', { token: '[redacted]', count: 3 }] }, typo: 1 })
  // Too large to be a block, an unknown kind, a list and not an object: still JSON, still masked by its strings.
  expect(masked(block('log', { lines: [`+\tAPI_KEY=${S}`, ...Array(90).fill('x'.repeat(290))] }))).not.toContain(S)
  expect(masked(block('status', [{ label: 'API_KEY', value: S }]))).toBe(block('status', [{ label: 'API_KEY', value: '[redacted]' }]))
  // Not JSON at all: masked as the text it is, also where an escaped tab or line end comes before a name.
  expect(masked(block('diff', `{"path":"a","patch":"+\\tAPI_KEY=${S}`))).toBe(block('diff', '{"path":"a","patch":"+\\tAPI_KEY=[redacted]'))
  expect(masked(block('diff', `{"path":"a","patch":"context\\nDB_PASSWORD=${S}", "x"`))).toBe(block('diff', '{"path":"a","patch":"context\\nDB_PASSWORD=[redacted]", "x"'))
  // JSON nested deeper than any block: text, masked.
  const deep = '['.repeat(40) + `"API_KEY=${S}"` + ']'.repeat(40)
  const kept = masked(block('status', `{"a":${deep}}`))
  expect(kept).not.toContain(S); expect(kept).toContain(`{"a":${'['.repeat(40)}"API_KEY=[redacted]`)
})

test('a line of code that works a value out is no secret, whatever it is called, nor is one number beside a seed', () => {
  for (const line of ['seed = seed + 0x6D2B79F5 | 0;', 'seed = (seed + 0x6D2B79F5) | 0', 'seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);', 'let seed = hash(name);', 'seed = mix(title);', 'const seed = Math.floor(Math.random() * 1e9)',
    'function rand(seed = Date.now()) {', '<button onclick="seed = seed + 1">', "const key = names.join(',')", 'const key = event.key.toLowerCase()', 'const key = btn.dataset.date;', 'var key = iso(year, month, d);', 'const key = `${a.id}:${b}`', 'return { key: input.key, size: input.size }',
    'onKeyDown: (e) => drag.onKeyDown(id, e),', 'password: function (v) {', 'const token = this.cookieToken(req)', 'const apiKey = config.apiKey', 'token = process.env.TOKEN', 'const seeds = rows.map((r) => r.seed)', "const key = a + '|' + b;", "const token = cookie!.split('=')[1]!", 'const token = (page: Page) =>', 'const key = names.map((n) => {', 'key=key+1;', 'password = opts.password']) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${line}\n`)
})

test('the lines of a real page: an object of numbers, an element asked for by name, a member, words with something between them', () => {
  for (const line of ['sat: G.sat, seed: { value: 0 } })', 'rows.map((row, i) => ({ row, key: keys[i] }))', 
    'draft.turn.tokens = tokens.input + tokens.cache.read;', 'draft.cached = { tokens: tokens.cache.read + tokens.cache.write, at: event.created };']) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${line}\n`)
  for (const [line, secret] of [['seed: { value: abandon }', 'abandon'], ['seed: { value: hunter2 }', 'hunter2'], ['seed: [abandon, ability, able]', 'able'], ['key: agent[hunter2]', 'hunter2'], ["const token = localStorage.getItem('hunter2')", 'hunter2'], ["const token = decode('correct-horse')", 'horse'],
    ["const key = f('hunter2')", 'hunter2'], ['key: `hunter2hunter:${id}`', 'hunter2'], ['dbPass: `hunter:${id}`', 'hunter'], ['KEYS=keys.abcdefghij', 'abcdef']] as const) expect(masked(`## Now\n${line}\n`), line).not.toContain(secret)
})

// The rule: a literal beside a secret's name never shows, wherever in the line it stands; when in
// doubt it is hidden. Every name, in every line of code below, with every literal in the place of @, and then with what may show there.
const spots = ['N = @', 'const N = @;', 'let N = opts.N || @', 'N = opts.N ?? @;', 'const N = f(a, @)', 'const N = f(a, @, b).c;', 'const N = await load(@)', 'N: @,', '{ size: 1, N: opts.N || @ }', 'const N = ok ? a.b : @', 'const N = ok ? @ : a.b;', 'const N = a.b + @ + c.d;', 'const N = [a.b, @]',
  'N = N + @', 'const N = (x) => @', 'N: (x) => f(x, @),', 'const N = function () { return @ }', 'const N = { prod: @ }', 'const N = { a: b.c, prod: { x: @ } }', 'const N = Math.max(a, @)', 'const N = new Map([[a, @]])', 'function f(N = @) {', 'f({ N: g(@) })',
  "const N = '' || @", "const N = a.b || '' || @", 'const N = `${a.b}` + @', 'if (a) { N = b.c || @ }', '<button onclick="N = N + 1 || @">', 'export const N: string = @', 'this.N = this.N || @;']
const quoted = ['hunter2hunter2', 'correct-horse', 'Tr0ub4dor&3', 'q7Zx-91kd', 'abc12345']
const credentials = ['password', 'dbPassword', 'apiKey', 'api_key', 'accessToken', 'token', 'clientSecret', 'dbPass', 'wallet_seed', 'privateKey']

const ways = [['a board', masked], ['a page', (text: string) => maskSecrets(text, true)]] as const

test.each(ways)('a literal beside the name of a credential never shows, wherever in the line it stands: %s', (_, masked) => {
  const shown: string[] = []
  for (const name of credentials) for (const spot of spots) {
    const line = (value: string) => `## Now\n${spot.replaceAll('N', name).replace('@', () => value)}\n`
    for (const secret of quoted) for (const quote of ["'", '"', '`']) if (!(spot.includes('"') && quote === '"') && masked(line(quote + secret + quote)).includes(secret)) shown.push(line(quote + secret + quote))
    // Inside a template, a number, and a list of them.
    if (!spot.includes('`')) for (const secret of quoted) if (masked(line(`\`\${a.b}:${secret}\``)).includes(secret)) shown.push(line(`\`\${a.b}:${secret}\``))
    for (const secret of ['1234567890', '482913', '0x6D2B79F5A1']) if (masked(line(secret)).includes(secret)) shown.push(line(secret))
  }
  expect(shown.map((line) => line.trim().slice(7))).toEqual([])
  expect(masked(`## Now\nconst token = f(${'a.b, '.repeat(200)}'hunter2')\n`)).not.toContain('hunter2')
})

test.each(ways)('nor in a remark after it, nor beside a seed, nor beside a key that is only called key: %s', (_, masked) => {
  const shown: string[] = []
  for (const name of [...credentials, 'seed', 'key']) for (const code of ['N = N + 1;', 'const N = opts.N;', 'const N = f(a.b)', 'N: opts.N,', 'const N = `${a}:${b}`;', "const N = '';", 'let N = null;']) for (const mark of ['//', '/*', '#']) for (const said of ['hunter2hunter2', 'correcthorsebattery', '482913', 'was q7Zx-91kd', "'abc12345'", 'abandon ability able about above absent absorb abstract absurd abuse access accident']) {
    // Beside a value too short to be a key, one that is only called key looks no further; nor does it mind a word or a number.
    if (name === 'key' && (/f\(a\.b\)|''|null/.test(code) || /^(?:correcthorse|482913)/.test(said))) continue
    const line = `${code.replaceAll('N', name)} ${mark} ${said}`, word = said.split(' ').at(-1)!.replaceAll("'", '')
    if (masked(`## Now\n${line}\n`).includes(word)) shown.push(line)
  }
  for (const name of ['seed', 'random_seed']) for (const spot of spots.filter((spot) => !/\{ (?:prod|a):|=> |function \(\)/.test(spot))) for (const secret of quoted) {
    const line = spot.replaceAll('N', name).replace('@', () => `'${secret}'`)
    if (masked(`## Now\n${line}\n`).includes(secret)) shown.push(line)
  }
  // One that is only called key is asked further from a first value of eight characters on, as it always was: a page is full of it.
  for (const spot of ['const key = convert(first.value, @)', 'key: convert(@),', 'key = opts.key || @;', 'const key = first.value ? @ : null', 'const key = `${first.value}` + @', 'const tokens = tokens.input + @', 'const key = names.join(@)', 'const key = [first.value, @]']) for (const secret of quoted) {
    const line = spot.replace('@', () => `'${secret}'`)
    if (masked(`## Now\n${line}\n`).includes(secret)) shown.push(line)
  }
  expect(shown).toEqual([])
})

test('a literal still being written never shows, nor one behind a value that is masked already; a quote that ends what the statement stands in is none', () => {
  const shown: string[] = [], secret = 'q7Zxhunter91kd'
  for (const line of ['const token = opts.token || @', 'const apiKey = f(a, @', 'let dbPass = a.b + @', "const secret = '' || @", 'seed = seed + @', 'const token = [redacted] || @', "const token = '[redacted]' || @"]) for (const quote of ["'", '"', '`', '\\"'])
    for (const end of [4, secret.length, secret.length + 1]) { const open = line.replace('@', () => (quote + secret + quote).slice(0, quote.length + end)); if (masked(`## Now\n${open}\n`).includes(secret.slice(0, 4))) shown.push(open) }
  for (const open of ["const key = f(a, 'Zx81kQ9f", "const sshKeys = { a: 'Zx81kQ"]) if (masked(`## Now\n${open}\n`).includes('Zx81')) shown.push(open)
  if (masked(`## Now\nconst token = f(${'a.b, '.repeat(75)}'${secret.repeat(4)}')\n`).includes('hunter')) shown.push('over the length that is read')
  expect(shown).toEqual([])
  for (const line of ["{ sql: 'DELETE FROM sessions WHERE token_hash = ?', args: [hash] },", "[{ text: 'PASSWORD=[redacted]', level: 'info' }]", '<button onclick="token = opts.token">Read it again</button>']) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a line that ends open after the name of a secret has its value on the lines below: %s', (_, masked) => {
  const shown: string[] = [], hidden: string[] = []
  for (const name of ['password', 'const token', 'let apiKey', 'client_secret', 'const wallet_seed']) for (const secret of ['hunter2hunter2', 'q7Zx-91kd', 'correcthorsebattery']) {
    for (const form of ["N = f(\n  '@'\n)", "N = f(a,\n  b,\n  '@',\n)", "N =\n  '@'", 'N =\n  @', 'N:\n  @', 'N:\n  "@"', 'N: |\n  @', 'N: |-\n  @', 'N: >\n  @', 'N: >-\n  @', 'N: |2\n  @', 'N: |2-\n  other\n\n  @', 'N: !!str\n  @', 'N: &p >\n  two @', 'N: # old\n  @', 'N:\n  - @', 'N:\n  - a.b\n  - @', "N = a.b ||\n  '@'", "N = a.b ??\n  '@'", "N = [\n  '@',\n]", "N = a.b +\n  '@'", "N = f(g(\n  a.b),\n  '@')", "N = f( // of the vault\n  '@')", "N = f(\n\n  '@')", 'N = f(\r\n  `@`\r\n)', "N = f(\n  '@"])
      if (masked(`## Now\n${form.replace('N', () => name).replace('@', () => secret)}`).includes(secret)) shown.push(form.replace('N', () => name))
  }
  for (const name of ['const password', 'passphrase']) if (masked(`## Now\n${name} = {\n  ...a,\n  b: 'correcthorsebattery',\n}\n`).includes('horse')) shown.push(name)
  for (const list of ['const secretKey = [\n  1148,\n  8512,\n  2003,\n]', 'const wallet_seed = Uint8Array.from([\n  11, 48, 85,\n  12, 49, 86\n])']) if (/1148|8512|2003|48, 85|49, 86/.test(masked(`## Now\n${list}\n`))) shown.push(list)
  if (masked('## Now\nmnemonic:\nabandon ability able about above absent\n').includes('ability')) shown.push('phrase')
  expect(shown).toEqual([])
  for (const text of [
    'Token:\n\nThe token is kept in the vault.', 'The password:\nThe vault holds it.', 'const token =\n  config.token;', 'const token = await read(\n  opts.path,\n  3,\n)', "onToken: (e) => {\n  say('Hello-World-1')\n}", "function token(a) {\n  return 'Hello-World-1'\n}",
    "const token = a.b\nsay('Hello-World-1')", "const token = read(a)\nconst name = 'Jane-Doe-12'", "const key = [\n  'Enter',\n  'Space',\n]", 'tokens:\n  input: 1200\n  output: 340', 'token: >-\nsay Jane-Doe-12', 'notes: |\n  Jane-Doe-12 came', "const token = read(\n  a.b,\n)\nsay('Hello-World-1')", 'const token = f(\n  // From the vault, not from the settings.\n  a.b)',
    // The first line itself may be hidden, as it is without the others.
  ]) if (masked(`## Now\n${text}\n`).split('\n').slice(2).join('\n') !== `${text}\n`.split('\n').slice(1).join('\n')) hidden.push(masked(text))
  expect(hidden).toEqual([])
})

test.each(ways)('a list of numbers behind a seed or a secret is hidden whole, with brackets or without: %s', (_, masked) => {
  for (const name of ['seed', 'WALLET_SEED', 'const seeds', 'password']) for (const list of ['1148,8512,2003,1777', '1148, 8512, 2003, 1777, 9999', '1148 8512 2003 1777', '[1148, 8512, 2003, 1777]', '0x1148, 0x8512, 0x2003, 0x1777', '"1148,8512,2003,1777"'])
    for (const mark of [' = ', '=', ': ', ':\n  ']) expect(masked(`## Now\n${name}${mark}${list}\nnext`), name + mark + list).not.toMatch(/1148|8512|2003|1777|9999/)
  for (const line of ['seed: 42', 'seed = 1234567', 'tokens: 1200, 340, 20, 11', 'seed: 42, 7 runs', 'steps: 1, 2, 3, 4, 5']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('JSON written without spaces, and JSON inside a string, however deep, lose each secret and nothing else: %s', (_, masked) => {
  const secret = 'two hunter2hunter2', all = [
    { token: secret, name: 'Jane-Doe-12' }, { password: `a"b\\${secret}` }, { apiKey: `it's ${secret}`, x: 1 }, { tokens: 1200, password: secret }, { key: true, token: secret }, { secret: null, password: secret }, { tokens: [1, 2, 3], password: secret },
    { keys: ['a'], password: secret }, { keys: ['}]'], token: secret }, { usage: { tokens: { in: 1 } }, password: secret }, { secret: { a: secret } }, { password: [secret, secret] }, { Authorization: 'Basic hunter2hunter2', x: 1 }, { a: [{ db_password: 482913, api_key: secret }] },
  ]
  for (const value of all) for (let text = JSON.stringify(value), deep = 0; deep < 4; deep++, text = JSON.stringify({ msg: text })) expect(masked(`## Now\n${text}\n`), text).not.toMatch(/hunter2|482913/)
  for (let text = JSON.stringify({ tokens: 1200, name: 'Jane Doe-12', steps: ['a', 'b'], ok: true }), deep = 0; deep < 4; deep++, text = JSON.stringify({ msg: text })) expect(masked(`## Now\n${text}\n`)).toBe(`## Now\n${text}\n`)
  expect(masked('## Now\n{"password":482913,"name":"Jane Doe-12"}\n')).toBe('## Now\n{"password":[redacted],"name":"Jane Doe-12"}\n')
})

test.each(ways)('code and pages of JSON that a log writes as a string lose each literal of a secret\'s statement: %s', (_, masked) => {
  const secret = 'two hunter2hunter2'
  for (const line of [`const token = "abc12345" + "${secret}"`, `const token = "" + "${secret}"`, `password = "x" "${secret}"`, 'password = "abc12345" // hunter2hunter2', `{"tokens":1200,\n"password":"${secret}"}`, `{"tokens":[1,2],\n"password":"${secret}"}`])
    for (let text = JSON.stringify({ msg: line }), deep = 0; deep < 3; deep++, text = JSON.stringify({ msg: text })) expect(masked(`## Now\n${text}\n`), text).not.toMatch(/hunter2/)
  expect(masked('## Now\n{"msg":"const token = \\"abc12345\\" + \\"hunter2hunter2\\"","name":"Jane Doe-12"}\n')).toBe('## Now\n{"msg":"const token = [redacted]","name":"Jane Doe-12"}\n')
  expect(masked('## Now\n{\\"token\\": \\"[redacted]; password=hunter2hunter2\\"}\n')).not.toMatch(/hunter2/)
  for (const plain of ['{"msg":"{\\"token\\": \\"\\", \\"name\\": \\"Jane Doe-12\\"}"}', '{"msg":"token = \\"\\"\\nnext \\"Jane Doe-12\\""}']) expect(masked(`## Now\n${plain}\n`)).toBe(`## Now\n${plain}\n`)
})

test.each(ways)('a password given to a tool, in a header, a cookie or an address goes: %s', (_, masked) => {
  const shown: string[] = []
  for (const line of [`login --password=@`, `login --password='two @'`, 'x --password="@"', `x -password=@`, `curl -H "Authorization: Basic @" x`, `curl -H 'Authorization: @' x`, `curl -H "X-Api-Key: @" x`, `curl -H "X-Auth-Token: two @" x`, `curl -H 'Private-Token: @' x`, `curl -H "Cookie: session=@; a=b" x`, 'Cookie: sid=@', 'Set-Cookie: sid=@; Path=/', `curl --cookie "sid=@" x`, 'https://me:@@host/x', 'https://:@@host/x', 'postgres://a:@@h/db', 'mysql -u root -p@ db', 'docker login -u me -p @ reg', 'mongosh -u a -p @', 'redis-cli -a @ ping', 'sshpass -p @ x', `git clone https://oauth2:@@git.host/x`, `wget --user=a --password=@ x`, `http --auth a:@ x`, 'curl -ua:@ x', 'curl --user=a:@ x', 'fetch(u, { headers: { "x-api-key": "@" } })', 'https://h/x?token=@&a=b', 'https://h/x?api_key=@', 'ssh-keygen -N @', 'openssl enc -k @ x', 'openssl enc -pass pass:@ x', 'set -x API_TOKEN @', 'setx API_TOKEN @', 'gh secret set TOKEN --body @', 'gh secret set API_KEY -b "@"', "TOKEN='@' cmd", 'echo @ | docker login --password-stdin']) for (const secret of ['hunter2hunter2', 'hunter']) { const text = line.replace('@', () => secret); if (masked(`## Now\n${text}\n`).includes('hunter')) shown.push(text) }
  expect(shown).toEqual([])
  expect(masked('## Now\nhttps://hunter2hunter2@github.com/x\n')).toBe('## Now\nhttps://[redacted]@github.com/x\n')
  for (const line of ['mkdir -p dir/x', 'psql -p 5432', 'docker run -p 80:80 x', 'mysql -u root -p', 'tar -u a:b', 'cp -p a b', 'tsc -p tsconfig.json', 'claude -p "say hello"', 'docker login -u me -p $PW reg', 'curl -u $U:$P x', 'curl -u "$U:$P" x', 'curl -H "Accept: text/html" -H "X-Total: 12" x', 'curl -H "Authorization: Bearer $TOKEN" x', 'Cookie: theme=dark; lang=en', 'Set-Cookie: theme=dark; Max-Age=0; Domain=chat.example-1.test; Path=/a1b2c3d4', 'echo "$PW" | docker login --password-stdin', 'https://me@bitbucket.org/x', 'ssh://git@host/x', 'set -x EDITOR vim-9', 'set -euo pipefail', 'https://example.test/@name/12345']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a name in bold, as a chat writes it, and a row of a table lose the value behind them: %s', (_, masked) => {
  for (const line of ['**Password:** @', '**Password**: @', '- **API token**: `@`', '1. **Token:** @, for a day', '*Password:* @', '__Password:__ @', '***Password:*** @', '**Password** = @', '<b>Password:</b> @', '<b>Password</b>: @', '> **Password:** `@`', '**DB_PASSWORD:** "@"', '| password | `@` |', '| **API token** | `@` |', '| password | @2x |', '| password | **@2x** |', '| password | `482915` |'])
    for (const secret of ['hunter2hunter2', 'hunter']) expect(masked(`## Now\n${line.replace('@', () => secret)}\n`), line).not.toMatch(/hunter/)
  for (const line of ['**Token**', '**Tokens:** 1200', '| password | Meaning |', '| token | name | count |', '| token | `$TOKEN` |', '**Name:** Jane-Doe-12', '| name | Jane-Doe-12 |', 'a ** token ** b-12345', '**Password:**', '2 * key * a1b2c3d4']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a value that goes on or begins on a line below goes, by the mark it begins with, an open string, a fence, a quote in a chat: %s', (_, masked) => {
  const shown: string[] = []
  for (const text of ["const token = ok\n  ? a\n  : '@'", "const token = opts.token\n  || '@'", "const token = a\n  ?? '@'\nnext", "const token = a\n  + '@'", "const token = a\n  .concat('@')", 'DB_PASSWORD="line one\n@"\nNEXT=1', "password: 'one\n  @'", 'token = """\n@\n"""', 'const token = `one\n@`', '> password:\n> @', '**Password:**\n@', 'Password: `@`', 'Password:\n```\n@\n```', 'Password:\n\n```\n@\n```', 'password:\n  prod: @\n  dev: @', 'login --password \\\n  @', 'export TOKEN=\\\n@', '{"name":"DB_PASSWORD","type":"string","value":"@"}', '{\n  "name": "DB_PASSWORD",\n  "type": "string",\n  "sealed": true,\n  "value": "@"\n}', '- name: DB_PASSWORD\n  type: string\n  value: @', '> **Password:**\n> `@`', 'Password: "@', '*Password:* @', '__Password:__ @', '<b>Password:</b> @', 'password = \\\n  "@"'])
    for (const secret of ['hunter2hunter2', 'hunter']) if (masked(`## Now\n${text.replaceAll('@', () => secret)}\n`).includes('hunter')) shown.push(text)
  expect(shown).toEqual([])
  for (const text of ["+const token = read()\n+ const name = 'Jane-Doe-12'", 'const token = read()\nconst name = "Jane-Doe-12"', '> token:\n\n> Jane-Doe-12', 'const token = read()\n  .then((x) => x)', 'password:\n  required: true\n  length: 12', 'const token = ok ? a : b\nsay("Jane-Doe-12")', '{"name":"password","type":"string","value":""}', '{"name":"DB_PASSWORD","type":"string"},{"name":"USER","value":"Jane-Doe-12"}', '**Token:**\n\nJane-Doe-12 has it', '| password | string |', '- name: DB_PASSWORD\n  type: string\n- name: x\n  value: Jane-Doe-12', 'secrets:\n  file: ./x-1.txt', 'password:\n  title: Too short', "say('TOKEN=')\nconst name = 'Jane-Doe-12'", 'mkdir \\\n  Jane-Doe-12']) expect(masked(`## Now\n${text}\n`)).toBe(`## Now\n${text}\n`)
  // A quote that closes one of its line opens nothing below.
  expect(masked('## Now\n// ("PRIVATE_KEY=") is read\nJane-Doe-12 "x"\n')).toContain('\nJane-Doe-12 "x"\n')
})

test.each(ways)('a name in brackets, a tool written as a list, a setting and a value given on the input lose the secret: %s', (_, masked) => {
  const shown: string[] = []
  for (const line of ['os.environ["TOKEN"] = "@"', "env['API_KEY'] = '@'", 'headers["X-Api-Key"] = "@"', 'process.env["DB_PASSWORD"] ??= "@"', 'os.environ["TOKEN"] = @1', 'new Map([["token", "@9"]])', '[["password", "@9"], ["user", "me"]]', "h.set(['X-Api-Key', '@9'])", 'ENV["TOKEN"]="@"', '$env["TOKEN"] = "@"', '$_ENV["TOKEN"] = \'@\'', 'config[:password] = "@"', '{ :password => "@" }', '"password" => "@"', "'token' => '@',", '["curl","-u","me:@"]', '["mysql","-p@"]', '["sshpass","-p","@"]', "curl -u 'me':'@'", "mysql '-p@'", 'git config user.token @', 'npm config set //registry.npmjs.org/:_authToken @', 'aws configure set aws_secret_access_key @', 'setenv TOKEN @', 'launchctl setenv TOKEN @', 'docker login --password-stdin <<< "@"', 'echo @ | gh auth login --with-token', 'echo @ | sudo -S ls', "echo '@' | sudo -S ls", 'echo root:@ | chpasswd', 'echo "root:@" | sudo chpasswd', 'REDISCLI_AUTH=@', 'SSHPASS=@', 'PGPASSWORD=@', 'MYSQL_PWD=@', 'curl -H "apikey: @" x', 'curl -b "sid=@" x', 'curl --oauth2-bearer @ x', 'keytool -storepass @', 'keytool -keypass @ -x', 'zip -P @ a.zip b', '7z a -p@ x.7z y', 'ldapsearch -x -w @ -b dc', 'security add-generic-password -a me -s x -w @', 'login --password \\\n  @'])
    for (const secret of ['hunter2hunter2', 'hunter']) { const text = line.replaceAll('@', () => secret); if (masked(`## Now\n${text}\n`).includes('hunter')) shown.push(text) }
  expect(shown).toEqual([])
  for (const line of ['login --key-id ab12', 'x --key-name abc-1', 'gen --password-length 32', 'x --token-type jwt2', 'x --session-token-ttl 3600s', 'os.environ["TOKEN"]', 'if (row["token"] === "Jane-Doe-12") x', 'env["TOKEN"] = env.OTHER', 'os.environ["USER"] = "Jane-Doe-12"', '[["name", "Jane-Doe-12"]]', '["token", "tokens"]', "['password', 'text', 'email']", 'git config user.name Jane-Doe-12', 'git config user.email a1@b.test', 'aws configure set region eu-west-2', 'setenv EDITOR vim-9', '7z a x.7z y', 'zip -r a-1.zip b-2', 'sudo -S ls', 'echo hello-12 | cat', 'grep -w Jane-Doe-12 x', 'npm config set registry https://r.example-1.test', 'cat <<< Jane-Doe-12', 'curl -b jar-1.txt x', "row['token'] = await read()", 'git config --get user.token', 'The token of a user is long', "for (const k of ['name-12', 'token']: ['Jane-Doe-12'])", "const kinds = a ? ['open-1', 'token'] : ['Jane-Doe-12']"]) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a literal beside a sure name goes also without = or :, in a sentence, a comparison, SQL and markup: %s', (_, masked) => {
  const shown: string[] = []
  for (const line of ['password `@`', 'The password is @2x.', 'user `me`, password "@"', 'Password - @2x', "ALTER ROLE me WITH PASSWORD '@'", "CREATE USER me IDENTIFIED BY '@'", '#define WIFI_PASSWORD "@"', 'requirepass @2x', 'machine x login me password @2x', 'if (password === "@") x', 'assert db_password == "@"', 'process.env.TOKEN || "@2x"', 'f(opts.secret ?? "@")', '<password>@</password>', '<property name="password">@</property>', '<input type="password" value="@">', '<add key="DbPassword" value="@" />'])
    for (const secret of ['hunter2hunter2', 'hunter']) { const text = line.replace('@', () => secret); if (masked(`## Now\n${text}\n`).includes('hunter')) shown.push(text) }
  expect(shown).toEqual([])
  for (const line of ['the token "PEPE-2"', 'token 0x12ab34cd56ef', 'a password is needed', 'password or passkey', 'pass `--dry-run-2` first', "if (e.key === 'ArrowUp-2') x", "typeof client_secret === 'string'", 'The password was changed on 12-Dec-2026', '<key>Label-2</key>', '<token>', '<input type="password" placeholder="Your-word-1">', 'tokens "abc-12"', "grep 'secret' src/x1.ts", "grep -v 'token|secret' notes-12.md", '| Password resets | **1,204** |', '| password | 80% |', 'password is required', '<password>${PW}</password>', 'docker run -v $PWD /src/app-1', 'cp -r $PWD ~/old-12x', 'pwd - /srv/me/app-12']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a value goes that stands under its name, as a heading or the head of a column, or behind an arrow: %s', (_, masked) => {
  const shown: string[] = []
  for (const text of ['### Password\n@', '**Password**\n@', '**Password**\n\n@', '**Password:**\n`@`', '## API key\n`@`', '#### Password\n\n```\n@\n```', '> ### Password\n> @', 'password → @', 'Password -> @', 'password => @', 'password ⇒ `@`', '| user | password |\n|---|---|\n| me | @ |', '| Service | API key | Note |\n| --- | :---: | --- |\n| x | `@` | y |\n| z | @ | w |', '| password | user |\n|---|---|\n| @ | me |', 'user | password\n--- | ---\nme | @'])
    for (const secret of ['hunter2hunter2', 'hunter2x9']) if (/hunter/.test(masked(`## Now\n\n${text.replaceAll('@', () => secret)}\n`))) shown.push(text)
  expect(shown).toEqual([])
  expect(masked('## Now\n| Name-1 | Password | Note |\n|---|---|---|\n| me-12 | hunter2x9 | since 12-Dec |\n\nNext-12\n')).toBe('## Now\n| Name-1 | Password | Note |\n|---|---|---|\n| me-12 | [redacted] | since 12-Dec |\n\nNext-12\n')
  for (const text of ['### Password\nChoose a long one of 12 signs.', '**Password**\nRequired', '## Token\nPEPE-2', '**Tokens**\n1,204', '| Token | Price |\n|---|---|\n| PEPE-2 | 12.5 |', '| Tokens | Cost |\n|---|---|\n| 12000 | $3 |', '| password | user |\n|---|---|\n| yes | me |', 'token → PEPE-2', '**Password**\n\n## Next-12', '| Key | Action |\n|---|---|\n| Ctrl-2 | open |', '| Tests that failed before and pass now | n |\n|---|---|\n| `item-12-x` | 1 |', '| Password source | n |\n|---|---|\n| `ADMIN_PASSWORD` | 1 |']) expect(masked(`## Now\n\n${text}\n`)).toBe(`## Now\n\n${text}\n`)
})

test.each(ways)('a value goes under a name in a list, behind a picture or in backticks, and a seed phrase wherever its name stands: %s', (_, masked) => {
  const shown: string[] = [], phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident'
  for (const text of ['- **Password**\n  @', '1. **Password**\n   `@`', '**Password**\n- `@`', '- **API key**\n  - `@`', '### \u{1F511} Password\n@', '### 3. Password\n@', '### Password (prod)\n@', '### `DB_PASSWORD`\n@', '**Password**<br>\n@', '**Password** → `@`', '| \u{1F464} User | \u{1F511} Password (new) |\n|---|---|\n| me | @ |'])
    if (/hunter/.test(masked(`## Now\n\n${text.replaceAll('@', () => 'hunter2x9')}\n`))) shown.push(text)
  for (const text of ['Seed phrase: @', '**Seed phrase:** @', '**Recovery phrase**: `@`', 'Seed phrase (12 words): @', 'seed phrase → @', 'The seed phrase is `@`', 'seed phrase:\n@', 'Mnemonic:\n\n@', '### Seed phrase\n@', '**Your recovery phrase**\n`@`', '### Seed phrase\n```\n@\n```', '| seed phrase | @ |', '| wallet | mnemonic |\n|---|---|\n| a | `@` |'])
    // Also while it is still being written.
    for (const said of [`${phrase}\n`, phrase, phrase.slice(0, 29)]) if (/ability able/.test(masked(`## Now\n\n${text.split('@')[0]}${said}`))) shown.push(text)
  expect(shown).toEqual([])
  for (const text of ['- **Password**\n- `item-12`', '- **Password**\n- **User-12**', 'Seed phrase: never share it with anybody, and keep it offline.', 'The seed phrase is never written into any file', '**Key files**\n- `src/mask-secrets-2.ts`', '### Key points\nitem-12', '**API key page**\nhttps://x.test/item/123456789012', '**Token file**\n`/srv/me/app-12/token.json`', '### Seed phrase\nTwelve words, kept offline.', '**Backup words**\nWrite them down.']) expect(masked(`## Now\n\n${text}\n`)).toBe(`## Now\n\n${text}\n`)
})

test.each(ways)('a login behind -u without its curl, and a key inside an address, go: %s', (_, masked) => {
  const hex = '7ef5d24e2c4157673144f3de9a1b2c3d', mixed = 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0dF', shown: string[] = []
  for (const line of ['  -u me:@ https://x.test', '\' -u "me:@" -m20 "$U/"', "  --user 'me:@' \\", 'curl -s \\\n  -u me:@ x', 'https://speedy-nodes-nyc.moralis.io/@/avalanche/mainnet', 'https://eth-mainnet.g.alchemy.com/v2/@', 'wss://base-mainnet.g.alchemy.com/v2/@', '[x](https://mainnet.infura.io/v3/@)', '`https://a-b.quiknode.pro/@/`', 'https://rpc.ankr.com/eth/@', 'https://discord.com/api/webhooks/123456789012345678/@', 'https://hooks.slack.com/services/T0AB/B0CD/@', 'https://lb.drpc.org/ogrpc?network=base&dkey=@', 'https://api.telegram.org/bot12345678:@/getMe', 'https://rpc.example.test/@'])
    for (const secret of [hex, mixed]) if (masked(`## Now\n${line.replace('@', () => secret)}\n`).includes(secret)) shown.push(line)
  expect(shown).toEqual([])
  expect(masked(`## Now\nhttps://eth-mainnet.g.alchemy.com/v2/${hex}/x\n`)).toBe('## Now\nhttps://eth-mainnet.g.alchemy.com/v2/[redacted]/x\n')
  // Most keys of Discord and Alchemy have a dash or an underline in them, and are no words joined by one.
  for (const at of ['https://discord.com/api/webhooks/123456789012345678/', 'https://eth-mainnet.g.alchemy.com/v2/']) for (const key of ['aB3dE5gH7jK9-mN1pQ3sT5vX7', 'aB3dE5gH7jK9_mN1pQ3sT5vX7']) expect(masked(`## Now\n${at}${key}\n`)).toBe(`## Now\n${at}[redacted]\n`)
  for (const line of ['docker run -u 1000:1000 x', 'docker run -u app:app x', 'sudo -u bob ls', 'curl x; date -u +%H:%M', 'git push -u origin:refs/heads/part-12', `https://code.example.test/a/b/commit/${hex}12345678`, `https://rpc.example.test/tx/0x${hex}${hex}`, 'https://eth-mainnet.g.alchemy.com/v2/$KEY', 'https://eth-mainnet.g.alchemy.com/v2/${KEY}', 'https://www.alchemy.com/docs/how-to-read-erc-20-tokens-2', 'https://discord.com/api/webhooks/123456789012345678', `https://docs.example.test/${hex}`]) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test('a line with more names of secrets than any text holds is hidden from there on, and only that line', () => {
  const text = `x ${'token=a.b; '.repeat(30_000)}password=hunter2hunter2 end-12\nNext line, name-12\n`, out = maskSecrets(text)
  expect(out).not.toMatch(/hunter|end-12/)
  expect(out.endsWith('\nNext line, name-12\n')).toBe(true)
  const near = `x ${'token=a.b; '.repeat(2_000)}end-12\n`
  expect(maskSecrets(near)).toContain('end-12')
})

test.each(ways)('a pair of a name and a value loses the value when the name is a secret\'s: %s', (_, masked) => {
  for (const line of ['{"name":"DB_PASSWORD","value":"@"}', '{"key":"apiKey","value":"@","x":1}', '{"name":"DB_PASSWORD","value":482913}', '{"m":"{\\"name\\":\\"DB_PASSWORD\\",\\"value\\":\\"@\\"}"}', '- name: DB_PASSWORD\n  value: @', '- name: DB_PASSWORD\n  value: two @', '- name: "DB_PASSWORD"\n  value: "two @" # old', '{\n  "name": "DB_PASSWORD",\n  "value": "@"\n}', "{ name: 'X-Api-Key', value: '@' }", '- key: token\n  default: @', '- name: a\n  value: b\n- name: DB_PASSWORD\n  value: @\n- name: c']) for (const secret of ['hunter2hunter2', 'hunter']) expect(masked(`## Now\n${line.replace('@', () => secret)}\n`), line).not.toMatch(/hunter|482913/)
  for (const line of ['{"name":"USER","value":"Jane-Doe-12"}', '- name: DB_PASSWORD\n  valueFrom:\n    ref: x', '- name: DB_PASSWORD\n  value: $(cat x)', '- name: DB_PASSWORD\n  value: ${PW}', "{ name: 'password', value: 'Password' }", '- name: DB_PASSWORD\n- name: x\n  value: Jane-Doe-12', '- name: DB_PASSWORD\n\n  value: x', 'name: token\nvalue: string', 'The name: Jane-Doe-12, value: 3']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a command line loses the secret behind its flag, and a call the one behind the name: %s', (way, masked) => {
  const shown: string[] = []
  for (const line of ['login --password "ab"@ x', "login --password ab'two @' x", `login --password "ab"'@' x`, "login --password $'@' x", "printf '%s' '@' | docker login --password-stdin", 'echo -n "two @" | vocorum secrets add X --stdin', '--token seed=\'@\'', 'login --password @', 'login --password "two @"', "x --token '@' --y", '`tool --api-key @`', '{"cmd":"login --password @ --x"}', '{"cmd":"login --password \\"two @\\" --x"}', 'spawn("x", ["--password", "@"])', "['--api-key','@']", '--db-pass @;', '-password @', 'localStorage.setItem("token", "@")', "f('client_secret', '@')", '{"js":"f(\\"token\\", \\"@\\")"}', 'curl -u admin:@ https://x', 'curl -s -X POST --user "admin:@" x', "sshpass -p '@' ssh x", 'sshpass -p@ ssh', "--password 'it'\"'\"'s @'", '--password a\\ @', '- `--token @`: x', '(--token @)', '--passphrase "@', '$ x --secret=@']) for (const secret of ['hunter2hunter2', 'hunter']) {
    // A page's own script may say a short plain word: localStorage.setItem('token', 'none yet').
    if (way === 'a page' && secret === 'hunter' && /[a-zA-Z(]\(\\?["']/.test(line)) continue
    const text = line.replace('@', () => secret)
    if (masked(`## Now\n${text}\n`).includes('hunter')) shown.push(text)
  }
  expect(shown).toEqual([])
  for (const line of ['use --token to sign in', 'the `--password` flag', 'x --token $TOKEN --y', 'x --token "$TOKEN"', 'x --token "${API_TOKEN}"', 'x --token $(cat ~/.t) y', 'x --token <token>', 'x --password-file /run/secrets/a', 'docker login --password-stdin host1234', 'x --no-password abc12345', 'x --max-tokens 1200', 'x --key ./certs/key.pem', 'x --seed 42', 'x --token --verbose', '--sort-key name', "f('password', 'string')", "f('token', 'token')", "['password', 'username', 'email12']", 'docker run -u 1000:1000 x', "input('key', 'Enter')", 'npm run x -- --keys', 'x --token [redacted] y', 'curl -u admin:$PASS x', '--token, --password and --x', '--password …', '-key 3']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('a plain setting has its value there and no name, so a word without quotes is hidden: %s', (_, masked) => {
  const shown: string[] = []
  for (const name of ['password', 'DB_PASSWORD', 'API_TOKEN', 'apiKey', 'client_secret', 'dbPass', 'PASSPHRASE', 'wallet_seed']) for (const spot of ['N = @', 'N=@', 'N: @', 'export N=@', 'export N = @', 'set N=@', '  N: @', '- N=@', 'N = @;', 'N: @,', 'N=@ # the old one', '"N": @', '--N=@', 'app.N=@', 'N := @', 'ENV N=@', '-e N=@ run'])
    for (const secret of ['hunter', 'abc', 'correcthorse', 'my.hunter', 'hunter-two', 'hunter+two', 'hunter/two', 'hunter(two)']) { const line = spot.replace(/\bN\b/, name).replace('@', secret); if (masked(`## Now\n${line}\n`).includes(secret)) shown.push(line) }
  expect(shown).toEqual([])
})

test('in the same places a name, a call and a sum stay', () => {
  const hidden: string[] = []
  for (const name of ['seed', 'key', 'apiKey', 'token']) for (const spot of ['const N = @;', 'let N = opts.N || @', 'N = opts.N ?? @;', 'const N = f(a, @)', 'const N = await load(@)', '{ size: 1, N: opts.N || @ }', 'const N = ok ? a.b : @', 'const N = [a.b, @]', 'N = N + @', 'const N = (x) => @', 'N: (x) => f(x, @),', 'const N = new Map([[a, @]])', 'this.N = this.N || @;'])
    for (const value of ['a.b', 'read(a)', 'rows[i]', 'x + 1', "names.join(',')"]) { const line = spot.replaceAll('N', name).replace('@', () => value); if (masked(`## Now\n${line}\n`) !== `## Now\n${line}\n`) hidden.push(line) }
  expect(hidden).toEqual([])
})

test("a page's own script may hold a sum of numbers beside a seed, a short plain word and a plain remark; anywhere else such a line is hidden as it was", () => {
  for (const line of ['  seed = (seed * 16807) % 2147483647; // Lehmer', "const key = document.createElement('span')", "const token = localStorage.getItem('token')", "const key = page.querySelector('#play')", "emit({ type: 'show', key: `agent:${prompt.id}`, replyTo: null })", 'const token = opts.token; // the one he signed in with']) {
    expect(maskSecrets(`## Now\n${line}\n`, true), line).toBe(`## Now\n${line}\n`)
    expect(masked(`## Now\n${line}\n`), line).toContain('[redacted]')
  }
  for (const line of ["const key = f(a, 'Zx81kQ9f2Lm4Pq7Rt5Vw3Yb6')", 'const key = f(a, "9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c")', "tokens: [a, 'Zx81kQ9f2Lm4Pq7Rt5Vw3Yb6'],"]) for (const page of [false, true]) expect(maskSecrets(`## Now\n${line}\n`, page), line).toMatch(/redacted/)
})

test("a key's bytes are hidden to the end of their list, however they are spaced", () => {
  for (const [line, out] of [
    ['const secretKey = [11, 48, 85, 1, 200]', 'const secretKey = [redacted]'], ['const secretKey = [11,48,85,1,200];', 'const secretKey = [redacted];'], ['"secretKey": [11, 48, 85, 1, 200], "x": 1', '"secretKey": [redacted], "x": 1'],
    ['const secretKey = new Uint8Array([11, 48, 85, 1, 200]); go()', 'const secretKey = [redacted]); go()'], ['walletKey = Uint8Array.from([ 11 , 48 , 85 , 1 ])', 'walletKey = [redacted]'], ['key = [0x2b7e1516, 0x28aed2a6, 0xabf71588, 0x09cf4f3c]', 'key = [redacted]'], ['secretKey: [11, 48, 85, 1', 'secretKey: [redacted]'],
  ] as const) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${out}\n`)
})

test('what only looks like code is judged as any value', () => {
  for (const [line, secret] of [
    // Words side by side, a word with digits in it, a string of words, a key as it is written.
    ['seed = correct horse battery staple', 'horse'], ['seed = seed phrase of mine', 'phrase'], ['SEED=abandon + ability able', 'abandon'], ['password = hunter2+abc', 'hunter2'], ['api_key = abc+def/ghi==', 'abc+def'], ['const key = sdkjfhskdjfh/skjdfh+sdkjfh', 'sdkjfh'],
    ["const apiKey = decode('s3cretvalue')", 's3cret'], ['const token = f(aGVsbG8gd29ybGQ)', 'aGVsbG8'], ['const pass = `${user}:hunter2`', 'hunter2'], ['const dbPass = String(12345678)', '12345678'],
    // Nothing worked out, or nothing that proves it is code.
    ['const password = hunter2', 'hunter2'], ['const password = correcthorse;', 'correcthorse'], ['password = correct.horse.battery', 'horse'], ['DB_PASS=abc(def)', 'def'], ['DB_PASS = abc(def);', 'def'], ['DB_PASS=this.is.fine', 'fine'], ['PASSWORD=Hunter(two)', 'two'], ['seed: ab(cd)', 'cd'], ['SEED=xy(z)', 'xy'],
    // What stands after it.
    ['seed = seed + 1; // hunter2', 'hunter2'], ['seed = seed + 1 // hunter2', 'hunter2'], ['seed = seed + 1; // abandon ability able about above absent absorb abstract absurd abuse access accident', 'abandon'],
    ['seed = seed + 1; password = hunter2', 'hunter2'], ['seed = seed + 0x9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c', '9f8a'], ['seed = [seed, 1148, 8512, 2003]', '8512'], ['key = key + 0x6D2B79F5', '6D2B'], ['seed = seed + 11,48,85,2,3', '48'], ['seed = seed + 11 , 48 , 85', '48'], ['const key = pick({ password: "hunter2" })', 'hunter2'], ['seed = seed + 1; /* hunter2 */', 'hunter2'], ['seed = seed + 1; # hunter2', 'hunter2'],
    // A password made of the word itself, as people make them.
    ['PASSWORD=Password-123', '123'], ['Server=db;Password=Password-123;User=sa', '123'], ['password: password?', 'password?'], ['PASS=pass-123', '123'], ['DB_PASSWORD=my.password', 'my'], ['key=key-12345', '12345'],
    // The bytes of a key.
    [`const secretKey = [${Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256).join(',')}]`, '159,196'], ['const key = [0x2b7e1516, 0x28aed2a6, 0xabf71588, 0x09cf4f3c]', '0x2b7e1516'],
  ] as const) expect(masked(`## Now\n${line}\n`), line).not.toContain(secret)
})

test('two hyphens before a name do not hide a value that is no colour, length or word of a stylesheet', () => {
  for (const [line, out] of [
    ['--api-key: sk1234567890', '--api-key: [redacted]'], ['--token: hunter2;', '--token: [redacted];'],
    ['--token: correct-horse-battery-staple;', '--token: [redacted];'], ['--password: 12345678;', '--password: [redacted];'], ['--api-key: f(9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c);', '--api-key: [redacted];'], ['--api-key: qwertyuiopasdfghjklzxcvbnm;', '--api-key: [redacted];'],
    ['--mnemonic: abandon ability able about above absent absorb abstract absurd abuse access accident;', '--mnemonic: [redacted]'], ['--token: var(--Zx81kQ9f2Lm4);', '--token: [redacted];'], ['--password: correct', '--password: [redacted]'], ['--api-key=#36363b;', '--api-key=[redacted];'],
    ['--db-password: "hunter";', '--db-password: "[redacted]";'], ['voice-key: #36363b;', 'voice-key: [redacted];'], ['--bg-key: url(https://a.test/?token=abc12345);', '--bg-key: [redacted];'],
    ['--key-one: #36363b; API_KEY=abc12345', '--key-one: #36363b; API_KEY=[redacted]'],
  ] as const) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${out}\n`)
})

test('masking again changes nothing: what the hub kept is what it would keep', () => {
  const text = [`API_KEY=${S}`, `"apiKey": "${S}",`, `x (token=${S}) y`, `list [key=${S}]`, `Authorization: Bearer ${S}`, `postgres://app:${S}@db.example.test/x`, `| DB_PASSWORD=${S} | ok |`,
    block('status', { items: [{ label: 'API_KEY', value: S }] }), block('table', { columns: ['token'], rows: [[S]] }), block('status', `{"apiKey":"${S}","typo":1}`), block('diff', `{"patch":"+\\tAPI_KEY=${S}`)].join('\n') + '\n'
  const once = masked(text)
  expect(once).not.toContain(S); expect(masked(once)).toBe(once)
})

// The board rule as it was on main before values were judged: a line that assigns to a secret's
// name was blanked whole. Copied here as it stood, so it cannot change with the code.
const OLD_LINE = /^[ \t]*(?:[+\-][ \t]*)?(?:export[ \t]+)?(?:[A-Z0-9_]{0,64}(?:TOKEN|SECRET|PASSWORD|MNEMONIC|PRIVATE)[A-Z0-9_]{0,64}|(?:[A-Z0-9_]{0,64}_)?(?:KEYS?|PASS(?:WD|WDS|PHRASE|CODE)?|PWD|SEEDS?)(?:_[A-Z0-9_]{0,64})?)[ \t]*=[^\n]*/i

test('every line the old rule blanked still loses its value, except the lines listed here one by one (a superset), over names, line starts, separators and values', () => {
  // Credential words, qualified keys, and PASS or SEED with another word: every value goes but a state and "***".
  const strong = ['PASSWORD', 'DB_PASSWORD', 'my_passwords', 'dbPassword', 'PASSWD', 'DB_PASSWD', 'PASSPHRASE', 'GPG_PASSPHRASE', 'wallet_passphrase', 'PASSCODE', 'app_passcode', 'PWD', 'DB_PWD', 'SECRET', 'CLIENT_SECRET', 'Client_Secret',
    'SECRET_KEY', 'AWS_SECRET_ACCESS_KEY', 'TOKEN', 'API_TOKEN', 'auth_token', 'GITHUB_TOKEN', 'TOKEN_ID', 'accessToken', 'PRIVATE_TOKEN', 'MNEMONIC', 'WALLET_MNEMONIC', 'BACKUP_MNEMONIC_1',
    'api_key', 'API_KEY', 'PRIVATE_KEY', 'private_key', 'SSH_KEY', 'ssh_key', 'ENCRYPTION_KEY', 'encryption_key', 'secret_key', 'OPENAI_API_KEY', 'openai_api_key', 'SSH_KEYS', 'KEY_FILE', 'SIGNING_KEY_2',
    'db_pass', 'DB_PASS', 'DB_PASS_OLD', 'WALLET_SEEDS', 'seed_phrase', 'wallet_seed']
  // Bare PASS, and SEED bare or a generator's: a number, a state or an outcome stays.
  const counted = ['PASS', 'pass', 'SEED', 'seed', 'SEEDS', 'random_seed', 'RANDOM_SEED']
  // Often something else: only a value that looks like a secret goes.
  const weak = ['KEY', 'key', 'KEYS', 'PRIVATE', 'IS_PRIVATE', 'TOKENS', 'MAX_TOKENS', 'api_tokens', 'token_count', 'KEY_ID', 'key_id',
    'sort_key', 'primary_key', 'foreign_key', 'partition_key', 'cache_key', 'public_key', 'index_key', 'group_key', 'row_key', 'map_key', 'lookup_key', 'shortcut_key', 'hot_key']
  const other = ['monkey', 'KEYBOARD', 'passes', 'NAME', 'apiKey', 'dbPass', 'pin', 'otp']
  const starts = ['', '  ', '\t', '+', '-', '- ', ' \t-\t ', 'export ', '+ export ']
  const separators = ['=', ' = ', '\t=\t', '= ', ' =']
  // Every value the old rule hid: secrets of every shape, and numbers, dates, short values, words and outcomes too.
  const values = ['hunter2', 'abc1', 's3cr3t', 'p@ssw0rd!', 'correct-horse', 'changeme', 'postgres', 'swordfish', 'correcthorsebatterystaple', 'abcdefghijklmnopqrstuvwxyz0123', '"quoted value"', "'two words'", '"s3cr3t"', '`back ticked`',
    'my secret phrase', 'abandon ability able about above absent absorb abstract absurd abuse access accident', 'any ability able', 'string or two', 'hunter2 # the old one', '${DB_VALUE_1}', 'abc12345,', 'über-geheim', 'Optional[str]',
    '1234', '123456', '12345678', '2026-11-29', '10.0.0.5', '98.5%', 'abc', 'a', "'x y'", '"x"', 'pass', 'passed', 'failed', 'hunter', 'admin', 'qwerty', 'secret', 'letmein', 'abcd', 'abandon', '"hunter"', 'p@ss', 'a-b', 'string', 'Buffer', 'text',
    'true', 'none', 'ok', '***', '-']
  // The lines that stay readable, one by one: a name, and each value that is shown under it as written.
  // Under every name: a state, and text with no letter or digit in it.
  const state = ['true', 'none', 'ok', '***', '-']
  // Under bare PASS and a seed: a number, a date, an outcome.
  const counts = ['1234', '123456', '12345678', '2026-11-29', '10.0.0.5', '98.5%', 'pass', 'passed', 'failed']
  // Under a weak name: those, and a value that does not look like a secret (short, or a plain word).
  const plain = ['abc', 'a', "'x y'", '"x"', 'hunter', 'admin', 'qwerty', 'secret', 'letmein', 'abcd', 'abandon', '"hunter"', 'p@ss', 'a-b', 'string', 'Buffer', 'text']
  const readable: Record<string, string[]> = {
    ...Object.fromEntries(strong.map(name => [name, state])),
    PASS: [...state, ...counts], pass: [...state, ...counts], SEED: [...state, ...counts], seed: [...state, ...counts], SEEDS: [...state, ...counts], random_seed: [...state, ...counts], RANDOM_SEED: [...state, ...counts],
    KEY: [...state, ...counts, ...plain], key: [...state, ...counts, ...plain], KEYS: [...state, ...counts, ...plain], PRIVATE: [...state, ...counts, ...plain], IS_PRIVATE: [...state, ...counts, ...plain],
    TOKENS: [...state, ...counts, ...plain], MAX_TOKENS: [...state, ...counts, ...plain], api_tokens: [...state, ...counts, ...plain], token_count: [...state, ...counts, ...plain],
    KEY_ID: [...state, ...counts, ...plain], key_id: [...state, ...counts, ...plain], sort_key: [...state, ...counts, ...plain], primary_key: [...state, ...counts, ...plain], foreign_key: [...state, ...counts, ...plain],
    partition_key: [...state, ...counts, ...plain], cache_key: [...state, ...counts, ...plain], public_key: [...state, ...counts, ...plain], index_key: [...state, ...counts, ...plain], group_key: [...state, ...counts, ...plain],
    row_key: [...state, ...counts, ...plain], map_key: [...state, ...counts, ...plain], lookup_key: [...state, ...counts, ...plain], shortcut_key: [...state, ...counts, ...plain], hot_key: [...state, ...counts, ...plain],
  }
  expect(Object.keys(readable).sort()).toEqual([...strong, ...counted, ...weak].sort())
  // How a masked value reads: in quotes the quotes stay; without them the whole rest of the line goes, as the old rule took it.
  const gone = (value: string) => (/^["'`]/.test(value) ? `${value[0]}[redacted]${value[0]}` : '[redacted]')
  const cases = [...strong, ...counted, ...weak, ...other].flatMap(name => starts.flatMap(start => separators.flatMap(separator => values.map(value => ({ name, value, line: `${start}${name}${separator}${value}`, lead: `${start}${name}${separator}` })))))
  let blanked = 0, shown = 0
  const check = (c: typeof cases[number], out: string, where: string) => {
    if (!OLD_LINE.test(c.line)) { expect(other, c.line).toContain(c.name); return }
    blanked++
    if (readable[c.name]!.includes(c.value)) { shown++; expect(out, `${where}: ${c.line}`).toBe(c.line); return }
    // The name and what stands before it stay; of the value, and of what followed it on the line, nothing does.
    expect(out, `${where}: ${c.line}`).toBe(`${c.lead}${gone(c.value)}`)
  }
  // As lines of board text, many to a board.
  for (let i = 0; i < cases.length; i += 500) {
    const part = cases.slice(i, i + 500), out = masked(part.map(c => c.line).join('\n') + '\n').split('\n')
    expect(out).toHaveLength(part.length + 1)
    part.forEach((c, n) => check(c, out[n]!, 'text'))
  }
  const text = blanked
  // And as lines of a log block, where each string is masked after it is decoded.
  for (let i = 0; i < cases.length; i += 150) {
    const part = cases.slice(i, i + 150), stored = masked('```board:log\n' + JSON.stringify({ lines: part.map(c => c.line) }) + '\n```')
    const lines = (JSON.parse(stored.split('\n')[1]!) as { lines: string[] }).lines
    part.forEach((c, n) => check(c, lines[n]!, 'log'))
  }
  // Every name of the three kinds, in every form, was a line the old rule blanked (the camelCase ones it knew by their long word).
  const forms = starts.length * separators.length
  expect(text).toBe((strong.length + counted.length + weak.length) * forms * values.length)
  expect(blanked).toBe(text * 2)
  expect(shown).toBe(Object.values(readable).reduce((n, list) => n + list.length, 0) * forms * 2)
})

test.each(ways)('a remark between a name and its mark, or between the mark and the value, parts neither: %s', (_, masked) => {
  for (const line of ['password/**/ = "@"', 'password/**/="@"', 'password /* old */: "@"', 'const token /* a */ /* b */ = "@"', '"password"/**/: "@"', 'password: /**/ @', 'PASSWORD/**/=@', 'password = /* prod */ "@"', 'set("token", /**/ "@")', 'token /**/ || "@"', 'const token/**/: string/**/ = "@"', 'if(e.password==="@")go()', 'secret??"@"'])
    for (const secret of ['hunter2hunter2', 'hunter2x']) expect(masked(`## Now\n${line.replace('@', () => secret)}\n`), line).not.toMatch(/hunter/)
  for (const line of ['cp src/**/*.ts lib/**/: ok', 'a /* the token */ = 12', '/* token */ name = "Jane-Doe-12"', "print('=== Check the secrets ==='); print('Jane-Doe-12')"]) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test('a seed phrase goes by the names code has for it too', () => {
  const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident'
  for (const line of ['const seedPhrase = "@"', 'seedPhrase: @', '"recoveryPhrase": "@"', "backupWords = '@'", 'const RECOVERY_WORDS = "@"']) expect(masked(`## Now\n${line.replace('@', phrase)}\n`), line).not.toMatch(/abandon|absent|accident/)
  for (const line of ['backupWords: 12', 'seedPhrase: string', 'const seedPhrase = null']) expect(masked(`## Now\n${line}\n`)).toBe(`## Now\n${line}\n`)
})

test.each(ways)('what people and tools write without a name or a mark that says so: a PIN, a Wi-Fi key, an address without its scheme: %s', (way, masked) => {
  for (const line of ['me:§@db.example.com:5432/app', 'https:\\/\\/me:§@example.com\\/a', 'https%3A%2F%2Fme%3A§%40example.com', 'net user me §', 'net user "Sam Doe" § /add', 'wpa_passphrase "my net" §', 
    ...(way === 'a board' ? ['psk="§"', 'wpa_psk=§', 'pw: §', '**PW:** `§`'] : []), '{"auths":{"registry.example.com":{"auth":"§"}}}', 'Password – §', 'Password — `§`', 'Username / Password: me / §', '**Login & password:** me §', 'curl https://example.com \\\n  -X POST \\\n  -u me:§'])
    for (const secret of ['hunter2hunter2', 'hunter2x9']) expect(masked(`## Now\n${line.replace('§', secret)}\n`), line).not.toMatch(/hunter/)
  // In a page's script a pin and a width are numbers like any other.
  if (way === 'a board') for (const line of ['PIN: 482915', '**PIN:** 4829', 'The pin code is 482915', 'pin = 482915', 'PUK: 12345678', '{"pin": "4829"}']) expect(masked(`## Now\n${line}\n`), line).not.toMatch(/4829|1234/)
  for (const line of ['GPIO pin: 17', 'pin: 3 of 4', 'pin: 2026-12-25', 'Pinned: 4829', 'pin: 4829px', 'message pin: 158000000000000000', 'pw = panel.width * 2', 'pw: see below', 'psk: ask Sam', '"auth": "oauth"', 'auth: basic', 'mailto:sam99@example.com:25', 'node:24@sha256:12ab', '10:30@office',
    'Password — ask Sam', 'Password — "at least 8 letters, 1 number"', 'net user growth rose', 'Username / Password: required for each user']) expect(masked(`## Now\n${line}\n`), line).toBe(`## Now\n${line}\n`)
})

test('a value under its name also where the heading is underlined, a page\'s own, or two lines away, and in tables drawn by a program or parted by commas and tabs', () => {
  for (const text of ['Password\n========\n@', 'Wi-Fi password\n---\n\n@', '## Password\n\n\n@', '<h2>Password</h2>\n<p>@</p>', '<tr><th>Password</th><td>@</td></tr>', '<dt>Password</dt>\n<dd>\n  @\n</dd>',
    '+------+----------+\n| user | password |\n+------+----------+\n| kim  | mia      |\n+------+----------+\n| me   | @ |\n+------+----------+', ' user | password\n------+----------\n me   | @', '│ user │ password │\n├──────┼──────────┤\n│ me   │ @ │',
    'user,password,role\nkim,,admin\nme,@,admin', '"user";"password"\n"me";"@"', 'user\tpassword\nme\t@', 'Username / Password\nme / @'])
    for (const [before, after] of [['', ''], ['First.\n\n', '\n\nThen.\n']] as const) expect(maskSecrets(before + text.replace('@', 'hunter2x9') + after), text).toBe(before + text.replace('@', '[redacted]') + after)
  for (const text of ['Password\n========\nIt has 12 signs.', 'Password\n\nab12cd34', '<h2>Password</h2>\n<p>At least 12 signs</p>', 'token,symbol\nab12cd34ef56,ABC', 'name,key\nrow,ab12cd34', '  user, password,\n  user2, password2,', 'user,password\nand then ab12cd34', '| step | state |\n+---+---+\n| ab12cd34 | done |'])
    expect(maskSecrets(text), text).toBe(text)
})
