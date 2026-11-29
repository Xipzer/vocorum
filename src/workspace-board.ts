// One bot-owned markdown document per thread. Only authenticated channel writes can
// publish it; reading history, mirroring a message and opening a panel never publish.
import fs from 'node:fs'
import path from 'node:path'
import type { APIAttachment, APIMessage } from 'discord-api-types/v10'
import type { ChannelMessageWrite } from 'discord-digital-twin/src/server'
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import { BLOCK_BYTES, BOARD_BYTES, BOARD_TOTAL_BYTES, BOARD_VERSIONS, LIVE_KINDS, actionCustomId, admit, blockText, findBlock, mapStrings, parseBlock, splitBoard, withLive, type Block, type Parsed } from './board-blocks.ts'
import { NAMED_SECRET, SECRET_NAME, SECRET_PATTERNS } from './discord/local.ts'
import type { Hub } from './hub.ts'

export const BOARD_FILE = 'board.panel.md'
export const BOARD_UPLOAD = 'panel:board'
const BYTES = BOARD_BYTES
const LIMIT = `Board exceeds ${BYTES / 1024} KiB`
const THREADS = [10, 11, 12]
const isBoard = (a: APIAttachment) => a.filename === BOARD_FILE
const validVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

function reject(status: number, message: string): never {
  throw Response.json({ message }, { status })
}

const ASSIGNMENT = `(?:export[ \\t]+)?${SECRET_NAME}[ \\t]*=`
// A line that assigns a secret, also as an added, removed or context line of a diff.
// Each character of the indent has one way to match (the first class takes every space and
// tab), so a long run of spaces is read once and not once per way of splitting it.
const SECRET_LINE = new RegExp(`^[ \\t]*(?:[+\\-][ \\t]*)?${ASSIGNMENT}[^\\n]*`, 'gmi')
// The same inside raw JSON text, where a line starts after a quote or an escaped newline.
// The match stops before the closing quote or the next escape, so the JSON stays valid.
const SECRET_JSON = new RegExp(`((?:"|\\\\n)[ \\t]*(?:[+\\-][ \\t]*)?)${ASSIGNMENT}(?:[^"\\\\\\n]|\\\\[^n])*`, 'gi')

function mask(text: string) {
  // The import scanner flags the PEM header; here we must also remove the material.
  let safe = text.replace(/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, '[redacted]')
  safe = safe.replace(SECRET_LINE, '[redacted]')
  // Boards use the whole-part names (monkey=… stays); the scanner's wider env_secret is for its rotate list.
  for (const [kind, regex] of Object.entries(SECRET_PATTERNS)) safe = safe.replace(kind === 'env_secret' ? NAMED_SECRET : regex, '[redacted]')
  return safe
}

// Raw JSON text before parsing. A PEM block that spans strings is cut from BEGIN to END,
// which leaves the JSON balanced; one without an END takes the rest and fails to parse.
const maskJson = (raw: string) => mask(raw.replace(SECRET_JSON, '$1[redacted]'))

// One typed block: its raw JSON is masked, validated, masked field by field (so an escaped or
// diff-prefixed secret is caught after decoding) and validated again. A block the masking
// changed is marked redacted. `raw` is the masked JSON, for a block that stays text.
function cleanBlock(kind: string, body: string): { parsed: Parsed; raw: string } {
  const raw = maskJson(body)
  const first = parseBlock(kind, raw)
  if (!('block' in first)) return { parsed: first, raw }
  let changed = raw !== body
  const masked = mapStrings(first.block, (s) => { const m = mask(s); if (m !== s) changed = true; return m })
  return { parsed: parseBlock(kind, JSON.stringify({ ...masked, kind: undefined, ...(changed && { redacted: true }) })), raw }
}

// Typed blocks are cleaned and stored in canonical form. A block that fails stays text,
// masked as text. Blocks are never a reason to refuse a publish.
function maskBlocks(markdown: string) {
  const state = { blocks: 0, ids: new Set<string>() }
  return splitBoard(markdown).map((segment) => {
    if (!segment.fence) return mask(segment.text)
    const { parsed, raw } = cleanBlock(segment.fence.kind, segment.fence.body)
    const asText = () => mask(segment.text.slice(0, segment.text.indexOf('\n'))) + '\n' + raw + '\n' + mask(segment.text.slice(segment.text.lastIndexOf('\n') + 1))
    const again = admit(parsed, state)
    return 'block' in again ? blockText(again.block) : asText()
  }).join('\n')
}

// The header a stored version would carry, for the size of a board with live blocks in it.
const headerOf = (title: string, v: number) => `---\npanel: board\ntitle: ${JSON.stringify(title)}\nv: ${v}\n---\n`

function parse(data: Buffer) {
  if (data.length > BYTES) reject(413, LIMIT)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n/g, '\n') } catch { return reject(400, 'Board must be UTF-8') }
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) reject(400, 'Invalid board text')
  const header = /^---\n([\s\S]{1,1024}?)\n---(?:\n|$)/.exec(text)
  if (!header) reject(400, 'A board header is required')
  const fields = new Map<string, string>()
  for (const line of header[1]!.split('\n')) {
    const field = /^(panel|title|v|open):[ \t]*(.+?)\s*$/.exec(line)
    if (!field || fields.has(field[1]!)) reject(400, 'Invalid board header')
    fields.set(field[1]!, field[2]!)
  }
  const v = Number(fields.get('v'))
  if (fields.get('panel') !== 'board' || !/^[1-9]\d*$/.test(fields.get('v') ?? '') || !validVersion(v)) reject(400, 'Invalid board slot or version')
  // `open: true` asks a person's desktop app to show this version once, if they are in the thread.
  if (fields.has('open') && fields.get('open') !== 'true' && fields.get('open') !== 'false') reject(400, 'Invalid board header')
  const open = fields.get('open') === 'true'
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
  return { v, title: safeTitle, markdown, open, clean: prefix + markdown }
}

// Scrub the carrier itself before AttachmentStore can make it downloadable. Do not
// follow paths or URLs supplied in front matter or message metadata.
export function safeBoardUpload(data: Buffer) {
  const clean = Buffer.from(parse(data).clean)
  if (clean.length > BYTES) reject(413, LIMIT)
  return clean
}

type Pending = { thread: string; v: number; block: string; option: string; user: string; at: string; state: 'waiting' | 'failed' }
// How long a choice the bot did not acknowledge is shown as failed before it goes.
export const ACTION_FAILED_MS = 5000

export class WorkspaceBoards {
  private pending = new Map<string, Promise<unknown>>()
  constructor(private readonly hub: Hub) {}
  private get db() { return this.hub.store.db }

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
    ])
  }

  // Partial updates per thread in the last second, for the rate limit.
  private ticks = new Map<string, number[]>()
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
    return row?.guildId && this.hub.guildIds.has(row.guildId) && THREADS.includes(row.type) ? row : null
  }

  async canRead(userId: string, thread: string) {
    return Boolean(await this.thread(thread)) && await this.hub.access.can(userId, thread, P.READ_MESSAGE_HISTORY)
  }

  // The accepted carrier among these messages: only the board message a thread's writer
  // published, never any other message that happens to hold a file of that name.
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

  async read(thread: string, device: string) {
    const [head, versions, seen, live, open, choices] = await this.db.batch([
      { sql: 'SELECT thread AS thread_id,message AS message_id,machine,v FROM panels WHERE thread=?', args: [thread] },
      { sql: 'SELECT v,title,markdown,updated_at FROM panel_versions WHERE thread=? ORDER BY v', args: [thread] },
      { sql: 'SELECT v FROM panel_seen WHERE device=? AND thread=?', args: [device, thread] },
      { sql: 'SELECT b.id,b.text FROM panel_blocks b JOIN panels p ON p.thread=b.thread AND p.v=b.v WHERE b.thread=?', args: [thread] },
      { sql: 'SELECT v FROM panel_open WHERE thread=?', args: [thread] },
      { sql: 'SELECT v,block,option,user AS user_id,at FROM panel_choices WHERE thread=? ORDER BY v,block', args: [thread] },
    ], 'read')
    const row = head!.rows[0]
    if (!row) return { board: null, seen_version: null }
    const opened = new Set(open!.rows.map(r => Number(r.v)))
    const { v, ...board } = row
    return {
      board: {
        ...board,
        versions: versions!.rows.map((r): Record<string, unknown> => {
          const waiting = [...this.choosing.values()].filter(p => p.thread === thread && p.v === Number(r.v)).map(p => ({ block: p.block, option: p.option, user_id: p.user, at: p.at, state: p.state }))
          return { ...r, ...(opened.has(Number(r.v)) && { open: true }), choices: choices!.rows.filter(c => Number(c.v) === Number(r.v)).map(({ v: _, ...c }) => c), ...(waiting.length && { pending: waiting }) }
        }),
        // Blocks of the latest version replaced since it was published, by block id.
        live: { v: Number(v), blocks: Object.fromEntries(live!.rows.map(r => [String(r.id), String(r.text)])) },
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
    await this.db.batch(['panels', 'panel_versions', 'panel_seen', 'panel_blocks', 'panel_open', 'panel_choices'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [thread] })))
    for (const r of old.rows) await this.discard(String(r.attachment))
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
  // that is everyone or no longer known), under the rule of the channel routes.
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
      const { rows } = await this.db.execute({ sql: 'SELECT v FROM panels WHERE thread=? AND message=?', args: [thread, message] })
      if (rows[0]) { await this.clear(thread); this.changed(thread, Number(rows[0].v)) }
    })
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
    if (!carrier) return write()
    const id = m.channelId, author = m.authorId
    return this.serial(id, async () => {
      const { machine: writer, head } = await this.writable(machine, id, author)
      if (head && m.edit && head.message !== m.messageId) reject(409, 'Edit the existing board message')
      if (m.attachments.filter(isBoard).length > 1) reject(400, 'Use one board attachment')
      if (!board.length) {
        const msg = await write()
        if (head && !m.attachments.some(isBoard)) { await this.clear(id); this.changed(id, Number(head.v)) }
        return msg
      }
      const upload = board[0]!
      // readMessageBody supplies freshly minted IDs only for actual multipart bytes.
      const row = /^\d{1,20}$/.test(upload.id) && await this.hub.store.getAttachment(upload.id)
      if (!row || row.uploadedBy !== BOARD_UPLOAD || row.filename !== BOARD_FILE || row.size > BYTES) reject(400, 'A local board attachment is required')
      const file = path.join(this.hub.options.paths.attachments, upload.id, BOARD_FILE)
      const fd = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)).catch(() => null)
      if (!fd) reject(400, 'Board file unavailable')
      let doc: ReturnType<typeof parse>
      try {
        const stat = await fd.stat()
        if (!stat.isFile() || stat.size !== row.size || stat.size > BYTES) reject(400, 'Invalid local board attachment')
        const buf = Buffer.alloc(stat.size + 1)
        if ((await fd.read(buf, 0, buf.length, 0)).bytesRead !== stat.size) reject(400, 'Board file changed')
        doc = parse(buf.subarray(0, stat.size))
      } finally { await fd.close() }
      if (head && doc.v <= Number(head.v)) {
        const prev = (await this.db.execute({ sql: 'SELECT title,markdown,EXISTS(SELECT 1 FROM panel_open o WHERE o.thread=p.thread AND o.v=p.v) AS open FROM panel_versions p WHERE thread=? AND v=?', args: [id, doc.v] })).rows[0]
        if (doc.v !== Number(head.v) || prev?.title !== doc.title || prev?.markdown !== doc.markdown || Boolean(prev?.open) !== doc.open) reject(409, 'Stale or conflicting board version')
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
        ...(head ? [] : ['panel_open', 'panel_choices'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [id] }))),
        { sql: 'INSERT INTO panels VALUES(?,?,?,?,?) ON CONFLICT(thread) DO UPDATE SET v=excluded.v', args: [id, writer, author, m.messageId, doc.v] },
        { sql: 'INSERT INTO panel_versions VALUES(?,?,?,?,?,?)', args: [id, doc.v, doc.title, doc.markdown, updated, upload.id] },
        ...stale.flatMap(r => ['panel_versions', 'panel_open', 'panel_choices'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=? AND v=?`, args: [id, Number(r.v)] }))),
        // A new version carries the writer's latest blocks: live replacements of the last one go.
        { sql: 'DELETE FROM panel_blocks WHERE thread=?', args: [id] },
        ...(doc.open ? [{ sql: 'INSERT OR IGNORE INTO panel_open VALUES(?,?)', args: [id, doc.v] }] : []),
      ])
      if (!m.edit) await this.unlisted(id, msg.id)
      this.changed(id, doc.v, doc.open)
      for (const r of stale) await this.discard(String(r.attachment))
      return msg
    }).finally(async () => { for (const upload of board) await this.discard(upload.id) })
  }

  // PUT /api/v10/channels/{thread}/board/blocks/{id}: the writer replaces one live block of the
  // latest version. Validated, masked and capped as a publish; kept beside the version (never a
  // new version), sent to readers, and never to Discord or the carrier.
  async updateBlock(machine: string | undefined, authorId: string, thread: string, id: string, read: (limit: number) => Promise<Buffer>) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(id)) reject(404, 'Unknown block')
    const head = (await this.db.execute({ sql: 'SELECT * FROM panels WHERE thread=?', args: [thread] })).rows[0]
    if (!head) reject(404, 'This thread has no board')
    if (!machine || head.machine !== machine || head.author !== authorId) reject(403, 'Board belongs to another bot')
    const channel = await this.thread(thread)
    if (!channel || channel.archived || channel.locked) reject(403, 'Thread is closed')
    this.limit(thread)
    let body: unknown
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read(BLOCK_BYTES + 1024))) } catch (error) { if (error instanceof Response) throw error; reject(400, 'Body must be JSON') }
    const { v, block } = (body && typeof body === 'object' ? body : {}) as { v?: unknown; block?: unknown }
    if (!validVersion(v)) reject(400, 'v must be a positive integer')
    if (!block || typeof block !== 'object' || Array.isArray(block)) reject(400, 'block must be an object')
    const { kind, ...rest } = block as Record<string, unknown>
    if (typeof kind !== 'string') reject(400, 'block.kind is required')
    if (rest['id'] !== id) reject(400, 'block.id must match the path')
    return this.serial(thread, async () => {
      const latest = (await this.db.execute({ sql: 'SELECT p.v,v.title,v.markdown FROM panels p JOIN panel_versions v ON v.thread=p.thread AND v.v=p.v WHERE p.thread=?', args: [thread] })).rows[0]
      if (!latest || Number(latest.v) !== v) reject(409, `Board is at v${latest?.v ?? 0}; publish or update that version`)
      const stored = findBlock(String(latest.markdown), id)
      if (!stored) reject(404, 'Unknown block')
      // The kind is fixed by the published version; changing it takes a publish.
      if (stored.kind !== kind) reject(409, `Block ${id} is a ${stored.kind} block; publish the board to change its kind`)
      if (!LIVE_KINDS.has(stored.kind)) reject(400, `Only ${[...LIVE_KINDS].join(', ')} blocks update live`)
      const { parsed } = cleanBlock(kind, JSON.stringify(rest))
      if (!('block' in parsed)) reject(400, parsed.invalid)
      const text = blockText(parsed.block)
      const live = Object.fromEntries((await this.db.execute({ sql: 'SELECT id,text FROM panel_blocks WHERE thread=? AND v=?', args: [thread, v] })).rows.map(r => [String(r.id), String(r.text)]))
      live[id] = text
      if (Buffer.byteLength(headerOf(String(latest.title), v) + withLive(String(latest.markdown), live)) > BYTES) reject(413, LIMIT)
      const at = new Date().toISOString()
      await this.db.execute({ sql: 'INSERT INTO panel_blocks VALUES(?,?,?,?,?) ON CONFLICT(thread,id) DO UPDATE SET v=excluded.v,text=excluded.text,updated_at=excluded.updated_at', args: [thread, v, id, text, at] })
      const d = { thread_id: thread, slot: 'board', v, id, text }
      this.hub.events.send('PANEL_BLOCK', d, { channelId: thread, shape: async user => await this.canRead(user, thread) ? d : null })
      return { v, id, updated_at: at, ...(parsed.block.redacted && { redacted: true }) }
    })
  }

  // Four partial updates per thread per second, as Discord answers: 429 with retry_after.
  private limit(thread: string) {
    const now = Date.now(), recent = (this.ticks.get(thread) ?? []).filter(t => now - t < 1000)
    if (recent.length >= 4) {
      const retry = (1000 - (now - recent[0]!)) / 1000
      throw Response.json({ message: 'You are being rate limited.', retry_after: retry, global: false }, { status: 429, headers: { 'retry-after': String(Math.ceil(retry)) } })
    }
    recent.push(now)
    this.ticks.set(thread, recent)
    if (this.ticks.size > 1000) for (const [k, ts] of this.ticks) if (now - ts[ts.length - 1]! >= 1000) this.ticks.delete(k)
  }

  // A person chose an option of an actions block: only the latest version's block and option,
  // and only while no choice on that block stands or waits. It waits until the bot acknowledges
  // the click (settle(true)), which stores it; without that (settle(false)) it is released and
  // shown as failed for a few seconds, and anyone may choose again.
  async choose(userId: string, thread: string, body: { v?: unknown; block?: unknown; option?: unknown }) {
    if (!validVersion(body.v)) throw new HttpError(400, 'v must be a positive integer')
    if (typeof body.block !== 'string' || typeof body.option !== 'string') throw new HttpError(400, 'block and option are required')
    const { block, option } = body as { block: string; option: string }
    return this.serial(thread, async () => {
      const latest = (await this.db.execute({ sql: 'SELECT p.v,p.message,v.markdown FROM panels p JOIN panel_versions v ON v.thread=p.thread AND v.v=p.v WHERE p.thread=?', args: [thread] })).rows[0]
      if (!latest) throw new HttpError(404, 'This thread has no board')
      if (Number(latest.v) !== body.v) throw new HttpError(409, 'The board has a newer version')
      const found: Block | null = findBlock(String(latest.markdown), block)
      if (!found || found.kind !== 'actions' || !found.options.some(o => o.id === option)) throw new HttpError(404, 'No such option on this board')
      const v = Number(latest.v), key = `${thread}\0${v}\0${block}`
      if ((await this.db.execute({ sql: 'SELECT 1 FROM panel_choices WHERE thread=? AND v=? AND block=?', args: [thread, v, block] })).rows.length) throw new HttpError(409, 'Already chosen')
      if (this.choosing.get(key)?.state === 'waiting') throw new HttpError(409, 'Waiting for the agent')
      const mine: Pending = { thread, v, block, option, user: userId, at: new Date().toISOString(), state: 'waiting' }
      this.choosing.set(key, mine)
      this.changed(thread, v)
      const settle = (acknowledged: boolean, { quiet = false } = {}) => this.serial(thread, async () => {
        if (this.choosing.get(key) !== mine) return
        if (acknowledged) {
          this.choosing.delete(key)
          // Gone with its version (a clear or an eviction) while it waited: nothing to keep.
          const kept = await this.db.execute({ sql: 'INSERT OR IGNORE INTO panel_choices SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM panel_versions WHERE thread=? AND v=?)', args: [thread, v, block, option, userId, mine.at, thread, v] })
          if (!kept.rowsAffected) return this.changed(thread, v)
        } else if (quiet) this.choosing.delete(key)
        else {
          mine.state = 'failed'
          setTimeout(() => { if (this.choosing.get(key) === mine) { this.choosing.delete(key); this.changed(thread, v) } }, ACTION_FAILED_MS).unref()
        }
        this.changed(thread, v)
      })
      return { v, carrier: String(latest.message), customId: actionCustomId(block, option), at: mine.at, settle }
    })
  }

}
