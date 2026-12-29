// Soft links between sessions: one thread naming another (a thread link, a
// <#mention>, `--thread <id>`, or an OpenCode session ID that Kimaki maps to a
// thread). Two threads that name each other are liaising; a thread started by
// `kimaki send --parent-session` was spawned by its parent. Derived from the
// messages, never stored, so it heals itself as history changes.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readable, THREAD_TYPES, type View } from './access.ts'
import type { Hub } from './hub.ts'
import { theirKimaki } from './discord/login.ts'
import { kimakiDbMade } from './kimaki-db.ts'
import { PLAIN_MAX, plainText } from './sessions.ts'
import { envelopeSource, RELAY_FOOTER, sourceLines, withoutLines } from './writers.ts'
import { CHAT_LINKS } from './chat-link.ts'
import { fromFriend } from './writer-in.ts'
import { displayText } from './hidden-words.ts'
import { cutText, hideSpoilers } from './spoiler-text.ts'
import { cutTo } from './signs.ts'

/** `friend`: the agent of a friend with a Vocorum of their own; `id` is the chat with him. */
export type LinkKind = 'liaison' | 'friend' | 'spawned' | 'parent' | 'mentions' | 'mentioned'
// The last message between two sessions, as one line: where it was written, by whom, and when.
export type Exchange = { messageId: string; channelId: string; authorId: string; at: string; text: string }
// `out` and `in`: when this session last named the other, and the other last named it.
export type Link = { id: string; kind: LinkKind; count: number; last: string; messageId: string; messageChannelId: string; out?: string; in?: string; exchange?: Exchange; name?: string }
export type Ref = { thread?: string; session?: string; parent?: boolean }

const SESSION = /\bses_[A-Za-z0-9]{24,28}\b/g
const THREAD_REFS = [CHAT_LINKS, /<#(\d{17,20})>/g, /--(?:thread|session)[= ]['"]?(\d{17,20})/g, /kimaki session (?:read|wait|url|archive) ['"]?(\d{17,20})/g]
const PARENT = /parentSessionId: ['"]?(ses_[A-Za-z0-9]{24,28})/g

function when(value: unknown): string {
  const n = typeof value === 'number' ? value : Number(value)
  const date = Number.isFinite(n) && n > 0 ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(value).replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(String(value)) ? '' : 'Z'))
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

type Candidate = { channelId: string; text: Ref[]; embeds: Ref[]; at: string }

export function extractRefs(content: string, embeds: string): Ref[] {
  const refs: Ref[] = []
  for (const re of THREAD_REFS) for (const m of content.matchAll(re)) refs.push({ thread: m[1]! })
  // Where a prompt from another thread or computer comes from, under it or in its envelope (writers.ts).
  for (const { thread } of sourceLines(content)) if (thread) refs.push({ thread })
  const envelope = envelopeSource(embeds)
  if (envelope?.thread) refs.push({ thread: envelope.thread })
  else if (envelope?.session) refs.push({ session: envelope.session })
  for (const m of content.matchAll(SESSION)) refs.push({ session: m[0] })
  if (embeds.includes('parentSessionId')) for (const m of embeds.matchAll(PARENT)) refs.push({ session: m[1]!, parent: true })
  return refs
}

// Kimaki keeps thread ↔ session in its SQLite; read every data dir we can see.
export function kimakiDirs(root: string): string[] {
  return (process.env['VOCORUM_KIMAKI_DIRS']?.split(':').filter(Boolean) ?? [path.join(root, 'kimaki-data'), theirKimaki()]).filter((dir) => fs.existsSync(dir))
}

function kimakiDatabases(root: string): string[] {
  const dirs = kimakiDirs(root)
  return dirs.flatMap((dir) => ['kimaki.db', 'discord-sessions.db'].map((f) => path.join(dir, f))).filter((f) => (f.endsWith('kimaki.db') ? kimakiDbMade(f) : fs.existsSync(f)))
}

// Every message that can hold a reference, in pages.
const NAMING = `SELECT id, channelId, authorId, content, embeds, extra, timestamp FROM Message WHERE id > ? AND (content LIKE '%ses!_%' ESCAPE '!' OR content LIKE '%/channels/%' OR content LIKE '%<#%'
  OR content LIKE '%--thread%' OR content LIKE '%kimaki session%' OR embeds LIKE '%parentSessionId%' OR embeds LIKE '%${RELAY_FOOTER}%') ORDER BY id LIMIT 1000`

type Row = { from: string; to: string; parent: boolean; messageId: string; at: string }

export class Links {
  private byMessage = new Map<string, Row[]>()
  private sessionThread = new Map<string, string>()
  private threads = new Set<string>()
  private refresh: NodeJS.Timeout | null = null
  private ready: Promise<void> | null = null
  // Kimaki's list has been read: soon after the start, long before every message has.
  private named: Promise<void> | null = null
  private scanned = false
  private scanning: Promise<void> | null = null
  // Messages whose words changed or that went while the pages are read: what a page says of them is old.
  private passed = new Set<string>()
  // Sessions named in a message that no Kimaki here knows, for the next look; and those a look did
  // not find: they run on other machines, and the refresh below finds one that comes later.
  private unknown = new Set<string>()
  private elsewhere = new Set<string>()
  private soon: NodeJS.Timeout | null = null
  private looking: Promise<void> = Promise.resolve()

  private notify: NodeJS.Timeout | null = null
  private lastCounts = ''

  constructor(
    private readonly hub: Hub,
    private readonly emit: (counts: Record<string, number>) => void = () => {},
  ) {}

  // Coalesced: tell clients the link counts changed so open views reload theirs.
  /** The chats with friends whose agents a thread asked: known to the hub's owner alone. */
  friends: () => Iterable<[thread: string, chat: string]> = () => []

  changed() {
    if (this.notify) return
    this.notify = setTimeout(() => {
      this.notify = null
      const counts = this.counts()
      const key = JSON.stringify(counts)
      if (counts && key !== this.lastCounts) this.emit(counts)
      this.lastCounts = key
    }, 300)
    this.notify.unref()
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  start() {
    this.named = this.loadNames().catch(() => {})
    this.ready = this.named.then(() => this.reindex()).catch(() => {})
    this.refresh = setInterval(() => void this.loadSessions().catch(() => {}), 60_000)
    this.refresh.unref()
    return this.ready
  }

  stop() {
    if (this.refresh) clearInterval(this.refresh)
    if (this.notify) clearTimeout(this.notify)
    if (this.soon) clearTimeout(this.soon)
  }

  // Links Kimaki keeps itself (its session_links table), as pairs of session IDs.
  private kimakiLinks: Array<{ from: string; to: string; toThread?: string; at: string }> = []

  // One look at a time, so that an earlier one never replaces what a later one found.
  private async loadSessions() {
    const look = this.looking.then(() => this.look())
    this.looking = look.then(() => {}, () => {})
    if ((await look) || !this.scanned) await this.reindex()
  }

  // A session Kimaki only just started is not in its database yet. One look for all that are
  // named meanwhile: a message that is still being written names the same one in each edit.
  private lookSoon(sessions: string[]) {
    const fresh = sessions.filter((id) => !this.sessionThread.has(id) && !this.elsewhere.has(id))
    for (const id of fresh) this.unknown.add(id)
    if (!fresh.length || this.soon) return
    this.soon = setTimeout(() => {
      this.soon = null
      void this.loadSessions().catch(() => {})
    }, 3000)
    this.soon.unref()
  }

  private async look() {
    const sought = [...this.unknown]
    this.unknown.clear()
    const map = new Map<string, string>()
    const pairs: Array<{ from: string; to: string; toThread?: string; at: string }> = []
    for (const file of kimakiDatabases(this.hub.options.paths.root)) {
      let db: DatabaseSync | undefined
      try {
        db = new DatabaseSync(file, { readOnly: true })
        for (const row of db.prepare('SELECT thread_id, session_id FROM thread_sessions').all()) map.set(String(row['session_id']), String(row['thread_id']))
        // Kimaki records parent links from its own footer too, so only send, mention and manual links count here.
        // Cross-machine rows name the far side by thread (linked_thread_id, or "thread:<id>" before its session is known).
        const columns = db.prepare("SELECT name FROM pragma_table_info('session_links')").all().map((c) => c['name'])
        const links = columns.length ? db.prepare(`SELECT session_id, linked_session_id, ${columns.includes('linked_thread_id') ? 'linked_thread_id' : 'NULL AS linked_thread_id'}, last_contact_at, created_at FROM session_links WHERE source != 'parent'`).all() : []
        for (const row of links) {
          const linked = String(row['linked_session_id'])
          const thread = row['linked_thread_id'] ? String(row['linked_thread_id']) : linked.startsWith('thread:') ? linked.slice(7) : undefined
          pairs.push({ from: String(row['session_id']), to: linked, toThread: thread, at: when(row['last_contact_at'] ?? row['created_at']) })
        }
      } catch {
        // Not a Kimaki database, or an older schema: skip it.
      } finally {
        db?.close()
      }
    }
    const changed = map.size !== this.sessionThread.size || [...map].some(([k, v]) => this.sessionThread.get(k) !== v) || JSON.stringify(pairs) !== JSON.stringify(this.kimakiLinks)
    this.sessionThread = map
    this.kimakiLinks = pairs
    for (const id of sought) if (!map.has(id)) this.elsewhere.add(id)
    return changed
  }

  private async loadNames() {
    this.threads = new Set((await this.prisma.channel.findMany({ where: { guildId: { in: [...this.hub.guildIds] }, type: { in: [...THREAD_TYPES] } }, select: { id: true } })).map((c) => c.id))
    await this.look()
  }

  // An agent talks there (agent-chats.ts).
  private known(id: string) {
    return this.threads.has(id) || this.hub.agentChats.machineOf(id) !== null
  }

  /** A channel became one conversation, or is none any more: what points at it counts, or no longer does. */
  async chatsChanged() {
    await this.named
    await this.reindex()
  }

  // Messages with references: only the references are kept (from the text and
  // from embeds, apart, so an edit of one keeps the other), never the text.
  private candidates = new Map<string, Candidate>()

  private async reindex() {
    if (!this.scanned) await (this.scanning ??= this.scan().finally(() => (this.scanning = null)))
    this.byMessage.clear()
    for (const [id, m] of this.candidates) this.index(id, m)
    // Kimaki's own links ride along under a synthetic key: no message to jump to.
    const rows: Row[] = []
    for (const pair of this.kimakiLinks) {
      const from = this.sessionThread.get(pair.from)
      const to = pair.toThread ?? this.sessionThread.get(pair.to)
      if (from && to && from !== to && this.known(from) && this.known(to)) rows.push({ from, to, parent: false, messageId: '', at: pair.at })
    }
    if (rows.length) this.byMessage.set('kimaki:session_links', rows)
    this.changed()
  }

  private async scan() {
    for (let after = ''; ; ) {
      const rows = await this.hub.twin.readBeside<{ id: string; channelId: string; authorId: string; content: string; embeds: string; extra: string | null; timestamp: string }>(NAMING, [after])
      for (const r of rows) {
        if (this.passed.has(r.id) || fromFriend(r.extra) || this.hub.friends.is(r.authorId)) continue
        const candidate = { channelId: r.channelId, text: extractRefs(r.content, '[]'), embeds: extractRefs('', r.embeds), at: when(r.timestamp) }
        if (candidate.text.length || candidate.embeds.length) this.candidates.set(r.id, candidate)
      }
      if (rows.length < 1000) break
      after = rows.at(-1)!.id
    }
    this.scanned = true
    this.passed.clear()
  }

  private index(messageId: string, m: Candidate) {
    const rows: Row[] = []
    for (const ref of [...m.text, ...m.embeds]) {
      const to = ref.thread ?? this.sessionThread.get(ref.session!)
      if (!to || to === m.channelId || !this.known(to)) continue
      rows.push({ from: m.channelId, to, parent: !!ref.parent, messageId, at: m.at })
    }
    if (rows.length) this.byMessage.set(messageId, rows)
    else this.byMessage.delete(messageId)
  }

  whenReady() {
    return this.ready ?? Promise.resolve()
  }

  // Every Kimaki session whose thread is on this hub, for session-ID chips.
  async sessionThreads(): Promise<Record<string, string>> {
    await this.named
    return Object.fromEntries([...this.sessionThread].filter(([, thread]) => this.known(thread)))
  }

  // The thread of a Kimaki session, if that thread is on this hub.
  threadOf(sessionId: string): string | undefined {
    const thread = this.sessionThread.get(sessionId)
    return thread && this.known(thread) ? thread : undefined
  }

  // Called for each dispatch; cheap when the message has no references.
  observe(event: string, data: any) {
    if (event === 'THREAD_CREATE' && data?.id) this.threads.add(data.id)
    const message = event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE'
    if (!this.scanned && data?.id && (event === 'MESSAGE_DELETE' || (message && typeof data.content === 'string'))) this.passed.add(data.id)
    if (event === 'MESSAGE_DELETE' && data?.id) {
      this.candidates.delete(data.id)
      if (this.byMessage.delete(data.id)) this.changed()
      return
    }
    // Words from another Vocorum name nothing here, whatever they look like.
    if (!message || !data?.id || !data.channel_id || data.author?.writer?.friend || this.hub.friends.is(data.author?.id)) return
    const known = this.candidates.get(data.id)
    const text = typeof data.content === 'string' ? extractRefs(data.content, '[]') : (known?.text ?? [])
    const embeds = data.embeds ? extractRefs('', JSON.stringify(data.embeds)) : (known?.embeds ?? [])
    if (!text.length && !embeds.length && !known) return
    const m: Candidate = { channelId: data.channel_id, text, embeds, at: data.timestamp ?? known?.at ?? new Date().toISOString() }
    this.candidates.set(data.id, m)
    this.lookSoon([...text, ...embeds].flatMap((r) => r.session ?? []))
    this.index(data.id, m)
    this.changed()
  }

  // A link is what messages say, so only those in threads that may be read (`readable`) make one.
  async of(threadId: string, readable: Set<string>): Promise<Link[]> {
    await this.ready
    const out = new Map<string, { to: Row[]; from: Row[] }>()
    for (const rows of this.byMessage.values())
      for (const r of rows) {
        if (!readable.has(r.from)) continue
        if (r.from === threadId) (out.get(r.to) ?? out.set(r.to, { to: [], from: [] }).get(r.to)!).to.push(r)
        else if (r.to === threadId) (out.get(r.from) ?? out.set(r.from, { to: [], from: [] }).get(r.from)!).from.push(r)
      }
    const links: Link[] = []
    for (const [id, { to, from }] of out) {
      const all = [...to, ...from].sort((a, b) => (Number(Boolean(b.messageId)) - Number(Boolean(a.messageId))) || (a.at < b.at ? 1 : -1))
      const last = [...to, ...from].reduce((max, r) => (r.at > max ? r.at : max), '')
      const kind: LinkKind = to.length && from.length ? 'liaison' : to.some((r) => r.parent) ? 'parent' : from.some((r) => r.parent) ? 'spawned' : to.length ? 'mentions' : 'mentioned'
      const newest = (rows: Row[]) => rows.reduce<string | undefined>((max, r) => (!max || r.at > max ? r.at : max), undefined)
      links.push({ id, kind, count: all.length, last, messageId: all[0]!.messageId, messageChannelId: all[0]!.from, out: newest(to), in: newest(from) })
    }
    await this.exchanges(links)
    const rank: Record<LinkKind, number> = { liaison: 0, friend: 1, parent: 2, spawned: 3, mentions: 4, mentioned: 5 }
    return links.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.last < b.last ? 1 : -1))
  }

  // The last message between each pair, read in one query: one line of it, with thread links
  // and session IDs turned into channel mentions the app names.
  private async exchanges(links: Link[]) {
    const ids = links.map((l) => l.messageId).filter(Boolean)
    if (!ids.length) return
    const found = new Map((await this.prisma.message.findMany({ where: { id: { in: ids } }, select: { id: true, channelId: true, authorId: true, content: true, timestamp: true } })).map((m) => [m.id, m]))
    for (const link of links) {
      const m = found.get(link.messageId)
      if (!m) continue
      const named = hideSpoilers(displayText(cutText(withoutLines(m.content), PLAIN_MAX)))
        .replace(CHAT_LINKS, '<#$1>')
        .replace(SESSION, (id) => (this.sessionThread.get(id) ? `<#${this.sessionThread.get(id)}>` : 'another session'))
      const line = plainText(named.split('\n').find((l) => l.trim() && !/^-# /.test(l.trim())) ?? named)
      link.exchange = { messageId: m.id, channelId: m.channelId, authorId: m.authorId, at: m.timestamp.toISOString(), text: line.length > 160 ? `${cutTo(line, 159)}…` : line }
    }
  }

  // Every thread's link count, for the sidebar. Null until every message was read after a start: the
  // app keeps what it has and is told then (changed), so its first page does not wait seconds for it.
  /** How many others each thread has; `view`: of those this person may see, as the list itself (`of`, client-api.ts). */
  counts(view?: View): Record<string, number> | null {
    if (!this.scanned) return null
    const pairs = new Set<string>(), may = view && readable(view)
    for (const rows of this.byMessage.values()) for (const r of rows) if (!view || (may!.has(r.from) && view.listed.has(r.to))) pairs.add(r.from < r.to ? `${r.from}:${r.to}` : `${r.to}:${r.from}`)
    if (!view) for (const [thread, chat] of this.friends()) pairs.add(`${thread}:${chat}`)
    const counts: Record<string, number> = {}
    for (const pair of pairs) for (const id of pair.split(':')) counts[id] = (counts[id] ?? 0) + 1
    return counts
  }
}
