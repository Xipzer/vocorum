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
const SLOW_MS = 100, BELOW_LIMITS = 64 * 1024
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
  // One that takes long by itself needs no eight in a row to be timed.
  const slow = timed(() => work(small)) > SLOW_MS, times = slow ? 1 : 8
  let eighths = Infinity, whole = Infinity
  const until = performance.now() + 30_000
  for (let i = 0; i < 3 || (whole >= eighths * NEAR_LINEAR && performance.now() < until); i++) {
    eighths = Math.min(eighths, timed(() => { for (let k = 0; k < times; k++) work(small) }) * (8 / times))
    whole = Math.min(whole, timed(() => work(big)))
  }
  // Its cost can be one that a limit ends (the names in one line, mask-secrets.ts), below both of these sizes: there it has
  // to grow with the size too.
  const below: number = slow && large > BELOW_LIMITS ? growth(work, shape, BELOW_LIMITS) : 0
  return Math.max(whole / eighths, below)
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

// Neighbours are alike, and so are the slow ones: a round takes every seventh.
const spread = Array.from({ length: 7 }, (_, from) => Object.entries(hostile).filter((_, i) => i % 7 === from)).flat()
test.each(inTurn(spread, 32))('masking time grows with the size of the board, not its square: %s', (_, shape) => {
  expect(growth((text) => void masked(text), shape, TEXT_BYTES)).toBeLessThan(NEAR_LINEAR)
}, 600_000)

// A log has no cap of its own: one line of four megabytes, without a line end in it.
test.each(inTurn([['escaped names whose string never ends', '//\\"token\\": \\"'], ['fields of JSON', '{"token":"abc12345","n":1},'], ['names with values', 'password=a1b2c3d4 '], ['flags', '--token '], ['names in a sentence', 'password is '], ['encoded data', 'QUJD+/']], 2))('one line of four megabytes is masked in bounded time: %s', (_, unit) => {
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
