// Code by ~Xipzer
import { MessageType } from 'discord-api-types/v10'
import { getMessageVisibleText } from 'discord-digital-twin/src'
import { compareSnowflakes, snowflakeDate } from 'discord-digital-twin/src/snowflake'
import type { InStatement, InValue } from './sqlite.ts'
import type { Hub } from './hub.ts'
import { mediaType } from './media-type.ts'
import { MENTIONS_AGAIN, MENTIONS_AT_MOST } from './mention-limit.ts'
import { callOf } from './dm-calls.ts'
import { componentText } from './message-words.ts'
import { asIndexed, asTyped, closeWritten, OTHER_GLOB, WORDS } from './letters.ts'
import { isVoice } from './mirror-voice.ts'
import { linesOfToday } from './old-lines.ts'
import { apostrophes } from './apostrophes.ts'
import { displayText } from './hidden-words.ts'
import { dropLineMarks } from './plain-marks.ts'
import { counts as raises, mutedNow, named } from './red-number.ts'
import { listedFiles, spoilerFile, type FileMark } from './spoiler-files.ts'
import { instantAt } from './schedule-contract.ts'
import { SPOILER_WORD, coverBoxes, hideSpoilers } from './spoiler-text.ts'
import { modelWords } from './thread-model.ts'
import { wholeAddress } from './whole-address.ts'
import { withoutLines } from './writers.ts'
import { nearWords } from './near-words.ts'
import { found } from './finder.ts'

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS message_index (
    id INTEGER PRIMARY KEY,
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    bot INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    has_file INTEGER NOT NULL,
    has_image INTEGER NOT NULL,
    has_video INTEGER NOT NULL,
    has_voice INTEGER NOT NULL,
    has_link INTEGER NOT NULL,
    pinned INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS message_index_channel ON message_index (channel_id, ts)',

  'CREATE INDEX IF NOT EXISTS message_index_attached ON message_index (ts) WHERE has_image = 1 OR has_video = 1 OR has_file = 1 OR has_voice = 1',
  'CREATE INDEX IF NOT EXISTS message_index_linked ON message_index (ts) WHERE has_link = 1',
  'CREATE INDEX IF NOT EXISTS message_index_pinned ON message_index (ts) WHERE pinned = 1',
  `CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(body, content='', contentless_delete=1, tokenize = 'unicode61 remove_diacritics 2')`,

  "CREATE VIRTUAL TABLE IF NOT EXISTS message_terms USING fts5vocab(message_fts, 'row')",

  `CREATE TABLE IF NOT EXISTS message_mentions (message_id TEXT NOT NULL, user_id TEXT NOT NULL, ts INTEGER NOT NULL, channel_id TEXT NOT NULL, PRIMARY KEY (message_id, user_id))`,
  'CREATE INDEX IF NOT EXISTS message_mentions_user ON message_mentions (user_id, ts)',
]

const INDEX_VERSION = '6'

const NOT_CARRIER = 'message_id NOT IN (SELECT message FROM panels)'

const DISMISSALS = 'CREATE TABLE IF NOT EXISTS mention_dismissals (user_id TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, message_id)) WITHOUT ROWID'

const DIRECT_AT_MOST = 1000
const NOT_DISMISSED = 'NOT EXISTS (SELECT 1 FROM mention_dismissals d WHERE d.user_id = message_mentions.user_id AND d.message_id = message_mentions.message_id)'

export const INDEX_TABLES = ['message_terms', 'message_index', 'message_fts', 'message_mentions', 'search_meta']
const META = `CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`

const WAITS = 'hub_search_waits'
const waits = (row: 'NEW' | 'OLD') => `INSERT INTO ${WAITS} (message_id, n) VALUES (${row}."id", 1) ON CONFLICT(message_id) DO UPDATE SET n = n + 1`
const WAITS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${WAITS} (message_id TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TRIGGER IF NOT EXISTS ${WAITS}_insert AFTER INSERT ON "Message" BEGIN ${waits('NEW')}; END`,
  `CREATE TRIGGER IF NOT EXISTS ${WAITS}_update AFTER UPDATE OF ${['content', 'components', 'embeds', 'attachments', 'pinned', 'flags', 'mentions', 'mentionRoles', 'mentionEveryone'].map((name) => `"${name}"`).join(', ')} ON "Message" BEGIN ${waits('NEW')}; END`,
  `CREATE TRIGGER IF NOT EXISTS ${WAITS}_delete AFTER DELETE ON "Message" BEGIN ${waits('OLD')}; END`,
]
const TOTAL_CAP = 5000

const NEAR_WORDS = 6
const NEAR_READS = 5000
const MANY_CHATS = 100

const HAS: Record<string, string> = {
  file: 'i.has_file = 1',
  image: 'i.has_image = 1',
  video: 'i.has_video = 1',
  media: '(i.has_image = 1 OR i.has_video = 1)',
  attachment: '(i.has_image = 1 OR i.has_video = 1 OR i.has_file = 1 OR i.has_voice = 1)',
  link: 'i.has_link = 1',
  pin: 'i.pinned = 1',
  pinned: 'i.pinned = 1',
}

const BOUND_CAP = 20_000

const FEW = 5000

const WRITE_AFTER_MS = 1000
const FRESH_MS = 10_000

const PAGE = 500

export const SEARCH_MEDIA_FEATURE = 'search-media'

type Row = {
  id: string
  channelId: string
  authorId: string
  content: string
  components: string
  embeds: string
  attachments: string
  timestamp: Date
  pinned: boolean
  type: number
  flags: number

  mentions?: string

  mentionEveryone?: boolean

  mentionRoles?: string
}

export type SearchQuery = {
  text: string[]

  ways?: string[][]
  phrases: string[]
  from: string[]
  in: string[]
  has: string[]
  mentionsMe: boolean
  author?: 'bot' | 'user'
  before: number | null
  after: number | null
}

const DAY = 86_400_000

export function parseQuery(input: string, zone?: string | null): SearchQuery {
  const starts = (day: number) => (zone ? instantAt(day, zone) : day)
  const query: SearchQuery = { text: [], phrases: [], from: [], in: [], has: [], mentionsMe: false, before: null, after: null }
  const tokens = input.match(/(\w+:"[^"]*"|\w+:\S+|"[^"]*"|\S+)/g) ?? []
  for (const token of tokens) {
    const author = /^author:(bot|user)$/i.exec(token)
    if (author) {
      query.author = author[1]!.toLowerCase() === 'bot' ? 'bot' : 'user'
      continue
    }
    const filter = /^(from|in|has|mentions|before|after|during):(.+)$/i.exec(token)
    if (filter) {
      const key = filter[1]!.toLowerCase()
      const value = filter[2]!.replace(/^"|"$/g, '')
      const day = Date.parse(`${value}T00:00:00Z`)
      if (key === 'from') query.from.push(value.replace(/^@/, '').toLowerCase())
      else if (key === 'in') query.in.push(value.replace(/^#/, '').toLowerCase())
      else if (key === 'has') query.has.push(value.toLowerCase())
      else if (key === 'mentions') query.mentionsMe ||= ['me', '@me'].includes(value.toLowerCase())

      else if (Math.abs(day) < 8.6e15) {
        if (key === 'before') query.before = starts(day)
        if (key === 'after') query.after = starts(day + DAY)
        if (key === 'during') {
          query.after = starts(day)
          query.before = starts(day + DAY)
        }
      }
      continue
    }
    if (token.startsWith('"') && token.endsWith('"') && token.length > 2) query.phrases.push(token.slice(1, -1))
    else query.text.push(token)
  }
  return query
}

export function ftsExpression(query: SearchQuery): string | null {
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`
  const plain = (word: string) => asIndexed(word).replace(/[^\p{L}\p{N}\p{Co}_-]+/gu, ' ').trim()
  const words = (query.ways ?? query.text.map((word) => [word])).map((ways) => ways.map(plain).filter((w) => /[\p{L}\p{N}]/u.test(w))).filter((ways) => ways.length)
  const either = (ways: string[]) => ways.map((word) => `${quote(word)}*`).join(' OR ')
  const parts = [...words.map((ways) => (ways.length > 1 ? `(${either(ways)})` : either(ways))), ...query.phrases.filter((p) => p.trim()).map((p) => quote(asIndexed(p)))]
  return parts.length ? parts.join(' AND ') : null
}

function listedMentions(raw: string | undefined): string[] {
  try {
    return (JSON.parse(raw ?? '[]') as Array<{ id?: unknown } | string>).flatMap((u) => (typeof u === 'string' ? [u] : typeof u?.id === 'string' ? [u.id] : []))
  } catch {
    return []
  }
}

function bodyOf(row: Pick<Row, 'content' | 'components' | 'embeds' | 'attachments' | 'type'>) {

  if (row.type === MessageType.ThreadCreated) row = { ...row, content: '', embeds: '[]' }
  const components = JSON.parse(row.components) as unknown[]
  const embeds = JSON.parse(row.embeds) as Array<{ title?: string; description?: string; url?: unknown }>
  const attachments = listedFiles({ attachments: JSON.parse(row.attachments) as Array<FileMark & { content_type?: string }>, components })
  const visible = getMessageVisibleText({ content: row.content, components })
  const texts = [visible, ...embeds.flatMap((e) => [e.title ?? '', e.description ?? ''])]
  const body = asIndexed([...texts, ...attachments.map((a) => a.filename ?? '')].join('\n').trim())

  const shown: SnippetPart[] = [modelWords(getMessageVisibleText({ content: withoutLines(linesOfToday(row.content)), components: coverBoxes(components) })), ...texts.slice(1), ...attachments.map((a) => (spoilerFile(a) ? null : a.filename ?? ''))]
  return { components, embeds, attachments, visible, body, shown }
}

type SnippetPart = string | null

const HIDDEN = '\uE000'

const CODE = /```[\s\S]*?```|`[^`\n]+`/g
const ADDRESS = /\[[^\]\n]+\]\(<?(https?:\/\/[^\s)>]+)>?\)|<(https?:\/\/[^\s>]+)>|(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|])/g
export function hasLink(message: { content: string; components?: unknown; embeds?: Array<{ url?: unknown } | null> }): boolean {
  const text = `${message.content}\n${componentText(message.components)}`.replace(CODE, ' ')
  return [...text.matchAll(ADDRESS)].some((m) => wholeAddress((m[1] ?? m[2] ?? m[3])!)) || (message.embeds ?? []).some((e) => typeof e?.url === 'string' && /^https?:\/\//i.test(e.url))
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i
const VIDEO = /\.(?:mp4|mov|webm|mkv|m4v|avi)$/i
export function fileKind(a: { filename?: string; content_type?: string }): 'image' | 'video' | 'file' {

  const type = a.content_type && a.content_type !== 'application/octet-stream' ? a.content_type : ''
  const media = mediaType(a)
  if (media === 'image' || (!type && IMAGE.test(a.filename ?? ''))) return 'image'
  if (media === 'video' || (!type && VIDEO.test(a.filename ?? ''))) return 'video'
  return 'file'
}

export function snippet(body: string | readonly SnippetPart[], query: SearchQuery, words = 16): string | null {
  const worded = (text: string) => text.replaceAll(HIDDEN, SPOILER_WORD)
  body = (typeof body === 'string' ? [body] : body).map((part) => (part === null ? HIDDEN : hideSpoilers(apostrophes(displayText(part.replaceAll(HIDDEN, ''))), HIDDEN))).join('\n').trim()

  body = displayText(body).split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : dropLineMarks(part))).join('').trim().replace(
    /\\(?:_|[^\w\s])|```([\s\S]*?)```|(`{1,2})([\s\S]*?[^`])\2(?!`)|\*\*|__|~~|`+/gu,
    (part, block?: string, _ticks?: string, inline?: string) => {
      if (part.startsWith('\\')) return part
      const code = block ?? inline
      return code === undefined ? '' : code.replace(/[\\<*_~`]/g, '\\$&')
    },
  )

  if (closeWritten(body.slice(0, 400))) words *= 3
  const fold = (s: string) => asTyped(asIndexed(s)).trim()
  const split = (s: string) => [...fold(s).matchAll(/[\p{L}\p{N}\p{Co}_]+/gu)].map((m) => m[0])
  const typed = (query.ways?.flat() ?? query.text).map(split).filter((w) => w.length)
  const phrases = query.phrases.map(split).filter((p) => p.length)
  const longest = Math.max(1, ...typed.map((p) => p.length), ...phrases.map((p) => p.length))

  const tokens: Array<{ start: number; end: number; text: string }> = []
  const hitAt = (i: number) => phrases.find((p) => p.every((w, k) => tokens[i + k]?.text === w))
    ?? typed.find((p) => p.every((w, k) => (k < p.length - 1 ? tokens[i + k]?.text === w : tokens[i + k]?.text.startsWith(w))))

  let next = 0, found = false
  for (const m of body.matchAll(WORDS)) {
    tokens.push({ start: m.index, end: m.index + m[0].length, text: fold(m[0].replace(/\\_/g, '_')) })
    if (found) {
      if (tokens.length > next + words + longest) break
    } else if (tokens.length - next >= longest) {
      if (hitAt(next)) found = true
      else next++
    }
  }

  if (!tokens.length) return body.includes(HIDDEN) ? worded(body).slice(0, 200) : null
  const hits: Array<[number, number]> = []
  for (let i = next; i < tokens.length; i++) {
    const hit = hitAt(i)
    if (hit) {
      hits.push([i, i + hit.length - 1])
      i += hit.length - 1
    }
  }
  const first = hits[0]?.[0] ?? 0
  const from = Math.max(0, Math.min(first - Math.floor(words / 4), tokens.length - words))
  const to = Math.min(tokens.length - 1, from + words - 1)

  let out = from > 0 ? '…' : ''
  let at = from > 0 ? tokens[from]!.start : 0

  if (body[at] === '<') while (at > 0 && body[at - 1] === '\\') at--
  for (const [a, b] of hits) {
    if (b < from || a > to) continue
    out += body.slice(at, tokens[a]!.start) + '**' + body.slice(tokens[a]!.start, tokens[b]!.end) + '**'
    at = tokens[b]!.end
  }
  out += to < tokens.length - 1 ? body.slice(at, tokens[to]!.end) + '…' : body.slice(at)
  return worded(out)
}

type Asked = { userId: string; channels: Set<string>; offset?: number; limit?: number; order?: 'newest' | 'oldest' | 'relevance'; context?: boolean; zone?: string | null }

export class SearchIndex {

  private pending = new Set<string>()

  private left = new Set<string>()

  private fresh = new Map<string, { at: number; told: boolean }>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> = Promise.resolve()
  private backfilling: Promise<void> = Promise.resolve()

  private filled = false
  private stopped = false
  private unobserve: (() => void) | null = null

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    await this.db.execute(META)
    const version = (await this.db.execute("SELECT value FROM search_meta WHERE key = 'version'")).rows[0]
    if (String(version?.['value'] ?? '') !== INDEX_VERSION) {

      for (const table of ['message_terms', 'message_index', 'message_fts', 'message_mentions']) await this.db.execute(`DROP TABLE IF EXISTS ${table}`)
      await this.db.execute('VACUUM')
      await this.db.execute("DELETE FROM search_meta WHERE key = 'cursor'")
      await this.db.execute({ sql: "INSERT INTO search_meta (key, value) VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [INDEX_VERSION] })
    }
    for (const statement of SCHEMA) await this.db.execute(statement)
    await this.db.execute(DISMISSALS)
    for (const statement of WAITS_SCHEMA) await this.hub.twin.prisma.$executeRawUnsafe(statement)
    const [left] = await this.hub.twin.prisma.$queryRawUnsafe<Array<{ ids: string }>>(`SELECT json_group_array(message_id) AS ids FROM (SELECT message_id FROM ${WAITS} ORDER BY CAST(message_id AS INTEGER) DESC)`)
    this.left = new Set(JSON.parse(left!.ids) as string[])

    if (this.left.size <= PAGE) this.soon(this.left)

    this.backfilling = this.backfill().then(() => { this.filled = true }).catch((error) => console.error('[search]', error))
    this.hub.twin.watchNewMessages((id) => {
      if (this.stopped) return
      const now = performance.now()
      this.fresh.set(id, { at: now, told: false })
      for (const [old, { at }] of this.fresh) if (now - at > FRESH_MS) this.fresh.delete(old)
      else break
    })
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const id = (data as { id?: string } | null)?.id
      if (id && (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE' || event === 'MESSAGE_DELETE')) this.queueIndex(id)
    })
  }

  async stop() {
    this.stopped = true
    this.unobserve?.()
    await this.backfilling
    await this.settle()
  }

  queueIndex(messageId: string) {
    const fresh = this.fresh.get(messageId)
    if (fresh) fresh.told = true
    this.pending.add(messageId)
    if (!this.stopped) this.timer ??= setTimeout(() => void this.settle(), WRITE_AFTER_MS)
  }

  async flush() {
    await this.backfilling
    await this.settle()
  }

  private settle(): Promise<void> {
    this.writing = this.writing.then(() => this.writePending()).catch((error) => console.error('[search]', error))
    return this.writing
  }

  private async writePending() {
    while (this.pending.size) {
      const ids = [...this.pending].slice(0, PAGE)

      for (const id of ids) this.pending.delete(id)
      await this.index(ids).catch(async (error) => {
        if (ids.length === 1) return console.error('[search]', error)

        for (const id of ids) await this.index([id]).catch((error) => console.error('[search]', error))
      })
      if (this.pending.size) await new Promise((resolve) => setImmediate(resolve))
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private async index(ids: string[]) {
    const { prisma } = this.hub.twin

    const [marks] = await prisma.$queryRawUnsafe<Array<{ json: string }>>(`SELECT json_group_array(json_array(message_id, n)) AS json FROM ${WAITS} WHERE message_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
    const rows = await prisma.message.findMany({ where: { id: { in: ids } } })
    const kept = new Set(rows.map((row) => row.id))
    const gone = ids.filter((id) => !kept.has(id)).flatMap((id) => [
      { sql: 'DELETE FROM message_index WHERE id = CAST(? AS INTEGER)', args: [id] },
      { sql: 'DELETE FROM message_fts WHERE rowid = CAST(? AS INTEGER)', args: [id] },
      { sql: 'DELETE FROM message_mentions WHERE message_id = ?', args: [id] },
    ])
    const named = this.hub.iconNumbers.people().size ? await this.namedIn(ids) : new Map<string, string>()
    await this.db.batch([...gone, ...(await this.statementsFor(rows))], 'write')

    if (named.size) {
      const still = await this.namedIn(ids)
      for (const [key, userId] of named) if (!still.has(key)) this.hub.iconNumbers.changed(userId)
    }
    if (marks!.json !== '[]') await prisma.$executeRawUnsafe(`DELETE FROM ${WAITS} WHERE (message_id, n) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`, marks!.json)
  }

  private soon(ids: Iterable<string>) {
    for (const id of [...ids]) if (this.left.delete(id)) this.pending.add(id)
  }

  private async countsFor(userId: string, read: Record<string, string>, channels: ReadonlySet<string>) {
    if (!this.left.size) return
    const { rows } = await this.db.execute({ sql: 'SELECT json_group_array(message_id) AS ids FROM message_mentions WHERE user_id = ?', args: [userId] })
    this.soon(JSON.parse(String(rows[0]!['ids'])) as string[])

    const marks = JSON.stringify([...channels].map((id) => [id, (read[id]?.length ?? 0) < 19 ? '0' : read[id]]))
    const naming = await this.hub.twin.readBeside<{ id: string }>(`SELECT m.id AS id FROM json_each(?1) c CROSS JOIN Message m ON m.channelId = c.value ->> 0 AND m.id > c.value ->> 1
      WHERE (m.mentionEveryone OR m.mentionRoles <> '[]' OR instr(m.mentions, ?2) OR instr(m.content, ?2) OR instr(m.components, ?2)) AND EXISTS (SELECT 1 FROM ${WAITS} w WHERE w.message_id = m.id)`, [marks, userId])
    this.soon(naming.map(({ id }) => id))
  }

  private async writeLeft(more: Iterable<string> = []) {
    for (const id of more) this.left.add(id)
    while (this.left.size && !this.stopped) {
      this.soon(this.left.values().take(PAGE))
      await this.settle()
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  private async namedIn(ids: string[]) {
    const { rows } = await this.db.execute({ sql: 'SELECT message_id, user_id FROM message_mentions WHERE message_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(ids)] })
    return new Map(rows.map((r) => [`${r['message_id']} ${r['user_id']}`, String(r['user_id'])]))
  }

  private async backfill() {
    await this.writeLeft()
    await this.settle()
    if (this.stopped) return
    const cursorRow = (await this.db.execute("SELECT value FROM search_meta WHERE key = 'cursor'")).rows[0]
    let cursor = cursorRow ? String(cursorRow['value']) : ''
    for (;;) {

      const ids = (await this.hub.twin.prisma.message.findMany({ where: cursor ? { id: { gt: cursor } } : {}, orderBy: { id: 'asc' }, take: PAGE, select: { id: true } })).map((r) => r.id)
      if (ids.length === 0) break
      if (this.stopped) return
      const indexed = new Set((await this.db.execute({ sql: 'SELECT CAST(id AS TEXT) AS id FROM message_index WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', args: [JSON.stringify(ids)] })).rows.map((r) => String(r['id'])))
      const missing = ids.filter((id) => !indexed.has(id))
      if (missing.length) await this.writeMany(missing)
      cursor = ids.at(-1)!

      await new Promise((resolve) => setImmediate(resolve))
      await this.db.execute({ sql: "INSERT INTO search_meta (key, value) VALUES ('cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [cursor] })
    }
    await this.soundsAsFiles()
    await this.withoutThreadNames()
    await this.cutLinks()
    await this.otherLetters()
    await this.withoutGone()
  }

  private async withoutGone() {
    if ((await this.db.execute("SELECT 1 FROM search_meta WHERE key = 'gone'")).rows.length) return
    for (let from = '0'; ;) {
      const ids = (await this.db.executeAside({ sql: `SELECT CAST(id AS TEXT) AS id FROM message_index WHERE id > CAST(? AS INTEGER) ORDER BY id LIMIT ${PAGE}`, args: [from] })).rows.map((r) => String(r['id']))
      if (this.stopped) return
      if (!ids.length) break
      for (const { id } of await this.hub.twin.readBeside<{ id: string }>('SELECT value AS id FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM Message WHERE id = value)', [JSON.stringify(ids)])) this.pending.add(id)
      await this.settle()
      from = ids.at(-1)!
    }
    await this.db.execute("INSERT INTO search_meta (key, value) VALUES ('gone', '1') ON CONFLICT(key) DO NOTHING")
  }

  private async otherLetters() {
    let from = String((await this.db.execute("SELECT value FROM search_meta WHERE key = 'letters'")).rows[0]?.['value'] ?? '')
    while (from !== 'all') {
      const page = await this.hub.twin.readBeside<{ id: string; other: number }>('SELECT id, content GLOB ?1 OR components GLOB ?1 OR embeds GLOB ?1 OR attachments GLOB ?1 AS other FROM Message WHERE id > ?2 ORDER BY id LIMIT 500', [OTHER_GLOB, from])
      if (this.stopped) return
      for (const { id, other } of page) if (other) this.pending.add(id)
      await this.settle()
      from = page.at(-1)?.id ?? 'all'
      await this.db.execute({ sql: "INSERT INTO search_meta (key, value) VALUES ('letters', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [from] })
    }
  }

  private async withoutThreadNames() {
    if ((await this.db.execute("SELECT 1 FROM search_meta WHERE key = 'thread-lines'")).rows.length) return

    const lines = await this.hub.twin.readBeside<{ id: string }>('SELECT id FROM Message WHERE type = ?', [MessageType.ThreadCreated])
    await this.writeLeft(lines.map(({ id }) => id))
    if (this.stopped) return
    await this.db.execute("INSERT INTO search_meta (key, value) VALUES ('thread-lines', '1') ON CONFLICT(key) DO NOTHING")
  }

  private async soundsAsFiles() {
    if ((await this.db.execute("SELECT 1 FROM search_meta WHERE key = 'sounds'")).rows.length) return

    const { rows } = await this.db.execute('SELECT CAST(id AS TEXT) AS id FROM message_index WHERE has_video = 1')
    await this.writeLeft(rows.map((row) => String(row['id'])))
    if (this.stopped) return
    await this.db.execute("INSERT INTO search_meta (key, value) VALUES ('sounds', '1') ON CONFLICT(key) DO NOTHING")
  }

  private async cutLinks() {
    if ((await this.db.execute("SELECT 1 FROM search_meta WHERE key = 'cut-links'")).rows.length) return
    const ids = (await this.db.execute('SELECT CAST(id AS TEXT) AS id FROM message_index WHERE has_link = 1')).rows.map((r) => String(r['id']))
    for (let at = 0; at < ids.length; at += PAGE) {
      if (this.stopped) return
      const rows = await this.hub.twin.prisma.message.findMany({ where: { id: { in: ids.slice(at, at + PAGE) } }, select: { id: true, content: true, components: true, embeds: true } })
      const none = rows.filter((r) => !hasLink({ content: r.content, components: JSON.parse(r.components), embeds: JSON.parse(r.embeds) })).map((r) => r.id)
      if (none.length) await this.db.execute({ sql: 'UPDATE message_index SET has_link = 0 WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', args: [JSON.stringify(none)] })
      await new Promise((resolve) => setImmediate(resolve))
    }
    await this.db.execute("INSERT INTO search_meta (key, value) VALUES ('cut-links', '1') ON CONFLICT(key) DO NOTHING")
  }

  async writeMany(ids: string[]) {
    for (let at = 0; at < ids.length; at += PAGE) await this.index(ids.slice(at, at + PAGE))
    for (const id of ids) this.fresh.delete(id)
  }

  private async statementsFor(rows: Row[]): Promise<InStatement[]> {
    const authorIds = [...new Set(rows.map((r) => r.authorId))]
    const bots = new Set((await this.hub.twin.prisma.user.findMany({ where: { id: { in: authorIds }, bot: true }, select: { id: true } })).map((u) => u.id))
    const everyone = new Map<string, string[]>()
    for (const { channelId } of rows.filter((row) => row.mentionEveryone)) if (!everyone.has(channelId)) everyone.set(channelId, await this.hub.notifications.readers(channelId))
    const byRole = new Map<string, string[]>()
    for (const row of rows) {
      const roles = listedMentions(row.mentionRoles)
      if (roles.length) byRole.set(row.id, await this.hub.notifications.holders(row.channelId, roles))
    }
    return rows.flatMap((row) => this.statements(row, bots.has(row.authorId), [...((row.mentionEveryone && everyone.get(row.channelId)) || []), ...(byRole.get(row.id) ?? [])]))
  }

  private statements(row: Row, bot: boolean, everyone: string[]): InStatement[] {
    const { components, embeds, attachments, visible, body } = bodyOf(row)
    const mentioned = [...new Set([...named({ content: row.content, components, mentions: listedMentions(row.mentions).map((id) => ({ id })) }), ...everyone])].filter((id) => id !== row.authorId)
    const media = JSON.stringify(components)
    const kinds = attachments.map(fileKind)
    const voice = isVoice(row.flags)

    const gallery = media.includes('"type":12')
    const galleryVideo = gallery && /"content_type":"video\//.test(media)
    return [
      {
        sql: `INSERT INTO message_index (id, channel_id, author_id, bot, ts, has_file, has_image, has_video, has_voice, has_link, pinned)
              VALUES (CAST(? AS INTEGER), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET has_file = excluded.has_file, has_image = excluded.has_image, has_video = excluded.has_video, has_voice = excluded.has_voice,
                has_link = excluded.has_link, pinned = excluded.pinned`,
        args: [
          row.id,
          row.channelId,
          row.authorId,
          bot ? 1 : 0,
          row.timestamp.getTime(),
          kinds.filter((kind) => kind === 'file').length > (voice ? 1 : 0) || (!voice && media.includes('"type":13')) ? 1 : 0,
          kinds.includes('image') || (gallery && !galleryVideo) ? 1 : 0,
          kinds.includes('video') || galleryVideo ? 1 : 0,
          voice ? 1 : 0,
          hasLink({ content: row.content, components, embeds }) ? 1 : 0,
          row.pinned ? 1 : 0,
        ],
      },
      { sql: 'DELETE FROM message_mentions WHERE message_id = ?', args: [row.id] },
      ...mentioned.map((userId) => ({ sql: 'INSERT INTO message_mentions (message_id, user_id, ts, channel_id) VALUES (?, ?, ?, ?)', args: [row.id, userId, row.timestamp.getTime(), row.channelId] })),
      { sql: 'DELETE FROM message_fts WHERE rowid = CAST(? AS INTEGER)', args: [row.id] },
      ...(body ? [{ sql: 'INSERT INTO message_fts (rowid, body) VALUES (CAST(? AS INTEGER), ?)', args: [row.id, body] }] : []),
    ]
  }

  private async channelScope(names: string[], readable: ReadonlySet<string>): Promise<string[] | null> {
    if (names.length === 0) return null
    const all = await this.hub.twin.prisma.channel.findMany({ where: { guildId: { in: [...this.hub.guildIds] } } })
    const above = new Set(all.flatMap((c) => (c.parentId && readable.has(c.id) ? [c.parentId] : [])))
    const channels = all.filter((c) => readable.has(c.id) || above.has(c.id))
    const picked = channels.filter((c) => names.some((n) => c.id === n || (c.name ?? '').toLowerCase() === n))

    const ids = new Set([...picked.map((c) => c.id), ...names.flatMap((n) => this.hub.threadNames.everCalled(n)).filter((id) => readable.has(id))])
    if (!ids.size) for (const n of names) for (const c of found(channels, n, (c) => ({ names: [c.name] }))) ids.add(c.id)
    for (const c of channels) if (c.parentId && ids.has(c.parentId)) ids.add(c.id)
    return [...ids]
  }

  async search(input: string, options: Asked) {
    await this.settle()
    const query = parseQuery(input, options.zone), one = await this.messageAt(input.trim(), options.channels)
    if (one) return { total: 1, results: options.offset ? [] : [{ messageId: one, snippet: null }] }
    const first = await this.run(query, options)

    if (first.total || !query.text.length || !this.filled) return first
    const ways = await this.near(query, options.channels)
    return ways ? this.run({ ...query, ways }, options) : first
  }

  private async messageAt(input: string, channels: ReadonlySet<string>) {
    const id = /^(?:\S+[/#]\S*\/)?(\d{17,19})\/?$/.exec(input)?.[1]
    const row = id && (await this.db.executeAside({ sql: 'SELECT channel_id FROM message_index WHERE id = CAST(? AS INTEGER)', args: [id] })).rows[0]
    return row && channels.has(String(row['channel_id'])) ? id : null
  }

  private async near(query: SearchQuery, channels: ReadonlySet<string>): Promise<string[][] | null> {
    const places = JSON.stringify([...channels])
    const held = async (way: string) => (await this.db.executeAside({
      sql: `SELECT 1 FROM (SELECT rowid FROM message_fts WHERE message_fts MATCH ? ORDER BY rowid DESC LIMIT ${NEAR_READS}) f JOIN message_index i ON i.id = f.rowid WHERE +i.channel_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
      args: [ftsExpression({ ...query, phrases: [], text: [way] })!, places],
    })).rows.length > 0
    const terms = async (where: string, args: Array<string | number>, most: number) =>
      (await this.db.executeAside({ sql: `SELECT term FROM message_terms WHERE ${where} ORDER BY doc DESC LIMIT ?`, args: [...args, most] })).rows.map((r) => String(r['term']))
    const typed = query.text.filter((word) => ftsExpression({ ...query, phrases: [], text: [word] }))
    if (!typed.length || typed.length > NEAR_WORDS) return null
    const words = typed.map((word) => asTyped(asIndexed(word)).replace(/['’]/g, ' ').replace(/[^\p{L}\p{N}\p{M}_/.:]+/gu, ' ').trim())
    const ways: string[][] = []
    let changed = false
    for (let i = 0; i < words.length; i++) {

      const pair = i + 1 < words.length && /^\p{L}+$/u.test(words[i]! + words[i + 1]!) ? words[i]! + words[i + 1]! : ''
      if (pair && await held(pair)) { ways.push([pair]); i++; changed = true; continue }
      if (await held(typed[i]!)) { ways.push([typed[i]!]); continue }
      const joined = words[i]!.replace(/ /g, '')
      const other = joined !== words[i] && /^\p{L}+$/u.test(joined) && await held(joined) ? [joined] : await nearWords(words[i]!, terms, held)
      if (!other.length) return null
      ways.push(other)
      changed = true
    }
    return changed ? ways : null
  }

  private async people(names: string[], userId: string, channels: ReadonlySet<string>): Promise<string[]> {
    const users = await this.hub.twin.prisma.user.findMany(), peers = await this.hub.access.peers(userId)

    const by = channels.size > MANY_CHATS ? '+' : ''
    const wrote = async (among: string, args: InValue[]) => new Set((await this.db.executeAside({
      sql: `SELECT DISTINCT author_id FROM message_index WHERE ${by}channel_id IN (SELECT value FROM json_each(?))${among}`,
      args: [JSON.stringify([...channels]), ...args],
    })).rows.map((r) => String(r['author_id'])))
    const ids = new Set<string>()
    for (const f of names) {
      const exact = users.filter((u) => u.id === f || u.username.toLowerCase() === f || (u.globalName ?? '').toLowerCase() === f || (f === 'me' && u.id === userId) || (f === 'bot' && u.bot))
      const known = exact.some((u) => peers.has(u.id) || u.id === userId) || f === 'bot'
        || (exact.length > 0 && (await wrote(' AND author_id IN (SELECT value FROM json_each(?))', [JSON.stringify(exact.map((u) => u.id))])).size > 0)
      const near = (of: ReadonlySet<string>) => found(users.filter((u) => of.has(u.id)), f, (u) => ({ names: [u.globalName, u.username] }))
      let picked = known ? exact : near(peers)
      if (!picked.length) picked = near(await wrote('', []))
      for (const u of picked) ids.add(u.id)
    }
    return [...ids]
  }

  private async run(query: SearchQuery, { userId, channels, offset = 0, limit = 25, order = 'newest', context = false }: Asked) {
    const fts = ftsExpression(query)
    const scope = await this.channelScope(query.in, channels)
    const held = query.has.flatMap((has) => HAS[has] ?? [])
    const places = JSON.stringify(scope ? scope.filter((id) => channels.has(id)) : [...channels])

    const span = fts || scope ? (await this.db.executeAside({
      sql: `SELECT count(*) AS n, CAST(min(id) AS TEXT) AS first, CAST(max(id) AS TEXT) AS last FROM (SELECT id FROM message_index WHERE channel_id IN (SELECT value FROM json_each(?)) AND ts >= ? AND ts < ? LIMIT ${BOUND_CAP})`,
      args: [places, query.after ?? 0, query.before ?? Number.MAX_SAFE_INTEGER],
    })).rows[0]! : undefined
    if (span && !span['n']) return { total: 0, results: [] as Array<{ messageId: string; snippet: string | null }> }

    const byChat = !fts && (!held.length || (scope && Number(span!['n']) < FEW))
    const where: string[] = [`${byChat ? '' : '+'}i.channel_id IN (SELECT value FROM json_each(?))`, ...held]
    const args: Array<string | number> = [places]
    if (query.author) where.push(query.author === 'bot' ? 'i.bot = 1' : 'i.bot = 0')
    if (query.from.length) {
      const ids = await this.people(query.from, userId, channels)
      where.push(`i.author_id IN (${ids.map(() => '?').join(',') || "''"})`)
      args.push(...ids)
    }
    if (query.mentionsMe) {
      where.push(`i.id IN (SELECT CAST(message_id AS INTEGER) FROM message_mentions WHERE user_id = ? AND ${NOT_DISMISSED})`)
      args.push(userId)
    }
    if (query.before !== null) {
      where.push('i.ts < ?')
      args.push(query.before)
    }
    if (query.after !== null) {
      where.push('i.ts >= ?')
      args.push(query.after)
    }
    if (where.length === 1 && !scope && !fts) return { total: 0, results: [] as Array<{ messageId: string; snippet: string | null }> }
    const clause = where.join(' AND ')
    const direction = order === 'oldest' ? 'ASC' : 'DESC'
    limit = Math.min(limit, 50)

    const count = async (from: string, args: InValue[]) => Number((await this.db.executeAside({ sql: `SELECT count(*) n FROM (SELECT 1 FROM ${from} LIMIT ${TOTAL_CAP})`, args })).rows[0]!['n'])
    const list = async (from: string, order: string, limit: number, offset: number, args: InValue[]) =>
      (await this.db.executeAside({ sql: `SELECT CAST(i.id AS TEXT) AS message_id FROM ${from} ORDER BY ${order} LIMIT ? OFFSET ?`, args: [...args, limit, offset] })).rows.map((r) => String(r['message_id']))
    let total: number, ids: string[]
    if (fts) {

      const bounds = Number(span!['n']) < BOUND_CAP ? [BigInt(String(span!['first'])), BigInt(String(span!['last']))] : []
      const from = `message_fts f JOIN message_index i ON i.id = f.rowid WHERE f.message_fts MATCH ? AND ${bounds.length ? 'f.rowid BETWEEN ? AND ? AND ' : ''}${clause}`
      const all = [fts, ...bounds, ...args]
      if (order === 'relevance') {

        total = await count(from, all)
        ids = await list(from, 'f.rank, f.rowid DESC', limit, offset, all)
      } else {

        const matches = await list(from, `f.rowid ${direction}`, TOTAL_CAP, 0, all)
        total = matches.length

        ids = offset + limit <= TOTAL_CAP ? matches.slice(offset, offset + limit) : await list(from, `f.rowid ${direction}`, limit, offset, all)
      }
    } else {
      const from = `message_index i${byChat && held.length ? ' INDEXED BY message_index_channel' : ''} WHERE ${clause}`
      total = await count(from, args)
      ids = await list(from, `i.ts ${direction}, i.id ${direction}`, limit, offset, args)
    }
    const texts = new Map(fts && ids.length ? (await this.hub.twin.prisma.message.findMany({ where: { id: { in: ids } } })).map((m) => [m.id, bodyOf(m).shown]) : [])
    return { total, ...(total >= TOTAL_CAP && { total_capped: true }), results: ids.map((id) => ({ messageId: id, snippet: fts && texts.has(id) ? snippet(texts.get(id)!, query, context ? 72 : undefined) : null })) }
  }

  async counted(matches: string[], channels: ReadonlySet<string>, since: number) {
    await this.settle()
    const found = await Promise.all(matches.map(async (match) => {
      const { rows } = await this.db.executeAside({ sql: 'SELECT i.channel_id AS id, count(*) AS n FROM message_fts f JOIN message_index i ON i.id = f.rowid WHERE f.message_fts MATCH ? AND i.ts >= ? GROUP BY 1', args: [match, since] })
      return new Map(rows.map((r) => [String(r['id']), Number(r['n'])] as const).filter(([id]) => channels.has(id)))
    }))
    const { rows } = await this.db.executeAside({
      sql: 'SELECT value AS id, (SELECT count(*) FROM message_index WHERE channel_id = value AND ts >= ?) AS n FROM json_each(?)',
      args: [since, JSON.stringify([...new Set(found.flatMap((one) => [...one.keys()]))])],
    })
    return { found, sizes: new Map(rows.map((r) => [String(r['id']), Number(r['n'])] as const)) }
  }

  async mentions(userId: string, channels: Set<string>, read: Record<string, string>, { days = 14, before, through }: { days?: number;   before?: string;   through?: string } = {}) {
    await this.countsFor(userId, read, channels)
    await this.settle()

    const time = async (id: string) => Number((await this.db.execute({ sql: 'SELECT ts FROM message_mentions WHERE user_id = ? AND message_id = ?', args: [userId, id] })).rows[0]?.['ts'] ?? snowflakeDate(id).getTime())
    const from = before === undefined ? null : await time(before), end = through === undefined ? Infinity : await time(through)
    const rows = await this.db.execute({
      sql: `SELECT message_id, channel_id, ts FROM message_mentions WHERE user_id = ? AND channel_id IN (SELECT value FROM json_each(?)) AND ${NOT_CARRIER} AND ${NOT_DISMISSED}
        ${from === null ? '' : 'AND (ts < ? OR (ts = ? AND message_id < ?))'} ORDER BY ts DESC, message_id DESC`,
      args: [userId, JSON.stringify([...channels]), ...(from === null ? [] : [from, from, before!])],
    })
    const since = Date.now() - days * DAY
    const found = rows.rows
      .map((r) => ({ messageId: String(r['message_id']), channelId: String(r['channel_id']), ts: Number(r['ts']) }))
      .filter((m) => compareSnowflakes(m.messageId, read[m.channelId] ?? '') > 0 || m.ts >= since)
    const down = through === undefined ? 0 : found.filter((m) => m.ts > end || (m.ts === end && compareSnowflakes(m.messageId, through) >= 0)).length
    const given = found.slice(0, Math.min(Math.max(MENTIONS_AT_MOST, down), MENTIONS_AGAIN))
    return { mentions: given, more: found.length > given.length }
  }

  async mentionCounts(userId: string, read: Record<string, string>, channels: Set<string>, upTo?: ReadonlyMap<string, string | null>, just?: string[]): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const { message, channel } of await this.unread(userId, read, channels, upTo)) {
      counts[channel] = (counts[channel] ?? 0) + 1
      if (this.fresh.has(message)) just?.push(message)
    }
    return counts
  }

  async unread(userId: string, read: Record<string, string>, channels: Set<string>, upTo?: ReadonlyMap<string, string | null>) {
    if (upTo) for (const [id, { told }] of this.fresh) if (!told) this.pending.add(id)
    await this.countsFor(userId, read, channels)
    await this.settle()
    const waits = (message: string, channel: string) => channels.has(channel) && compareSnowflakes(message, read[channel] ?? '') > 0
      && (upTo ? compareSnowflakes(message, upTo.get(channel) ?? '') <= 0 : this.fresh.get(message)?.told !== false)

    const { rows } = await this.db.execute({ sql: `SELECT json_group_array(message_id) AS messages, json_group_array(channel_id) AS channels FROM message_mentions WHERE user_id = ? AND ${NOT_CARRIER} AND ${NOT_DISMISSED}`, args: [userId] })
    const messages = JSON.parse(String(rows[0]!['messages'])) as string[], where = JSON.parse(String(rows[0]!['channels'])) as string[]
    const direct = this.hub.dms.of(userId).filter((dm) => channels.has(dm.id)), own = new Set(direct.map((dm) => dm.id))
    const found = messages.map((message, i) => ({ message, channel: where[i]! })).filter(({ message, channel }) => !own.has(channel) && waits(message, channel))
    if (!direct.length) return found
    const settings = this.hub.store.notificationSettingsNow(userId)
    for (const { id } of direct) {
      const muted = mutedNow(settings[id])
      const lines = muted ? [] : await this.hub.twin.prisma.message.findMany({ where: { channelId: id, authorId: { not: userId }, id: { gt: read[id] ?? '0' } }, orderBy: { id: 'desc' }, take: DIRECT_AT_MOST, select: { id: true, authorId: true, extra: true } })
      const carriers = this.hub.boards.carriers(lines.map((line) => line.id))
      for (const line of lines) if (waits(line.id, id) && raises({ author: { id: line.authorId }, board_carrier: carriers.has(line.id), call: callOf(line.extra) }, userId, [], { muted })) found.push({ message: line.id, channel: id })
    }
    return found
  }

  async dismissMentions(userId: string, channels: Set<string>, pick: { messageIds?: string[]; channelId?: string; before?: string; guildChannels?: Set<string> }, restore = false): Promise<string[]> {
    await this.settle()
    const mine = restore
      ? (await this.db.execute({ sql: 'SELECT message_id, channel_id FROM mention_dismissals WHERE user_id = ?', args: [userId] })).rows
      : (await this.db.execute({ sql: `SELECT message_id, channel_id FROM message_mentions WHERE user_id = ? AND ${NOT_DISMISSED}`, args: [userId] })).rows
    const named = pick.messageIds ? new Set(pick.messageIds) : null
    const picked = mine
      .map((r) => ({ id: String(r['message_id']), channel: String(r['channel_id']) }))
      .filter((m) => channels.has(m.channel))
      .filter((m) => (named ? named.has(m.id) : pick.channelId ? m.channel === pick.channelId : pick.before ? compareSnowflakes(m.id, pick.before) < 0 && (!pick.guildChannels || pick.guildChannels.has(m.channel)) : false))
    if (picked.length === 0) return []
    const at = Date.now()

    for (let i = 0; i < picked.length; i += 200) {
      const piece = picked.slice(i, i + 200)
      await this.db.batch(piece.map((m) => (restore ? { sql: 'DELETE FROM mention_dismissals WHERE user_id = ? AND message_id = ?', args: [userId, m.id] } : { sql: 'INSERT OR IGNORE INTO mention_dismissals (user_id, message_id, channel_id, at) VALUES (?, ?, ?, ?)', args: [userId, m.id, m.channel, at] })), 'write')
    }
    if (!restore) return picked.map((m) => m.id)

    const still = new Set<string>()
    for (let i = 0; i < picked.length; i += 200) {
      const piece = picked.slice(i, i + 200).map((m) => m.id)
      for (const r of (await this.db.execute({ sql: `SELECT message_id FROM message_mentions WHERE user_id = ? AND message_id IN (${piece.map(() => '?').join(',')})`, args: [userId, ...piece] })).rows) still.add(String(r['message_id']))
    }
    return picked.map((m) => m.id).filter((id) => still.has(id))
  }

  async forgetDismissals(messageIds: string[]) {
    for (let i = 0; i < messageIds.length; i += 200) await this.db.execute({ sql: `DELETE FROM mention_dismissals WHERE message_id IN (${messageIds.slice(i, i + 200).map(() => '?').join(',')})`, args: messageIds.slice(i, i + 200) })
  }
}
