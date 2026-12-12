// Message search and the mentions inbox. An FTS5 index in hub.db, filled from
// the twin's messages on start and kept current from the dispatch stream.
// The index keeps no copy of the text (the twin has it): snippets for a page
// of results are cut from the twin's messages.
// Query syntax follows Discord: free text, "exact phrases", from:, in:,
// has:file|image|video|media|link|pin, mentions:me, before:, after:, during: (YYYY-MM-DD). As
// Discord's tabs: media is pictures and videos, file the other files, attachment any of them.
// A voice message is an attachment and not a file: Files would open on a wall of voice notes.

import { getMessageVisibleText } from 'discord-digital-twin/src'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import type { InStatement } from './sqlite.ts'
import type { Hub } from './hub.ts'
import { isVoice } from './mirror-voice.ts'

// Keyed by the message id as an integer (a snowflake fits): the same key as the
// FTS rowid, and no second copy of the id in its own index.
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
  `CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(body, content='', contentless_delete=1, tokenize = 'unicode61 remove_diacritics 2')`,
  // Who each message mentions (people, not the author), for every user's inbox.
  `CREATE TABLE IF NOT EXISTS message_mentions (message_id TEXT NOT NULL, user_id TEXT NOT NULL, ts INTEGER NOT NULL, channel_id TEXT NOT NULL, PRIMARY KEY (message_id, user_id))`,
  'CREATE INDEX IF NOT EXISTS message_mentions_user ON message_mentions (user_id, ts)',
]

// Bumped when what the index stores changes: the index is rebuilt once.
// 3: FTS rows keyed by the message id as rowid (deletes were full scans).
// 4: no copy of the text in the index, integer keys (half the size).
// 5: videos apart (has_video), and has_file only for files that are neither picture nor video.
// 6: voice messages apart (has_voice): the audio of one is not a file. has_link is what the app
//    shows as a link: not an address written as code.
const INDEX_VERSION = '6'
// A Workspace Board's carrier message is not in the chat, so it never counts as a mention.
const NOT_CARRIER = 'message_id NOT IN (SELECT message FROM panels)'
// Mentions a person dismissed are gone from their list and counts on every device. Kept apart
// from the index: rebuilding the index must not bring them back.
const DISMISSALS = 'CREATE TABLE IF NOT EXISTS mention_dismissals (user_id TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, message_id)) WITHOUT ROWID'
const NOT_DISMISSED = 'NOT EXISTS (SELECT 1 FROM mention_dismissals d WHERE d.user_id = message_mentions.user_id AND d.message_id = message_mentions.message_id)'
const META = `CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
const TOTAL_CAP = 5000
// How long a changed message waits to be written to the index. An agent's streaming message is
// edited many times a second: what changed in this time is written once, in one transaction, each
// message as it is then. Whatever reads the index writes what is pending first, so nobody sees the
// wait: it only bounds how often the index is written.
const WRITE_AFTER_MS = 1000
// Messages to a transaction. The first fill and a large import are written in pieces, with the
// hub's other work let in between.
const PAGE = 500
// The app asks has:media and a has:file without pictures only of a hub that says so.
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
  // Discord's `mentions` as JSON: also the replied-to author when a reply pinged them.
  mentions?: string
  // Discord's `mention_everyone`: it mentions every person who can read its channel. A rebuilt
  // index so gives each of today's readers a mention row for old mirrored @everyone messages too
  // (read ones do not count as unread).
  mentionEveryone?: boolean
  // Discord's `mention_roles` as JSON: it mentions the readers of its channel who hold one of them.
  mentionRoles?: string
}

export type SearchQuery = {
  text: string[]
  phrases: string[]
  from: string[]
  in: string[]
  has: string[]
  mentionsMe: boolean
  before: number | null
  after: number | null
}

const DAY = 86_400_000

export function parseQuery(input: string): SearchQuery {
  const query: SearchQuery = { text: [], phrases: [], from: [], in: [], has: [], mentionsMe: false, before: null, after: null }
  const tokens = input.match(/(\w+:"[^"]*"|\w+:\S+|"[^"]*"|\S+)/g) ?? []
  for (const token of tokens) {
    const filter = /^(from|in|has|mentions|before|after|during):(.+)$/i.exec(token)
    if (filter) {
      const key = filter[1]!.toLowerCase()
      const value = filter[2]!.replace(/^"|"$/g, '')
      const day = Date.parse(`${value}T00:00:00Z`)
      if (key === 'from') query.from.push(value.replace(/^@/, '').toLowerCase())
      else if (key === 'in') query.in.push(value.replace(/^#/, '').toLowerCase())
      else if (key === 'has') query.has.push(value.toLowerCase())
      else if (key === 'mentions') query.mentionsMe ||= ['me', '@me'].includes(value.toLowerCase())
      else if (!Number.isNaN(day)) {
        if (key === 'before') query.before = day
        if (key === 'after') query.after = day + DAY
        if (key === 'during') {
          query.after = day
          query.before = day + DAY
        }
      }
      continue
    }
    if (token.startsWith('"') && token.endsWith('"') && token.length > 2) query.phrases.push(token.slice(1, -1))
    else query.text.push(token)
  }
  return query
}

// FTS5 MATCH expression: every word is a prefix term, phrases stay exact.
export function ftsExpression(query: SearchQuery): string | null {
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`
  const words = query.text.map((word) => word.replace(/[^\p{L}\p{N}_-]+/gu, ' ').trim()).filter(Boolean).flatMap((w) => w.split(/\s+/)).filter((w) => /[\p{L}\p{N}]/u.test(w))
  const parts = [...words.map((word) => `${quote(word)}*`), ...query.phrases.filter((p) => p.trim()).map(quote)]
  return parts.length ? parts.join(' AND ') : null
}

// What a message is searched by: its visible text, embed titles and descriptions, file names.
function listedMentions(raw: string | undefined): string[] {
  try {
    return (JSON.parse(raw ?? '[]') as Array<{ id?: unknown } | string>).flatMap((u) => (typeof u === 'string' ? [u] : typeof u?.id === 'string' ? [u.id] : []))
  } catch {
    return []
  }
}

function bodyOf(row: Pick<Row, 'content' | 'components' | 'embeds' | 'attachments'>) {
  const components = JSON.parse(row.components) as unknown[]
  const embeds = JSON.parse(row.embeds) as Array<{ title?: string; description?: string; url?: unknown }>
  const attachments = JSON.parse(row.attachments) as Array<{ filename?: string; content_type?: string }>
  const visible = getMessageVisibleText({ content: row.content, components })
  const body = [visible, ...embeds.flatMap((e) => [e.title ?? '', e.description ?? '']), ...attachments.map((a) => a.filename ?? '')].join('\n').trim()
  return { components, embeds, attachments, visible, body }
}

// Whether a message has a link, by the rule the app draws its Links rows with (linksOf in
// web/src/text.ts; tests/search-links holds the two together): an address in its words or in the
// text of its components, bare, <bare> or [words](address), or an embed's own. An address written
// as code is not a link. Any other rule here answers has:link with messages that show no row.
const CODE = /```[\s\S]*?```|`[^`\n]+`/g
const ADDRESS = /\[[^\]\n]+\]\(<?https?:\/\/[^\s)>]+>?\)|<https?:\/\/[^\s>]+>|https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|]/
type Part = { type?: unknown; content?: unknown; components?: unknown; accessory?: unknown } | null
// The text a message carries inside its components (Discord's text displays, at any depth).
function componentText(components: unknown): string {
  if (!Array.isArray(components)) return ''
  return (components as Part[])
    .flatMap((c) => (c && typeof c === 'object' ? [c.type === 10 && typeof c.content === 'string' ? c.content : '', componentText(c.components), c.accessory ? componentText([c.accessory]) : ''] : []))
    .filter(Boolean)
    .join(' ')
}
export function hasLink(message: { content: string; components?: unknown; embeds?: Array<{ url?: unknown } | null> }): boolean {
  const text = `${message.content}\n${componentText(message.components)}`.replace(CODE, ' ')
  return ADDRESS.test(text) || (message.embeds ?? []).some((e) => typeof e?.url === 'string' && /^https?:\/\//i.test(e.url))
}

// What an attachment is, by its type or, without one, its name.
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i
const VIDEO = /\.(?:mp4|mov|webm|mkv|m4v|avi)$/i
export function fileKind(a: { filename?: string; content_type?: string }): 'image' | 'video' | 'file' {
  // A type that says nothing (none, or bytes) leaves it to the name.
  const type = a.content_type && a.content_type !== 'application/octet-stream' ? a.content_type : ''
  if (type.startsWith('image/') || (!type && IMAGE.test(a.filename ?? ''))) return 'image'
  if (type.startsWith('video/') || (!type && VIDEO.test(a.filename ?? ''))) return 'video'
  return 'file'
}

// About 16 words around the first hit, hits marked **like this**, … where text was cut.
// Words match as prefixes and without accents or case, as the index does.
export function snippet(body: string, query: SearchQuery, words = 16): string | null {
  // Markdown marks would clash with the hit marks and show as stars: drop them first.
  body = body.replace(/\*\*|__|~~|`+/g, '')
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  // A mention (<@id>, <#id>) is one token, so a cut never leaves half of one for the reader.
  const tokens = [...body.matchAll(/<(?:@[!&]?|#)\d+>|[\p{L}\p{N}_]+/gu)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, text: fold(m[0]) }))
  if (!tokens.length) return null
  const split = (s: string) => [...fold(s).matchAll(/[\p{L}\p{N}_]+/gu)].map((m) => m[0])
  const prefixes = query.text.flatMap(split)
  const phrases = query.phrases.map(split).filter((p) => p.length)
  const hits: Array<[number, number]> = []
  for (let i = 0; i < tokens.length; i++) {
    const phrase = phrases.find((p) => p.every((w, k) => tokens[i + k]?.text === w))
    if (phrase) {
      hits.push([i, i + phrase.length - 1])
      i += phrase.length - 1
    } else if (prefixes.some((w) => tokens[i]!.text.startsWith(w))) hits.push([i, i])
  }
  const first = hits[0]?.[0] ?? 0
  const from = Math.max(0, Math.min(first - Math.floor(words / 4), tokens.length - words))
  const to = Math.min(tokens.length - 1, from + words - 1)
  // Uncut ends keep what stands before the first word and after the last one.
  let out = from > 0 ? '…' : ''
  let at = from > 0 ? tokens[from]!.start : 0
  for (const [a, b] of hits) {
    if (b < from || a > to) continue
    out += body.slice(at, tokens[a]!.start) + '**' + body.slice(tokens[a]!.start, tokens[b]!.end) + '**'
    at = tokens[b]!.end
  }
  out += to < tokens.length - 1 ? body.slice(at, tokens[to]!.end) + '…' : body.slice(at)
  return out
}

export class SearchIndex {
  // Messages created, edited or deleted since the index last wrote them. A set and not a list of
  // jobs: the index is derived from the messages, so only what each is now matters.
  private pending = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> = Promise.resolve()
  private backfilling: Promise<void> = Promise.resolve()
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
      // A new layout: the old tables go, and the space they held goes back to the disk
      // while the file is small (no index yet), before the rebuild below.
      for (const table of ['message_index', 'message_fts', 'message_mentions']) await this.db.execute(`DROP TABLE IF EXISTS ${table}`)
      await this.db.execute('VACUUM')
      await this.db.execute("DELETE FROM search_meta WHERE key = 'cursor'")
      await this.db.execute({ sql: "INSERT INTO search_meta (key, value) VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [INDEX_VERSION] })
    }
    for (const statement of SCHEMA) await this.db.execute(statement)
    await this.db.execute(DISMISSALS)
    // In the background: a rebuild of a large index must not hold up the hub's start.
    this.backfilling = this.backfill().catch((error) => console.error('[search]', error))
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const id = (data as { id?: string } | null)?.id
      if (id && (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE' || event === 'MESSAGE_DELETE')) this.queueIndex(id)
    })
  }

  // Writes what is pending, then stops. A restart's first fill only adds the messages the index
  // lacks: an edit dropped here would keep its old text in the index.
  async stop() {
    this.stopped = true
    this.unobserve?.()
    await this.backfilling
    await this.settle()
  }

  // A message was created, changed or deleted (also without a dispatch: a bulk import): the index
  // writes it soon, as it is then.
  queueIndex(messageId: string) {
    this.pending.add(messageId)
    if (!this.stopped) this.timer ??= setTimeout(() => void this.settle(), WRITE_AFTER_MS)
  }

  // Resolves when the index holds every message as it is now: the first fill done, nothing pending.
  async flush() {
    await this.backfilling
    await this.settle()
  }

  // Writes what is pending, now. One writer at a time: a call during a write waits for it, then
  // writes what came in meanwhile.
  private settle(): Promise<void> {
    this.writing = this.writing.then(() => this.writePending()).catch((error) => console.error('[search]', error))
    return this.writing
  }

  private async writePending() {
    while (this.pending.size) {
      const ids = [...this.pending].slice(0, PAGE)
      // Off the list before they are read: a change that lands during the write is pending again.
      for (const id of ids) this.pending.delete(id)
      await this.index(ids).catch(async (error) => {
        if (ids.length === 1) return console.error('[search]', error)
        // One message that cannot be indexed must not take the others with it: each on its own.
        for (const id of ids) await this.index([id]).catch((error) => console.error('[search]', error))
      })
      if (this.pending.size) await new Promise((resolve) => setImmediate(resolve))
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  // Brings the index in line with these messages as they are now, in one transaction: the rows of
  // those that exist, none for those that are gone.
  private async index(ids: string[]) {
    const rows = await this.hub.twin.prisma.message.findMany({ where: { id: { in: ids } } })
    const kept = new Set(rows.map((row) => row.id))
    const gone = ids.filter((id) => !kept.has(id)).flatMap((id) => [
      { sql: 'DELETE FROM message_index WHERE id = CAST(? AS INTEGER)', args: [id] },
      { sql: 'DELETE FROM message_fts WHERE rowid = CAST(? AS INTEGER)', args: [id] },
      { sql: 'DELETE FROM message_mentions WHERE message_id = ?', args: [id] },
    ])
    await this.db.batch([...gone, ...(await this.statementsFor(rows))], 'write')
  }

  private async backfill() {
    const cursorRow = (await this.db.execute("SELECT value FROM search_meta WHERE key = 'cursor'")).rows[0]
    let cursor = cursorRow ? String(cursorRow['value']) : ''
    for (;;) {
      // Ids first: an import already indexed what it wrote, so only the rest is loaded and written.
      const ids = (await this.hub.twin.prisma.message.findMany({ where: cursor ? { id: { gt: cursor } } : {}, orderBy: { id: 'asc' }, take: PAGE, select: { id: true } })).map((r) => r.id)
      if (ids.length === 0) break
      if (this.stopped) return
      const indexed = new Set((await this.db.execute({ sql: 'SELECT CAST(id AS TEXT) AS id FROM message_index WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', args: [JSON.stringify(ids)] })).rows.map((r) => String(r['id'])))
      const missing = ids.filter((id) => !indexed.has(id))
      if (missing.length) await this.writeMany(await this.hub.twin.prisma.message.findMany({ where: { id: { in: missing } } }))
      cursor = ids.at(-1)!
      // A rebuild of a large index runs beside people using the hub, not instead of them.
      await new Promise((resolve) => setImmediate(resolve))
      await this.db.execute({ sql: "INSERT INTO search_meta (key, value) VALUES ('cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [cursor] })
    }
  }

  // Index many messages in one transaction (imports send thousands).
  async writeMany(rows: Row[]) {
    if (rows.length) await this.db.batch(await this.statementsFor(rows), 'write')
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
    const mentioned = [...new Set([...[...`${row.content}\n${visible}`.matchAll(/<@!?(\d{5,20})>/g)].map((m) => m[1]!), ...listedMentions(row.mentions), ...everyone])].filter((id) => id !== row.authorId)
    const media = JSON.stringify(components)
    const kinds = attachments.map(fileKind)
    const voice = isVoice(row.flags)
    // A media gallery's items: videos by their type, the rest pictures.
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
          !voice && (kinds.includes('file') || media.includes('"type":13')) ? 1 : 0,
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

  // Channel ids for in: filters: a channel name or id also covers its threads.
  private async channelScope(names: string[]): Promise<string[] | null> {
    if (names.length === 0) return null
    const channels = await this.hub.twin.prisma.channel.findMany({ where: { guildId: { in: [...this.hub.guildIds] } } })
    const picked = channels.filter((c) => names.some((n) => c.id === n || (c.name ?? '').toLowerCase() === n))
    // A thread is also found by a name it had before (thread-names.ts).
    const ids = new Set([...picked.map((c) => c.id), ...names.flatMap((n) => this.hub.threadNames.everCalled(n))])
    for (const c of channels) if (c.parentId && ids.has(c.parentId)) ids.add(c.id)
    return [...ids]
  }

  // userId: whose "me" this is. channels: the channels and threads they can view; nothing else is searched.
  async search(input: string, { userId, channels, offset = 0, limit = 25, order = 'newest' }: { userId: string; channels: Set<string>; offset?: number; limit?: number; order?: 'newest' | 'oldest' }) {
    await this.settle()
    const query = parseQuery(input)
    const where: string[] = ['i.channel_id IN (SELECT value FROM json_each(?))']
    const args: Array<string | number> = [JSON.stringify([...channels])]
    const filters = where.length
    const fts = ftsExpression(query)
    if (query.from.length) {
      const users = await this.hub.twin.prisma.user.findMany()
      const ids = users
        .filter((u) => query.from.some((f) => u.id === f || u.username.toLowerCase() === f || (u.globalName ?? '').toLowerCase() === f || (f === 'me' && u.id === userId) || (f === 'bot' && u.bot)))
        .map((u) => u.id)
      where.push(`i.author_id IN (${ids.map(() => '?').join(',') || "''"})`)
      args.push(...ids)
    }
    const scope = await this.channelScope(query.in)
    if (scope) {
      where.push(`i.channel_id IN (${scope.map(() => '?').join(',') || "''"})`)
      args.push(...scope)
    }
    for (const has of query.has) {
      const test = { file: 'i.has_file = 1', image: 'i.has_image = 1', video: 'i.has_video = 1', media: '(i.has_image = 1 OR i.has_video = 1)', attachment: '(i.has_file = 1 OR i.has_image = 1 OR i.has_video = 1 OR i.has_voice = 1)', link: 'i.has_link = 1', pin: 'i.pinned = 1', pinned: 'i.pinned = 1' }[has]
      if (test) where.push(test)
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
    if (where.length === filters && !fts) return { total: 0, results: [] as Array<{ messageId: string; snippet: string | null }> }
    const clause = where.join(' AND ')
    const direction = order === 'oldest' ? 'ASC' : 'DESC'
    // With words, the full-text index drives: it yields matches in id order
    // (ids are Discord snowflakes, so time order) and stops at the page, and
    // each match is checked against the filters by primary key. Counts stop
    // at TOTAL_CAP: a common word must not make every search scan everything.
    const from = fts ? 'message_fts f JOIN message_index i ON i.id = f.rowid' : 'message_index i'
    const match = fts ? 'f.message_fts MATCH ? AND ' : ''
    const matchArgs = fts ? [fts] : []
    const total = Number((await this.db.execute({ sql: `SELECT count(*) n FROM (SELECT 1 FROM ${from} WHERE ${match}${clause} LIMIT ${TOTAL_CAP})`, args: [...matchArgs, ...args] })).rows[0]!['n'])
    const rows = await this.db.execute({
      sql: fts
        ? `SELECT CAST(i.id AS TEXT) AS message_id FROM ${from} WHERE ${match}${clause} ORDER BY f.rowid ${direction} LIMIT ? OFFSET ?`
        : `SELECT CAST(i.id AS TEXT) AS message_id FROM ${from} WHERE ${clause} ORDER BY i.ts ${direction}, i.id ${direction} LIMIT ? OFFSET ?`,
      args: [...matchArgs, ...args, Math.min(limit, 50), offset],
    })
    const ids = rows.rows.map((r) => String(r['message_id']))
    const texts = new Map(fts && ids.length ? (await this.hub.twin.prisma.message.findMany({ where: { id: { in: ids } } })).map((m) => [m.id, bodyOf(m).body]) : [])
    return { total, ...(total >= TOTAL_CAP && { total_capped: true }), results: ids.map((id) => ({ messageId: id, snippet: fts && texts.has(id) ? snippet(texts.get(id)!, query) : null })) }
  }

  // Mentions of a user in channels they can view, newest first: every unread
  // one (what the badges count), then read ones from the last `days`.
  async mentions(userId: string, channels: Set<string>, read: Record<string, string>, { days = 14, limit = 100 }: { days?: number; limit?: number } = {}) {
    await this.settle()
    const rows = await this.db.execute({
      sql: `SELECT message_id, channel_id, ts FROM message_mentions WHERE user_id = ? AND channel_id IN (SELECT value FROM json_each(?)) AND ${NOT_CARRIER} AND ${NOT_DISMISSED} ORDER BY ts DESC`,
      args: [userId, JSON.stringify([...channels])],
    })
    const since = Date.now() - days * DAY
    return rows.rows
      .map((r) => ({ messageId: String(r['message_id']), channelId: String(r['channel_id']), ts: Number(r['ts']) }))
      .filter((m) => compareSnowflakes(m.messageId, read[m.channelId] ?? '') > 0 || m.ts >= since)
      .slice(0, limit)
  }

  // Unread mentions of a user per channel, against their read positions.
  async mentionCounts(userId: string, read: Record<string, string>, channels: Set<string>): Promise<Record<string, number>> {
    await this.settle()
    const rows = await this.db.execute({ sql: `SELECT message_id, channel_id FROM message_mentions WHERE user_id = ? AND ${NOT_CARRIER} AND ${NOT_DISMISSED}`, args: [userId] })
    const counts: Record<string, number> = {}
    for (const r of rows.rows) {
      const channel = String(r['channel_id'])
      if (channels.has(channel) && compareSnowflakes(String(r['message_id']), read[channel] ?? '') > 0) counts[channel] = (counts[channel] ?? 0) + 1
    }
    return counts
  }
  // Dismisses a person's mentions (or brings them back): the messages named, every mention in one
  // chat, or every mention older than a message, in one server if named. Only in chats they can
  // see. Answers the message ids it touched, so an undo can name exactly those.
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
    // In pieces: a clear of years of mentions is thousands of rows.
    for (let i = 0; i < picked.length; i += 200) {
      const piece = picked.slice(i, i + 200)
      await this.db.batch(piece.map((m) => (restore ? { sql: 'DELETE FROM mention_dismissals WHERE user_id = ? AND message_id = ?', args: [userId, m.id] } : { sql: 'INSERT OR IGNORE INTO mention_dismissals (user_id, message_id, channel_id, at) VALUES (?, ?, ?, ?)', args: [userId, m.id, m.channel, at] })), 'write')
    }
    if (!restore) return picked.map((m) => m.id)
    // Brought back: only those that still mention them (a mention edited out of its message since
    // has nothing to come back; its dismissal is forgotten all the same).
    const still = new Set<string>()
    for (let i = 0; i < picked.length; i += 200) {
      const piece = picked.slice(i, i + 200).map((m) => m.id)
      for (const r of (await this.db.execute({ sql: `SELECT message_id FROM message_mentions WHERE user_id = ? AND message_id IN (${piece.map(() => '?').join(',')})`, args: [userId, ...piece] })).rows) still.add(String(r['message_id']))
    }
    return picked.map((m) => m.id).filter((id) => still.has(id))
  }

  // A message is gone: so is what was kept about its mention.
  async forgetDismissals(messageIds: string[]) {
    for (let i = 0; i < messageIds.length; i += 200) await this.db.execute({ sql: `DELETE FROM mention_dismissals WHERE message_id IN (${messageIds.slice(i, i + 200).map(() => '?').join(',')})`, args: messageIds.slice(i, i + 200) })
  }
}
