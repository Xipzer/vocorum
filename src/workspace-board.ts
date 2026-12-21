// One bot-owned markdown document per thread. Only authenticated channel writes can
// publish it; reading history, mirroring a message and opening a panel never publish.
import fs from 'node:fs'
import path from 'node:path'
import type { APIAttachment, APIMessage } from 'discord-api-types/v10'
import type { ChannelMessageWrite } from 'discord-digital-twin/src/server'
import { P, THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { ACTION_FAILED_MS, BLOCK_BYTES, BOARD_BYTES, BOARD_TOTAL_BYTES, BOARD_VERSIONS, LIVE_KINDS, actionCustomId, blockFiles, blockMessages, blockOf, blockText, checkBlock, fenceOf, findBlock, isBlockId, parseBlock, readBlock, readBoard, splitBoard, type ActionForm, type Block, type ChoiceRefusal, type Parsed } from './board-blocks.ts'
import { SECRET_NAME, SECRET_PATTERNS } from './discord/local.ts'
import type { Hub } from './hub.ts'

export const BOARD_FILE = 'board.panel.md'
export const BOARD_UPLOAD = 'panel:board'
const BYTES = BOARD_BYTES
const LIMIT = `Board exceeds ${BYTES / 1024} KiB`
const isBoard = (a: APIAttachment) => a.filename === BOARD_FILE
const validVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

function reject(status: number, message: string): never {
  throw Response.json({ message }, { status })
}

// --- Masking. Everything a board holds passes through mask(): its title, its text, every string
// of a block. Each pattern reads its input once (no part of one can match what another part
// of it can), so the time grows with the size of the text; tests/workspace-board-masking
// measures every shape. Kimaki keeps a copy of these rules: change them together.
const REDACTED = '[redacted]'
// A private key block, its material included (the import scanner flags only the header).
const PEM = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g
// A name, then "=", ":" or ":=", wherever a name can start: at the start of the text, after
// any character that is not part of a name (an indent, a diff mark, a list or quote marker, a
// prompt, a timestamp, a table pipe, a backtick, a quote), or after an escaped line end or tab
// in raw JSON. Not "==", "=>", "=~" or "::". An optional field's "?" may stand before the colon.
const ASSIGNED = /(?:(?<![A-Za-z0-9_])|(?<=\\[ntr]))([A-Za-z_][A-Za-z0-9_]{0,159})["'`]?\??[ \t]*(:=|[=:])(?![=>~:])[ \t]*/g
const HYPHENATED = /[A-Za-z0-9_-]/
// The name rule shared with the import scanner, in any letter case, and its short words
// (KEY, PASS, PWD, SEED) as the last or a middle word of a camelCase name: apiKey, sshKeyFile.
const SECRET_WORD = new RegExp(`^${SECRET_NAME}$`, 'i')
const SECRET_CAMEL = /[a-z0-9](?:Keys?|Pass(?:wd|wds|phrase|code)?|Pwd|Seeds?)(?![a-z])/
// The words of a name, in lower case: db_pass, dbPass and DBPass are "db" and "pass".
const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase().split('_').filter(Boolean)
// How much a name says about its value.
//   STRONG   The value is a credential whatever it looks like: a name with PASSWORD, SECRET,
//            MNEMONIC or TOKEN (not TOKENS) anywhere in it, or with the word PASSWD, PWD,
//            PASSCODE or PASSPHRASE; PASS or SEED with another word (db_pass, wallet_seed); and
//            KEY or KEYS with another word (api_key, private_key, apiKey). An unknown other word
//            errs to strong.
//   COUNTED  Bare PASS, and SEED or SEEDS bare or with a word that makes it a generator's
//            (random_seed): a credential unless the value is a number or an outcome.
//   WEAK     Often something else: bare KEY and KEYS, PRIVATE, TOKENS, and a key, a token or a
//            seed whose other words are all plainly harmless (sort_key, token_count), and key_id.
const NOT_SECRET = 0, WEAK = 1, COUNTED = 2, STRONG = 3
const CREDENTIAL = /PASSWORD|SECRET|MNEMONIC/i
const ONE_TOKEN = /TOKEN(?!S)/i
const CREDENTIAL_WORDS = new Set(['passwd', 'passwds', 'pwd', 'passcode', 'passphrase'])
const HARMLESS_KEYS = new Set(['sort', 'primary', 'foreign', 'partition', 'cache', 'public', 'index', 'group', 'row', 'map', 'lookup', 'shortcut', 'hot'])
const HARMLESS_TOKENS = new Set(['count', 'counts', 'limit', 'limits', 'usage', 'budget', 'total'])
const HARMLESS_SEEDS = new Set(['random', 'rand', 'rng', 'np', 'numpy', 'torch', 'manual', 'shuffle', 'sample', 'noise'])
function nameStrength(name: string) {
  if (!SECRET_WORD.test(name) && !SECRET_CAMEL.test(name)) return NOT_SECRET
  const parts = words(name), besides = (...own: string[]) => parts.filter(part => !own.includes(part))
  const only = (others: string[], harmless: Set<string>) => others.length > 0 && others.every(part => harmless.has(part))
  if (CREDENTIAL.test(name) || parts.some(part => CREDENTIAL_WORDS.has(part))) return STRONG
  if (ONE_TOKEN.test(name) && !(parts.includes('token') && only(besides('token'), HARMLESS_TOKENS))) return STRONG
  if (parts.includes('key') || parts.includes('keys')) {
    const others = besides('key', 'keys')
    if (others.length && !only(others, HARMLESS_KEYS) && !(others.length === 1 && others[0] === 'id')) return STRONG
  }
  let counted = false
  if (parts.includes('pass')) { if (besides('pass').length) return STRONG; counted = true }
  if (parts.includes('seed') || parts.includes('seeds')) {
    const others = besides('seed', 'seeds')
    if (others.length && !only(others, HARMLESS_SEEDS)) return STRONG
    counted = true
  }
  return counted ? COUNTED : WEAK
}
// PASS alone, or with a word that makes it a test result. After a colon such a name is a label
// far more often than a password, and nothing read colons before: there it is weak.
const PASS_OUTCOMES = new Set(['rate', 'count', 'counts', 'total', 'percent', 'pct', 'ratio'])
const passOutcome = (name: string) => { const parts = words(name); return parts.includes('pass') && parts.every(part => part === 'pass' || PASS_OUTCOMES.has(part)) }
// Of those names, the ones whose value is several words by nature: a seed phrase, a passphrase.
const PART = '[A-Z0-9_]{0,64}'
const PHRASE_WORD = new RegExp(`^(?:${PART}MNEMONIC${PART}|(?:${PART}_)?(?:PASSPHRASE|SEEDS?)(?:_${PART})?)$`, 'i')
const PHRASE_CAMEL = /[a-z0-9](?:Passphrase|Seeds?)(?![a-z])/
const phraseName = (name: string) => PHRASE_WORD.test(name) || PHRASE_CAMEL.test(name)
// A label or a table cell that is nothing but a name (an HTTP header's hyphens count as "_").
const NAME_ONLY = /^[ \t]*["'`]?([A-Za-z_][A-Za-z0-9_-]{0,159})["'`]?[ \t]*:?[ \t]*$/
const labelStrength = (label: unknown) => { const m = typeof label === 'string' && label.length <= 200 ? NAME_ONLY.exec(label) : null; return m ? nameStrength(m[1]!.replace(/-/g, '_')) : NOT_SECRET }
// The value of an assignment: in quotes up to the closing quote on the same line, or else up
// to the next space, less the punctuation that closes what it stands in.
const QUOTED: Record<string, RegExp> = { '"': /(?:[^"\\\n]|\\.)*/y, "'": /(?:[^'\\\n]|\\.)*/y, '`': /(?:[^`\\\n]|\\.)*/y }
const BARE = /[^\s]*/y
// A closing mark is part of the value when the value holds what it closes: fn(x), <token>.
const CLOSERS: Record<string, string> = { ',': '', ';': '', '|': '', ')': '(', ']': '[', '}': '{', '>': '<', '"': '"', "'": "'", '`': '`' }
// What a value can be without being a secret. A state, under any name. Text with no letter or
// digit in it ("-", "***"), under any name. A number (with separators, a date or time, a unit
// of up to three letters) or a test's outcome, under a name that is not strong.
const STATE = /^(?:true|false|yes|no|on|off|ok|null|none|nil|undefined|enabled|disabled|required|optional|unset)$/i
const OUTCOME = /^(?:pass|passed|fail|failed|skipped)$/i
const NO_TEXT = /^[^\p{L}\p{N}]+$/u
const NUMBER = /^[-+]?[$£€]?\d[\d.,_:/TZ+-]*[A-Za-z%]{0,3}$/
// A number, a state or an outcome, the last two also with the mark that ends their sentence.
// (Only short values are looked at for that.)
function count(value: string) {
  if (NUMBER.test(value)) return true
  const word = value.length <= 12 ? value.replace(/[.!?]+$/, '') : value
  return STATE.test(word) || OUTCOME.test(word)
}
// Could this value be a secret, under a name of this strength?
//   STRONG   yes, whatever it is: a number, a date, one character. Not a state, not "***".
//   COUNTED  yes, unless it is a number, a state or an outcome.
//   WEAK     only when it looks like one: twenty characters of anything; four with a digit;
//            eight with something other than letters; and eight letters when it is `literal`
//            (written in quotes or after "="), where a word is a value and not the next word
//            of a sentence.
function secretLike(value: string, strength: number, literal: boolean) {
  if (!value || NO_TEXT.test(value)) return false
  if (strength === STRONG) return !STATE.test(value)
  if (count(value)) return false
  if (strength === COUNTED) return true
  if (value.length >= 20) return true
  if (/\d/.test(value)) return value.length >= 4
  return value.length >= 8 && (literal || /[^A-Za-z]/.test(value))
}
// A line of an env file: the name starts the line (after an indent, a diff mark, "export") and
// "=" follows. Its value may hold spaces without quotes, so it is the rest of the line. Under
// a name that is not strong, a line whose value starts with a number, a state or an outcome is
// left to its first word: a count with a note after it, not a secret.
const LINE_LEAD = /(?:^|\n)[ \t]*(?:[+\-][ \t]*)?(?:export[ \t]+)?$/
// After a colon a type is not a value: `password: string`, `token?: string | undefined`,
// `secret: Optional[str]`. Only these words, in any letter case, with `?`, `!` or `[]` after them, a
// length as in varchar(255), joined by `|`, or inside one of these generics (two deep at most).
// Every repeat is bounded, so the expression is read once and is never long.
const TYPE_WORD = '(?:string|number|boolean|bool|str|int|float|bytes|any|unknown|object|buffer|text|varchar|uuid|null|undefined|none)'
const TYPE_ATOM = `${TYPE_WORD}(?:\\(\\d{1,5}\\))?(?:\\[\\]|[?!]){0,4}`
const GENERIC = '(?:Optional|Promise|Awaitable|Array|ReadonlyArray|List|Sequence|Set|Record|Dict|Map|Union|Readonly|Partial|Final)'
const SP = '[ \\t]{0,8}'
const union = (type: string) => `${type}(?:${SP}\\|${SP}${type}){0,7}`
const generic = (inner: string) => `(?:${GENERIC}[<\\[]${SP}${inner}(?:${SP},${SP}${inner}){0,7}${SP}[>\\]](?:\\[\\]|[?!]){0,4}|${TYPE_ATOM})`
const TYPE = new RegExp(union(generic(union(generic(union(TYPE_ATOM))))), 'iy')
// What may follow a type for it to be one: the end of the line, a mark that closes or separates,
// a comment, or "=" and a default (group 1), which is then judged as any assigned value.
const AFTER_TYPE = /^[ \t]{0,64}(?:(=)(?![=>~])[ \t]{0,64}|$|[\n\r,;)}\]>{#]|\/\/)/
// An Authorization header's credential (after its scheme, if it names one), a bearer token
// anywhere, and the password in a URL.
const AUTHORIZATION = /\b((?:Proxy-)?Authorization["'`]?[ \t]*[:=][ \t]*["'`]?(?:[A-Za-z][A-Za-z0-9_-]{0,19}[ \t]+)?)([^\s"'`,;|]{4,})/gi
const BEARER = /\b(Bearer[ \t]+)[A-Za-z0-9._~+/=-]{16,}/g
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,30}:\/\/[^\s:@/]{0,256}:)[^\s@/]{1,1024}(?=@)/gi

// name=value, name: value and "name": "value": the name stays, a value that could be a secret
// goes. The scan moves on from the end of each value it has judged, so nothing is read twice.
function maskAssigned(text: string) {
  let out = '', from = 0
  ASSIGNED.lastIndex = 0
  for (let m = ASSIGNED.exec(text); m; m = ASSIGNED.exec(text)) {
    // A name written with hyphens (--api-key, x-api-key) is judged with the words before it.
    let lead = m.index
    if (text[lead - 1] === '-') while (lead > 0 && m.index - lead < 64 && HYPHENATED.test(text[lead - 1]!)) lead--
    const name = lead < m.index ? text.slice(lead, m.index).replace(/-/g, '_') + m[1]! : m[1]!
    let strength = nameStrength(name) || nameStrength(m[1]!)
    if (!strength) continue
    let at = ASSIGNED.lastIndex, sep = m[2]!
    if (sep === ':') {
      TYPE.lastIndex = at
      const after = TYPE.test(text) ? AFTER_TYPE.exec(text.slice(TYPE.lastIndex, TYPE.lastIndex + 66)) : null
      // A type and nothing more: not a value. A type and a default: the default is the value.
      if (after && !after[1]) { ASSIGNED.lastIndex = TYPE.lastIndex; continue }
      if (after) { at = TYPE.lastIndex + after[0].length; sep = '=' }
    }
    if (sep === ':' && passOutcome(name)) strength = WEAK
    const quote = QUOTED[text[at] ?? '']
    const start = quote ? at + 1 : at, rest = quote ?? BARE
    // Masked already (a key shape, or text the hub kept before): leave it as it is.
    if (text.startsWith(REDACTED, start)) { ASSIGNED.lastIndex = start + REDACTED.length; continue }
    rest.lastIndex = start
    rest.exec(text)
    let end = rest.lastIndex
    if (!quote) for (let n = 0; n < 8 && end > start; n++, end--) {
      const opener = CLOSERS[text[end - 1]!]
      if (opener === undefined || (opener && text.slice(start, end - 1).includes(opener))) break
    }
    const word = text.slice(start, end)
    // Two values run to the end of their line when they are not in quotes: an env line's, and a
    // seed phrase or passphrase of two words or more, wherever its name stands.
    const phrase = strength !== WEAK && phraseName(name), envLine = sep === '=' && LINE_LEAD.test(text.slice(Math.max(0, m.index - 64), m.index))
    if (!quote && word && (strength === STRONG || !count(word)) && (phrase || envLine)) {
      // Judged on its first characters, so the line is read to its end only when it is masked to its end.
      const near = text.slice(start, start + 24), stop = near.indexOf('\n')
      if (secretLike((stop < 0 ? near : near.slice(0, stop)).trimEnd(), strength, true)) {
        const eol = stop < 0 ? text.indexOf('\n', start + 24) : start + stop
        const line = text.slice(start, eol < 0 ? text.length : eol).trimEnd()
        if (envLine || /\s/.test(line)) end = Math.max(end, start + line.length)
      }
    }
    if (secretLike(text.slice(start, end), strength, Boolean(quote) || sep !== ':')) { out += text.slice(from, start) + REDACTED; from = end }
    ASSIGNED.lastIndex = end
  }
  return from ? out + text.slice(from) : text
}

// Encoded data: a data: URL's base64, or any unbroken base64 run of 1 KB or more with a + or /
// in it (an inlined picture, a font). In a megabyte of it the key and token shapes match by
// chance, and no one reads a secret out of it, so it is not scanned. A web token's parts are
// base64url (no + or /) and are still read; PEM keys are found before this (broken into lines).
const BASE64_RUN = /(?:data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,)?[A-Za-z0-9+/]{1024,}={0,2}/g
export const encodedRuns = (text: string) => [...text.matchAll(BASE64_RUN)].filter((m) => m[0].startsWith('data:') || /[+/]/.test(m[0]))

// Where a key block stood in the text, from its first character to past its last. `blocks`,
// when given, is told of each one.
type Span = [start: number, end: number]
function mask(text: string, blocks?: Span[]) {
  if (text.length < 1024) return maskPlain(text, 0, blocks)
  let out = '', from = 0
  for (const run of encodedRuns(text)) {
    out += maskPlain(text.slice(from, run.index), from, blocks) + run[0]
    from = run.index + run[0].length
  }
  return from ? out + maskPlain(text.slice(from), from, blocks) : maskPlain(text, 0, blocks)
}

// `at` is where this part starts in the whole text.
function maskPlain(text: string, at = 0, blocks?: Span[]) {
  let safe = text.replace(PEM, (block, _label, index: number) => { blocks?.push([at + index, at + index + block.length]); return REDACTED })
  // The scanner's key and token shapes. Its NAME=value rule is for its rotate list; here the rule above decides.
  for (const [kind, regex] of Object.entries(SECRET_PATTERNS)) if (kind !== 'env_secret') safe = safe.replace(regex, REDACTED)
  safe = safe.replace(AUTHORIZATION, (all, lead: string, value: string) => (secretLike(value, WEAK, false) ? lead + REDACTED : all))
  safe = safe.replace(BEARER, `$1${REDACTED}`).replace(URL_PASSWORD, `$1${REDACTED}`)
  return maskAssigned(safe)
}

// The same masking for a line of text kept elsewhere (agent-queues.ts).
export const maskSecrets = (text: string) => mask(text)

// --- A text that grows a piece at a time (a live run's reasoning), masked as it grows and not
// from its start each time. Of the rules above only a key block reads past the end of a line:
// it hides everything up to its end line, or to the end of the text while that has not come.
// Every other rule reads inside one line, and encoded data stands on one line. So the text can
// be cut at the start of any line that is in no key block: the two parts masked apart are the
// whole masked, whatever is written after. What is before the last such cut is `kept` and never
// read again; what is after it (the line being written, or a key block from its first line on)
// is `open` and is masked whole with every piece.
// A line is never cut: what stands at its start decides whether its last word is shown (an env
// line's value, a seed phrase and a quoted value run to the end of the line), and a key shape
// has no longest length. tests/live-runs-masking compares every step with the whole masked.
export class MaskedText {
  static readonly empty = new MaskedText('', '', '', '')
  private constructor(private readonly kept: string, private readonly keptShown: string, private readonly open: string, private readonly openShown: string) {}
  get length() { return this.kept.length + this.open.length }
  get shown() { return this.keptShown + this.openShown }

  // The text with `text` in place of what it holds from `offset` on. `from` is where what is
  // shown first differs from what was shown before, and `rest` is what is shown from there on.
  write(offset: number, text: string): { text: MaskedText; from: number; rest: string } {
    // A change before the cut (the writer sends again what is already here): only then is the
    // text read from its start.
    const base = offset < this.kept.length ? new MaskedText('', '', this.kept + this.open, this.shown) : this
    const open = base.open.slice(0, offset - base.kept.length) + text
    const blocks: Span[] = []
    const shown = mask(open, blocks)
    let same = 0
    while (same < shown.length && shown.charCodeAt(same) === base.openShown.charCodeAt(same)) same++
    // The last line start that no key block reaches across. A block that ends on the line
    // where the next one begins takes the cut back to its own first line.
    let cut = open.lastIndexOf('\n') + 1
    for (let i = blocks.length - 1; i >= 0 && cut; i--) if (blocks[i]![0] < cut && cut <= blocks[i]![1]) cut = open.lastIndexOf('\n', blocks[i]![0]) + 1
    const after = cut ? mask(open.slice(cut)) : shown
    const next = cut ? new MaskedText(base.kept + open.slice(0, cut), base.keptShown + shown.slice(0, shown.length - after.length), open.slice(cut), after) : new MaskedText(base.kept, base.keptShown, open, shown)
    return { text: next, from: base.keptShown.length + same, rest: shown.slice(same) }
  }
}

// A value kept beside a name: a status item's value under a label that is a secret's name, a
// table cell in a row or a column that starts with one, a JSON field whose key is one. One
// word only, so a sentence under the label "Key" stays.
const beside = (value: unknown, strength: number) => (strength && typeof value === 'string' && !/\s/.test(value) && secretLike(value, strength, true) ? REDACTED : value)

class TooDeep extends Error {}
// Every string of a JSON value, masked; `ids` leaves a block's ids alone (they are names the
// writer and the hub look blocks up by, and a valid one holds no secret).
function maskJson(value: unknown, ids: boolean, depth = 0, inList = false): unknown {
  // Shorter than any assignment this could find ("pwd=1").
  if (typeof value === 'string') return value.length < 5 ? value : mask(value)
  if (!value || typeof value !== 'object') return value
  if (depth > 32) throw new TooDeep()
  if (Array.isArray(value)) {
    const list = value.map(x => maskJson(x, ids, depth + 1, true))
    // A row of a table: [name, value, …].
    const row = inList ? labelStrength(list[0]) : NOT_SECRET
    return row ? list.map((x, i) => (i ? beside(x, row) : x)) : list
  }
  const o = Object.fromEntries(Object.entries(value).map(([k, x]) => [k, ids && (k === 'id' || k === 'kind') ? x : beside(maskJson(x, ids, depth + 1), labelStrength(k))]))
  if ('value' in o) o['value'] = beside(o['value'], labelStrength(o['label'] ?? o['name'] ?? o['key']))
  const { columns, rows } = o as { columns?: unknown; rows?: unknown }
  if (Array.isArray(columns) && Array.isArray(rows)) {
    const secret = columns.map(labelStrength)
    if (secret.some(Boolean)) o['rows'] = rows.map(row => (Array.isArray(row) ? row.map((x, i) => beside(x, secret[i] ?? NOT_SECRET)) : row))
  }
  return o
}

// One typed block. A key block is cut from the raw text first, since it can run across several
// strings (the lines of a log). Then the JSON is read and every decoded string masked, so a
// secret written with escapes or behind a diff mark is found, and the result validated. A
// block the masking changed is marked redacted. A block that does not validate stays text:
// `raw` is its JSON with the decoded strings masked, or, when it is not JSON at all, its text
// masked as text.
function cleanBlock(kind: string, body: string): { parsed: Parsed; raw: string } {
  const cut = body.replace(PEM, REDACTED)
  const read = readBlock(kind, cut)
  try {
    if ('value' in read) {
      const masked = maskJson(read.value, true) as Record<string, unknown>
      const changed = cut !== body || JSON.stringify(masked) !== JSON.stringify(read.value)
      const parsed = checkBlock(kind, changed ? { ...masked, redacted: true } : masked)
      if ('block' in parsed) return { parsed, raw: '' }
      return { parsed, raw: JSON.stringify(maskJson(read.value, false)) }
    }
    // An unknown kind, or too large: still JSON, perhaps.
    return { parsed: read, raw: JSON.stringify(maskJson(JSON.parse(cut), false)) }
  } catch (error) {
    if (!(error instanceof TooDeep) && !(error instanceof SyntaxError)) throw error
    return { parsed: 'value' in read ? { invalid: `The ${kind} block is nested too deeply` } : read, raw: mask(cut) }
  }
}

// Typed blocks are cleaned and stored in canonical form. A block that fails stays text,
// masked. Blocks are never a reason to refuse a publish. Which of the valid ones draw (forty,
// one per id) is decided when the board is read, by readBoard, here as in every client.
function maskBlocks(markdown: string) {
  return splitBoard(markdown).map((segment) => {
    if (!segment.fence) return mask(segment.text)
    const { parsed, raw } = cleanBlock(segment.fence.kind, segment.fence.body)
    if ('block' in parsed) return blockText(parsed.block)
    return mask(segment.text.slice(0, segment.text.indexOf('\n'))) + '\n' + raw + '\n' + mask(segment.text.slice(segment.text.lastIndexOf('\n') + 1))
  }).join('\n')
}

function parse(data: Buffer) {
  if (data.length > BYTES) reject(413, LIMIT)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n/g, '\n') } catch { return reject(400, 'Board must be UTF-8') }
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) reject(400, 'Invalid board text')
  const header = /^---\n([\s\S]{1,1024}?)\n---(?:\n|$)/.exec(text)
  if (!header) reject(400, 'A board header is required')
  const fields = new Map<string, string>()
  for (const line of header[1]!.split('\n')) {
    const field = /^(panel|title|v|open|actions):[ \t]*(.+?)\s*$/.exec(line)
    if (!field || fields.has(field[1]!)) reject(400, 'Invalid board header')
    fields.set(field[1]!, field[2]!)
  }
  const v = Number(fields.get('v'))
  if (fields.get('panel') !== 'board' || !/^[1-9]\d*$/.test(fields.get('v') ?? '') || !validVersion(v)) reject(400, 'Invalid board slot or version')
  // `open: true` asks a person's desktop app to show this version once, if they are in the thread.
  if (fields.has('open') && fields.get('open') !== 'true' && fields.get('open') !== 'false') reject(400, 'Invalid board header')
  const open = fields.get('open') === 'true'
  // `actions: 2` asks for the version in the custom_id of this version's clicks.
  if (fields.has('actions') && fields.get('actions') !== '1' && fields.get('actions') !== '2') reject(400, 'Invalid board header')
  const actions: ActionForm = fields.get('actions') === '2' ? 2 : 1
  let title = fields.get('title') ?? ''
  if (title.startsWith('"')) {
    try { title = JSON.parse(title) } catch { return reject(400, 'Invalid board title') }
  } else if (title.startsWith("'")) {
    if (!title.endsWith("'")) reject(400, 'Invalid board title')
    title = title.slice(1, -1).replace(/''/g, "'")
  }
  if (typeof title !== 'string' || !title.trim() || /[\x00-\x1f\x7f]/.test(title) || Buffer.byteLength(title) > 256) reject(400, 'Invalid board title')
  const safeTitle = mask(title.trim()), markdown = maskBlocks(text.slice(header[0].length))
  // Keep a valid document exactly at the byte limit valid. Re-encode the title only
  // if redaction changed it (including a value escaped inside a quoted title).
  const prefix = safeTitle === title.trim() ? header[0] : header[0].replace(/^title:[^\n]*/m, () => `title: ${JSON.stringify(safeTitle)}`)
  return { v, title: safeTitle, markdown, open, actions, clean: prefix + markdown }
}

// Scrub the carrier itself before AttachmentStore can make it downloadable. Do not
// follow paths or URLs supplied in front matter or message metadata. The 1 MiB cap is on the
// file the producer sent (parse): what is kept can be longer, since blocks are stored with
// their defaults written out and a masked value can be shorter than "[redacted]".
export function safeBoardUpload(data: Buffer) {
  return Buffer.from(parse(data).clean)
}

type Pending = { thread: string; v: number; block: string; option: string; user: string; at: string; state: 'waiting' | 'failed' }

// A choice the hub refuses, with the reason as a code the client reads.
export class ChoiceRefused extends HttpError {
  constructor(status: number, message: string, readonly reason: ChoiceRefusal) { super(status, message) }
}

export class WorkspaceBoards {
  private pending = new Map<string, Promise<unknown>>()
  constructor(private readonly hub: Hub) {}
  private get db() { return this.hub.store.db }

  // Board files read, masked and validated as they were uploaded, by the id of the attachment
  // that keeps the result: write() takes the board from here, so a publish is parsed once.
  private uploads = new Map<string, ReturnType<typeof parse>>()
  accept(attachment: string, data: Buffer) {
    const doc = parse(data)
    this.uploads.set(attachment, doc)
    setTimeout(() => this.uploads.delete(attachment), 60_000).unref()
    return Buffer.from(doc.clean)
  }

  async init() {
    await this.db.batch([
      `CREATE TABLE IF NOT EXISTS panels(thread TEXT PRIMARY KEY,machine TEXT NOT NULL,author TEXT NOT NULL,message TEXT NOT NULL,v INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS panel_versions(thread TEXT NOT NULL,v INTEGER NOT NULL,title TEXT NOT NULL,markdown TEXT NOT NULL,updated_at TEXT NOT NULL,attachment TEXT NOT NULL UNIQUE,PRIMARY KEY(thread,v))`,
      `CREATE TABLE IF NOT EXISTS panel_seen(device TEXT NOT NULL,thread TEXT NOT NULL,v INTEGER NOT NULL,PRIMARY KEY(device,thread))`,
      // Phase 2, new tables only. Live blocks: the latest version's blocks replaced by id between
      // publishes, one row per block, gone with the next version.
      `CREATE TABLE IF NOT EXISTS panel_blocks(thread TEXT NOT NULL,v INTEGER NOT NULL,id TEXT NOT NULL,text TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(thread,id))`,
      // Versions published with open: true in their header.
      `CREATE TABLE IF NOT EXISTS panel_open(thread TEXT NOT NULL,v INTEGER NOT NULL,PRIMARY KEY(thread,v))`,
      // One choice per actions block per version: who chose which option, and when.
      `CREATE TABLE IF NOT EXISTS panel_choices(thread TEXT NOT NULL,v INTEGER NOT NULL,block TEXT NOT NULL,option TEXT NOT NULL,user TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(thread,v,block))`,
      // Versions published with `actions: 2` in their header: their clicks carry the version.
      `CREATE TABLE IF NOT EXISTS panel_actions(thread TEXT NOT NULL,v INTEGER NOT NULL,form INTEGER NOT NULL,PRIMARY KEY(thread,v))`,
    ])
  }

  // A choice waits in this process only. After a restart nobody waits for it, so every click on
  // a carrier that was not acknowledged expires: a late acknowledgement is refused (Unknown
  // interaction), as after the three seconds, and the bot does not act on a choice nobody kept.
  async expireWaiting() {
    const carriers = (await this.db.execute('SELECT message FROM panels')).rows.map(r => String(r.message))
    for (let i = 0; i < carriers.length; i += 500) {
      await this.hub.twin.prisma.interactionResponse.updateMany({ where: { messageId: { in: carriers.slice(i, i + 500) }, acknowledged: false }, data: { createdAt: new Date(0) } })
    }
  }

  // Choices sent to the bot and not yet acknowledged, or not acknowledged in time (shown for a
  // few seconds as failed), by thread, version and block. Only an acknowledged choice is stored.
  private choosing = new Map<string, Pending>()

  private serial<T>(thread: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.pending.get(thread) ?? Promise.resolve()).catch(() => {}).then(fn)
    this.pending.set(thread, next)
    return next.finally(() => { if (this.pending.get(thread) === next) this.pending.delete(thread) })
  }

  private async thread(id: string) {
    const row = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { guildId: true, type: true, archived: true, locked: true } })
    return row?.guildId && this.hub.guildIds.has(row.guildId) && THREAD_TYPES.has(row.type) ? row : null
  }

  async canRead(userId: string, thread: string) {
    return Boolean(await this.thread(thread)) && await this.hub.access.can(userId, thread, P.READ_MESSAGE_HISTORY)
  }

  // The accepted carrier among these messages: only the board message a thread's writer
  // published, never any other message that happens to hold a file of that name.
  // A carrier is not a chat message, so no count a device reads includes it. One per thread at
  // most, and only while it is a stored row of that thread (a removal clears the board after).
  async withoutCarriers<T extends { id: string; message_count?: number }>(threads: T[]): Promise<T[]> {
    const counted = threads.filter((c) => typeof c.message_count === 'number')
    if (!counted.length) return threads
    const { rows } = await this.db.execute({ sql: 'SELECT thread,message FROM panels WHERE thread IN (SELECT value FROM json_each(?))', args: [JSON.stringify(counted.map((c) => c.id))] })
    if (!rows.length) return threads
    const stored = await this.hub.twin.prisma.message.findMany({ where: { id: { in: rows.map((r) => String(r.message)) } }, select: { id: true, channelId: true } })
    const home = new Map(stored.map((m) => [m.id, m.channelId]))
    const carried = new Set(rows.filter((r) => home.get(String(r.message)) === String(r.thread)).map((r) => String(r.thread)))
    return threads.map((c) => (carried.has(c.id) && typeof c.message_count === 'number' ? { ...c, message_count: Math.max(0, c.message_count - 1) } : c))
  }

  async carriers(ids: string[]) {
    if (!ids.length) return new Set<string>()
    const { rows } = await this.db.execute({ sql: 'SELECT message FROM panels WHERE message IN (SELECT value FROM json_each(?))', args: [JSON.stringify(ids)] })
    return new Set(rows.map(r => String(r.message)))
  }

  // A carrier is recorded only after its message is written; wait for the thread's writes.
  async settled(thread: string) {
    await this.pending.get(thread)?.catch(() => {})
  }

  // A new carrier is not news: the thread keeps its last chat message, so it is neither
  // unread nor moved up the thread list. A later message moves it on as usual.
  private async unlisted(thread: string, carrier: string) {
    const prisma = this.hub.twin.prisma
    const last = await prisma.message.findFirst({ where: { channelId: thread, id: { not: carrier } }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], select: { id: true } })
    await prisma.channel.updateMany({ where: { id: thread, lastMessageId: carrier }, data: { lastMessageId: last?.id ?? null } })
  }

  // Whether a dispatched message is an accepted carrier, once its thread's board writes settle.
  async isCarrier(message: { id?: string; channel_id?: string; attachments?: Array<{ filename?: string }> }) {
    if (!message.id || !message.channel_id || !message.attachments?.some((a) => a.filename === BOARD_FILE)) return false
    await this.settled(message.channel_id)
    return (await this.carriers([message.id])).has(message.id)
  }

  async fileThread(id: string) {
    const result = await this.db.execute({ sql: 'SELECT thread FROM panel_versions WHERE attachment=?', args: [id] })
    return result.rows[0] ? String(result.rows[0].thread) : null
  }

  // Only our freshly minted carrier uploads can be reclaimed. Normal attachments
  // and files referenced by retained versions never enter this cleanup.
  private async discard(id: string) {
    if (!/^\d{1,20}$/.test(id)) return
    const result = await this.db.execute({ sql: `DELETE FROM attachments WHERE id=? AND uploaded_by=? AND filename=?
      AND NOT EXISTS (SELECT 1 FROM panel_versions WHERE attachment=?)`, args: [id, BOARD_UPLOAD, BOARD_FILE, id] })
    if (result.rowsAffected) {
      const dir = path.join(this.hub.options.paths.attachments, id)
      await fs.promises.rm(path.join(dir, BOARD_FILE), { force: true })
      await fs.promises.rmdir(dir).catch(() => {})
    }
  }

  // File names per stored version, by its carrier file's id (one per version, never reused).
  private named = new Map<string, string[]>()
  private namesIn(key: string, markdown: string) {
    let names = this.named.get(key)
    if (!names) {
      names = [...new Set(readBoard(markdown).flatMap(part => { const block = blockOf(part); return block ? blockFiles(block) : [] }))]
      if (this.named.size >= 2000) this.named.clear()
      this.named.set(key, names)
    }
    return names
  }

  // The board author's messages with files in a thread, newest first, apart from the carrier:
  // one read, whatever the board names. More than a session posts; older ones are not looked at.
  private authorFiles(thread: string, author: string, carrier: string) {
    return this.hub.twin.prisma.message.findMany({ where: { channelId: thread, authorId: author, id: { not: carrier }, attachments: { not: '[]' } }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], select: { attachments: true }, take: 2000 })
  }

  // The files a board's blocks name, resolved here and not by each reader from the messages it
  // happens to have loaded: for each name the newest attachment of that name on a message in
  // the thread by the board's own bot user, uploaded through the bot API. A file of the same
  // name from anyone else (a person, another bot, a copied message) is never used; no match is
  // no file. Two queries however many names there are: the messages, and which files are the bot's.
  private async files(thread: string, author: string, carrier: string, names: string[]) {
    const out: Record<string, APIAttachment> = {}, wanted = new Set(names), candidates = new Map<string, APIAttachment[]>()
    if (!wanted.size) return out
    for (const row of await this.authorFiles(thread, author, carrier)) {
      let list: unknown
      try { list = JSON.parse(row.attachments) } catch { continue }
      for (const a of Array.isArray(list) ? list as APIAttachment[] : []) {
        if (a && typeof a.filename === 'string' && wanted.has(a.filename) && /^\d{1,20}$/.test(String(a.id))) candidates.set(a.filename, [...(candidates.get(a.filename) ?? []), a])
      }
    }
    const ids = [...candidates.values()].flat().map(a => String(a.id))
    if (!ids.length) return out
    const own = new Set((await this.db.execute({ sql: "SELECT id FROM attachments WHERE uploaded_by='bot' AND id IN (SELECT value FROM json_each(?))", args: [JSON.stringify(ids)] })).rows.map(r => String(r.id)))
    for (const [name, list] of candidates) {
      const newest = list.find(a => own.has(String(a.id)))
      if (newest) out[name] = newest
    }
    return out
  }

  async read(thread: string, device: string) {
    const [head, versions, seen, live, open, choices, forms] = await this.db.batch([
      { sql: 'SELECT thread AS thread_id,message AS message_id,machine,author,v FROM panels WHERE thread=?', args: [thread] },
      { sql: 'SELECT v,title,markdown,updated_at,attachment FROM panel_versions WHERE thread=? ORDER BY v', args: [thread] },
      { sql: 'SELECT v FROM panel_seen WHERE device=? AND thread=?', args: [device, thread] },
      { sql: 'SELECT b.id,b.text,b.updated_at FROM panel_blocks b JOIN panels p ON p.thread=b.thread AND p.v=b.v WHERE b.thread=?', args: [thread] },
      { sql: 'SELECT v FROM panel_open WHERE thread=?', args: [thread] },
      { sql: 'SELECT v,block,option,user AS user_id,at FROM panel_choices WHERE thread=? ORDER BY v,block', args: [thread] },
      { sql: 'SELECT v FROM panel_actions WHERE thread=? AND form=2', args: [thread] },
    ], 'read')
    const row = head!.rows[0]
    if (!row) return { board: null, seen_version: null }
    const opened = new Set(open!.rows.map(r => Number(r.v))), versioned = new Set(forms!.rows.map(r => Number(r.v)))
    const { v, author, ...board } = row
    const blocks = live!.rows.flatMap(r => { const fence = fenceOf(String(r.text)), parsed = fence && parseBlock(fence.kind, fence.body); return parsed && 'block' in parsed ? [parsed.block] : [] })
    const names = [...blocks.flatMap(blockFiles), ...[...versions!.rows].reverse().flatMap(r => this.namesIn(String(r.attachment), String(r.markdown)))]
    // The messages a requests block names, by the latest version and its live blocks.
    const latest = versions!.rows.at(-1)
    const named = [...new Set([...blocks, ...(latest ? readBoard(String(latest.markdown)).flatMap(part => { const block = blockOf(part); return block ? [block] : [] }) : [])].flatMap(blockMessages))]
    return {
      board: {
        ...board,
        // The thread attachments the blocks name, by file name; a name with no entry has no file.
        files: await this.files(thread, String(author), String(row.message_id), names),
        // Of those, the ids of messages in this thread; a link to any other is not shown.
        messages: named.length ? (await this.hub.twin.prisma.message.findMany({ where: { channelId: thread, id: { in: named.slice(0, 500) } }, select: { id: true } })).map(m => m.id) : [],
        versions: versions!.rows.map(({ attachment: _, ...r }): Record<string, unknown> => {
          const waiting = [...this.choosing.values()].filter(p => p.thread === thread && p.v === Number(r.v)).map(p => ({ block: p.block, option: p.option, user_id: p.user, at: p.at, state: p.state }))
          return { ...r, ...(opened.has(Number(r.v)) && { open: true }), ...(versioned.has(Number(r.v)) && { actions: 2 }), choices: choices!.rows.filter(c => Number(c.v) === Number(r.v)).map(({ v: _, ...c }) => c), ...(waiting.length && { pending: waiting }) }
        }),
        // Blocks of the latest version replaced since it was published, by block id, and when each
        // was: a reader keeps the newer of this and a PANEL_BLOCK it already has.
        live: { v: Number(v), blocks: Object.fromEntries(live!.rows.map(r => [String(r.id), String(r.text)])), updated_at: Object.fromEntries(live!.rows.map(r => [String(r.id), String(r.updated_at)])) },
      },
      seen_version: seen!.rows[0]?.v ?? null,
    }
  }

  async seen(thread: string, device: string, value: unknown) {
    if (!validVersion(value)) throw new HttpError(400, 'v must be a positive integer')
    const result = await this.db.execute({
      sql: `INSERT INTO panel_seen(device,thread,v) SELECT ?,thread,v FROM panel_versions WHERE thread=? AND v=?
            ON CONFLICT(device,thread) DO UPDATE SET v=max(panel_seen.v,excluded.v)`, args: [device, thread, value],
    })
    if (!result.rowsAffected) throw new HttpError(409, 'Refresh the board version')
  }

  private changed(thread: string, v: number, open = false) {
    const d = { thread_id: thread, slot: 'board', v, ...(open && { open: true }) }
    this.hub.events.send('PANEL_UPDATE', d, { channelId: thread, shape: async user => await this.canRead(user, thread) ? d : null })
  }

  private async clear(thread: string) {
    const old = await this.db.execute({ sql: 'SELECT attachment FROM panel_versions WHERE thread=?', args: [thread] })
    const carrier = (await this.db.execute({ sql: 'SELECT message FROM panels WHERE thread=?', args: [thread] })).rows[0]
    await this.db.batch(['panels', 'panel_versions', 'panel_seen', 'panel_blocks', 'panel_open', 'panel_choices', 'panel_actions'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [thread] })))
    if (carrier) await this.carrierChanged(thread, String(carrier.message))
    for (const r of old.rows) await this.discard(String(r.attachment))
  }

  // Every path that makes or unmakes a carrier calls this after the panels row changes. While the
  // message is a stored row of a live thread, the count devices read changes with it
  // (withoutCarriers), so the thread gets a new revision and a THREAD_COUNT. A carrier that went
  // with its row or its thread was counted by that removal.
  private async carrierChanged(thread: string, message: string) {
    const prisma = this.hub.twin.prisma
    const [channel, row] = await Promise.all([prisma.channel.findUnique({ where: { id: thread }, select: { id: true } }), prisma.message.findFirst({ where: { id: message, channelId: thread }, select: { id: true } })])
    if (channel && row) this.hub.events.countChanged(thread)
  }

  async removeCarrier(machine: string | undefined, m: Pick<ChannelMessageWrite, 'authorId' | 'channelId' | 'messageId'>, remove: () => Promise<Response>) {
    return this.serial(m.channelId, async () => {
      const { rows } = await this.db.execute({ sql: 'SELECT machine,author,v FROM panels WHERE thread=? AND message=?', args: [m.channelId, m.messageId] })
      const head = rows[0]
      if (!head) return remove()
      const thread = await this.thread(m.channelId)
      if (!machine || machine !== head.machine || m.authorId !== head.author || !thread || thread.locked || thread.archived) reject(403, 'Board is not writable by this bot')
      const result = await remove()
      await this.clear(m.channelId)
      this.changed(m.channelId, Number(head.v))
      return result
    })
  }

  // The machine that writes the board this message carries, or null when it carries none.
  async writerOf(message: string) {
    const { rows } = await this.db.execute({ sql: 'SELECT machine FROM panels WHERE message=?', args: [message] })
    return rows[0] ? String(rows[0].machine) : null
  }

  // An interaction's callback or webhook edits or deletes a message. A carrier takes that only
  // from an interaction delivered to its writer alone (`machines`: who received it; null when
  // that is everyone or no longer known), under the rule of the channel routes. Who received
  // an interaction is kept in memory, so after a hub restart an older token is refused here
  // too, the writer's included: it edits or deletes the carrier on the channel routes.
  // An interaction edit changes a message's text and components, never its files, so a
  // board's content has one way in: write().
  async viaInteraction<T>(machines: Array<string | undefined> | null, m: { channelId: string; messageId: string; edit: boolean }, write: () => Promise<T>): Promise<T> {
    return this.serial(m.channelId, async () => {
      const { rows } = await this.db.execute({ sql: 'SELECT machine,v FROM panels WHERE thread=? AND message=?', args: [m.channelId, m.messageId] })
      const head = rows[0]
      if (!head) return write()
      const thread = await this.thread(m.channelId)
      if (!machines?.length || machines.some(machine => machine !== head.machine) || !thread || thread.locked || thread.archived) reject(403, 'Board is not writable by this bot')
      const result = await write()
      if (!m.edit) { await this.clear(m.channelId); this.changed(m.channelId, Number(head.v)) }
      return result
    })
  }

  async removed(thread: string, message?: string) {
    await this.serial(thread, async () => {
      if (!message) return this.clear(thread)
      const { rows } = await this.db.execute({ sql: 'SELECT v,message FROM panels WHERE thread=?', args: [thread] })
      if (!rows[0]) return
      // The carrier went: so does the board. Another message went: a file it held may be one the board names.
      if (rows[0].message === message) await this.clear(thread)
      this.changed(thread, Number(rows[0].v))
    })
  }

  private async filesChanged(thread: string, author: string) {
    const { rows } = await this.db.execute({ sql: 'SELECT v FROM panels WHERE thread=? AND author=?', args: [thread, author] })
    if (rows[0]) this.changed(thread, Number(rows[0].v))
  }

  // The writer is the registered machine AND its bot user: the first accepted board
  // fixes both. Bots can share one visible user, so the user alone is not proof.
  // Any other message passes straight through.
  // The twin has already checked the bot's credential and that the thread is in one of its
  // machine's servers, which is all a bot needs to post there. A board asks for nothing more:
  // people read it by their own rights (canRead).
  // What a board write needs before its file matters: a registered machine, an open thread of
  // the hub, and no other writer. Returns the machine and the thread's board, if it has one.
  private async writable(machine: string | undefined, id: string, author: string) {
    if (!machine) reject(403, 'Registered thread bot required')
    const thread = await this.thread(id)
    if (!thread) reject(403, 'Boards belong to threads')
    if (thread.archived || thread.locked) reject(403, 'Thread is closed')
    const head = (await this.db.execute({ sql: 'SELECT * FROM panels WHERE thread=?', args: [id] })).rows[0]
    if (head && (head.machine !== machine || head.author !== author)) reject(403, 'Board belongs to another bot')
    return { machine, head }
  }

  // The same refusals when a board file arrives, before it is read and masked. write() makes
  // them again in the thread's turn, which is the check that counts.
  async refuse(machine: string | undefined, to: Pick<ChannelMessageWrite, 'authorId' | 'channelId'>) {
    await this.settled(to.channelId)
    await this.writable(machine, to.channelId, to.authorId)
  }

  async write(machine: string | undefined, m: ChannelMessageWrite, write: () => Promise<APIMessage>): Promise<APIMessage> {
    const board = m.uploaded.filter(isBoard), carrier = m.previous.some(isBoard) || board.length !== 0
    if (!carrier) {
      const msg = await write()
      // A file the board may name arrived or went: readers resolve the names again.
      if (m.uploaded.length || m.previous.length !== m.attachments.length) void this.filesChanged(m.channelId, m.authorId)
      return msg
    }
    const id = m.channelId, author = m.authorId
    return this.serial(id, async () => {
      const { machine: writer, head } = await this.writable(machine, id, author)
      if (head && m.edit && head.message !== m.messageId) reject(409, 'Edit the existing board message')
      if (m.attachments.filter(isBoard).length > 1) reject(400, 'Use one board attachment')
      if (!board.length) {
        const msg = await write()
        // The carrier stays as a chat message, so it joins its thread's count again.
        if (head && !m.attachments.some(isBoard)) { await this.clear(id); this.changed(id, Number(head.v)) }
        return msg
      }
      const upload = board[0]!
      // readMessageBody supplies freshly minted IDs only for actual multipart bytes, and only
      // accept() files a board under one.
      const row = /^\d{1,20}$/.test(upload.id) && await this.hub.store.getAttachment(upload.id)
      const doc = this.uploads.get(upload.id)
      if (!row || !doc || row.uploadedBy !== BOARD_UPLOAD || row.filename !== BOARD_FILE) reject(400, 'A local board attachment is required')
      if (head && doc.v <= Number(head.v)) {
        const prev = (await this.db.execute({ sql: `SELECT title,markdown,EXISTS(SELECT 1 FROM panel_open o WHERE o.thread=p.thread AND o.v=p.v) AS open,
          EXISTS(SELECT 1 FROM panel_actions a WHERE a.thread=p.thread AND a.v=p.v AND a.form=2) AS versioned FROM panel_versions p WHERE thread=? AND v=?`, args: [id, doc.v] })).rows[0]
        if (doc.v !== Number(head.v) || prev?.title !== doc.title || prev?.markdown !== doc.markdown || Boolean(prev?.open) !== doc.open || Boolean(prev?.versioned) !== (doc.actions === 2)) reject(409, 'Stale or conflicting board version')
        // A retry is a receipt for the existing carrier, not another edit or event.
        const existing = await this.hub.twin.prisma.message.findUnique({ where: { id: String(head.message) }, include: { channel: true } })
        const user = existing && await this.hub.twin.prisma.user.findUnique({ where: { id: author } })
        if (!existing || !user) reject(409, 'Board carrier no longer exists')
        const { messageToAPI } = await import('discord-digital-twin/src/serializers')
        return messageToAPI(existing, user, existing.channel.guildId ?? undefined)
      }
      if (head && !m.edit) reject(409, 'Edit the existing board message')
      // Keep the newest versions that fit both the count and the thread's byte budget.
      const kept = (await this.db.execute({ sql: 'SELECT v,attachment,length(CAST(title AS BLOB))+length(CAST(markdown AS BLOB)) AS bytes FROM panel_versions WHERE thread=? ORDER BY v DESC', args: [id] })).rows
      let total = Buffer.byteLength(doc.title) + Buffer.byteLength(doc.markdown), n = 1
      const stale = kept.filter(r => { total += Number(r.bytes); return ++n > BOARD_VERSIONS || total > BOARD_TOTAL_BYTES })
      const msg = await write()
      const updated = new Date(msg.edited_timestamp ?? msg.timestamp).toISOString()
      await this.db.batch([
        // A first board starts clean, even after a release that did not know these tables cleared one.
        ...(head ? [] : ['panel_open', 'panel_choices', 'panel_actions'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [id] }))),
        { sql: 'INSERT INTO panels VALUES(?,?,?,?,?) ON CONFLICT(thread) DO UPDATE SET v=excluded.v', args: [id, writer, author, m.messageId, doc.v] },
        { sql: 'INSERT INTO panel_versions VALUES(?,?,?,?,?,?)', args: [id, doc.v, doc.title, doc.markdown, updated, upload.id] },
        ...stale.flatMap(r => ['panel_versions', 'panel_open', 'panel_choices', 'panel_actions'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=? AND v=?`, args: [id, Number(r.v)] }))),
        // A new version carries the writer's latest blocks: live replacements of the last one go.
        { sql: 'DELETE FROM panel_blocks WHERE thread=?', args: [id] },
        ...(doc.open ? [{ sql: 'INSERT OR IGNORE INTO panel_open VALUES(?,?)', args: [id, doc.v] }] : []),
        ...(doc.actions === 2 ? [{ sql: 'INSERT OR REPLACE INTO panel_actions VALUES(?,?,2)', args: [id, doc.v] }] : []),
      ])
      // Also a message edited into a carrier: hidden either way, so the thread keeps its last chat message.
      await this.unlisted(id, msg.id)
      if (!head) await this.carrierChanged(id, m.messageId)
      this.changed(id, doc.v, doc.open)
      for (const r of stale) await this.discard(String(r.attachment))
      return msg
    }).finally(async () => { for (const upload of board) { this.uploads.delete(upload.id); await this.discard(upload.id) } })
  }

  // PUT /api/v10/channels/{thread}/board/blocks/{id}: the writer replaces one live block of the
  // latest version. Validated, masked and capped as a publish; kept beside the version (never a
  // new version), sent to readers, and never to Discord or the carrier.
  async updateBlock(machine: string | undefined, authorId: string, thread: string, id: string, read: (limit: number) => Promise<Buffer>) {
    if (!isBlockId(id)) reject(404, 'Unknown block')
    const head = (await this.db.execute({ sql: 'SELECT * FROM panels WHERE thread=?', args: [thread] })).rows[0]
    if (!head) reject(404, 'This thread has no board')
    if (!machine || head.machine !== machine || head.author !== authorId) reject(403, 'Board belongs to another bot')
    const channel = await this.thread(thread)
    if (!channel || channel.archived || channel.locked) reject(403, 'Thread is closed')
    let sent: unknown
    try { sent = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read(BLOCK_BYTES + 1024))) } catch (error) { if (error instanceof Response) throw error; reject(400, 'Body must be JSON') }
    const { v, block } = (sent && typeof sent === 'object' ? sent : {}) as { v?: unknown; block?: unknown }
    if (!validVersion(v)) reject(400, 'v must be a positive integer')
    if (!block || typeof block !== 'object' || Array.isArray(block)) reject(400, 'block must be an object')
    const { kind, ...rest } = block as Record<string, unknown>
    if (typeof kind !== 'string') reject(400, 'block.kind is required')
    if (rest['id'] !== id) reject(400, 'block.id must match the path')
    const body = JSON.stringify(rest)
    if (Buffer.byteLength(body) > BLOCK_BYTES) reject(413, `Block exceeds ${BLOCK_BYTES / 1024} KiB`)
    return this.serial(thread, async () => {
      const latest = (await this.db.execute({ sql: 'SELECT p.v,v.title,v.markdown FROM panels p JOIN panel_versions v ON v.thread=p.thread AND v.v=p.v WHERE p.thread=?', args: [thread] })).rows[0]
      if (!latest || Number(latest.v) !== v) reject(409, `Board is at v${latest?.v ?? 0}; publish or update that version`)
      const parts = readBoard(String(latest.markdown)), stored = parts.map(blockOf).find(b => b?.id === id)
      if (!stored) reject(404, 'Unknown block')
      // The kind is fixed by the published version; changing it takes a publish.
      if (stored.kind !== kind) reject(409, `Block ${id} is a ${stored.kind} block; publish the board to change its kind`)
      if (!LIVE_KINDS.has(stored.kind)) reject(400, `Only ${[...LIVE_KINDS].join(', ')} blocks update live`)
      const { parsed } = cleanBlock(kind, body)
      if (!('block' in parsed)) reject(400, parsed.invalid)
      const text = blockText(parsed.block)
      const rows = (await this.db.execute({ sql: 'SELECT id,text,updated_at FROM panel_blocks WHERE thread=? AND v=?', args: [thread, v] })).rows
      const live = Object.fromEntries(rows.map(r => [String(r.id), String(r.text)]))
      live[id] = text
      // A live block never grows the board's text past 1 MiB as it is kept. A version already
      // longer than that as kept (defaults written out) may change its live blocks, not grow.
      const size = (list: Record<string, string>) => parts.reduce((n, part) => {
        const published = blockOf(part), replaced = published?.id !== undefined ? list[published.id] : undefined
        return n + 1 + Buffer.byteLength(replaced !== undefined && fenceOf(replaced)?.kind === published?.kind ? replaced : part.text)
      }, -1)
      const grown = size(live)
      if (grown > BYTES && grown > size({})) reject(413, LIMIT)
      // Later than every live block of this version, so readers can order what reaches them.
      const at = new Date(Math.max(Date.now(), ...rows.map(r => Date.parse(String(r.updated_at)) + 1))).toISOString()
      await this.db.execute({ sql: 'INSERT INTO panel_blocks VALUES(?,?,?,?,?) ON CONFLICT(thread,id) DO UPDATE SET v=excluded.v,text=excluded.text,updated_at=excluded.updated_at', args: [thread, v, id, text, at] })
      const d = { thread_id: thread, slot: 'board', v, id, text, updated_at: at }
      this.hub.events.send('PANEL_BLOCK', d, { channelId: thread, shape: async user => await this.canRead(user, thread) ? d : null })
      return { v, id, updated_at: at, ...(parsed.block.redacted && { redacted: true }) }
    })
  }

  // A person chose an option of an actions block: only the latest version's block and option,
  // and only while no choice on that block stands or waits. `dispatch` sends the click to the
  // bot in the thread's own turn, so no publish lands between the version check and the click.
  // The choice then waits until the bot acknowledges it (settle(true)), which stores it; without
  // that (settle(false)) it is released and shown as failed for a few seconds, and anyone may
  // choose again.
  async choose<T>(userId: string, thread: string, body: { v?: unknown; block?: unknown; option?: unknown }, dispatch: (carrier: string, customId: string) => Promise<T>) {
    if (!validVersion(body.v)) throw new HttpError(400, 'v must be a positive integer')
    if (typeof body.block !== 'string' || typeof body.option !== 'string') throw new HttpError(400, 'block and option are required')
    const { block, option } = body as { block: string; option: string }
    return this.serial(thread, async () => {
      const latest = (await this.db.execute({ sql: `SELECT p.v,p.message,v.markdown,EXISTS(SELECT 1 FROM panel_actions a WHERE a.thread=p.thread AND a.v=p.v AND a.form=2) AS versioned
        FROM panels p JOIN panel_versions v ON v.thread=p.thread AND v.v=p.v WHERE p.thread=?`, args: [thread] })).rows[0]
      if (!latest) throw new ChoiceRefused(404, 'This thread has no board', 'unknown')
      if (Number(latest.v) !== body.v) throw new ChoiceRefused(409, 'The board has a newer version', 'stale')
      const found: Block | null = findBlock(String(latest.markdown), block)
      if (!found || found.kind !== 'actions' || !found.options.some(o => o.id === option)) throw new ChoiceRefused(404, 'No such option on this board', 'unknown')
      const v = Number(latest.v), key = `${thread}\0${v}\0${block}`
      if ((await this.db.execute({ sql: 'SELECT 1 FROM panel_choices WHERE thread=? AND v=? AND block=?', args: [thread, v, block] })).rows.length) throw new ChoiceRefused(409, 'Already chosen', 'chosen')
      if (this.choosing.get(key)?.state === 'waiting') throw new ChoiceRefused(409, 'Waiting for the agent', 'waiting')
      const mine: Pending = { thread, v, block, option, user: userId, at: new Date().toISOString(), state: 'waiting' }
      const customId = actionCustomId(block, option, latest.versioned ? v : undefined)
      this.choosing.set(key, mine)
      let sent: T
      try { sent = await dispatch(String(latest.message), customId) } catch (error) { if (this.choosing.get(key) === mine) this.choosing.delete(key); throw error }
      this.changed(thread, v)
      const settle = (acknowledged: boolean) => this.serial(thread, async () => {
        if (this.choosing.get(key) !== mine) return
        if (acknowledged) {
          this.choosing.delete(key)
          // Gone with its version (a clear or an eviction) while it waited: nothing to keep.
          const kept = await this.db.execute({ sql: 'INSERT OR IGNORE INTO panel_choices SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM panel_versions WHERE thread=? AND v=?)', args: [thread, v, block, option, userId, mine.at, thread, v] })
          if (!kept.rowsAffected) return this.changed(thread, v)
        } else {
          mine.state = 'failed'
          setTimeout(() => { if (this.choosing.get(key) === mine) { this.choosing.delete(key); this.changed(thread, v) } }, ACTION_FAILED_MS).unref()
        }
        this.changed(thread, v)
      })
      return { v, customId, at: mine.at, sent, settle }
    })
  }

}
