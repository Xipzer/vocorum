// What is left of Workspace Boards: one markdown document per thread, which a bot kept in a message's
// file until December 2026. None can be made or changed any more. Those a hub still holds are read as
// ordinary documents (documents()), the message that carried one stays out of the chat and of every
// count, and its file opens only for who may read the thread. The tables are never dropped.
import fs from 'node:fs'
import path from 'node:path'
import { NOT_A_FRIENDS } from 'discord-digital-twin/src/serializers'
import { P, THREAD_TYPES } from './access.ts'
import { boardText } from './board-text.ts'
import { blockOf, readBoard } from './board-blocks.ts'
import type { Hub } from './hub.ts'
import { mask } from './mask-secrets.ts'

export const BOARD_FILE = 'board.panel.md'
export const BOARD_UPLOAD = 'panel:board'
// The Workspace item a Board is kept as: `?w=board`, and the old link `?p=board`.
export const BOARD_ITEM = 'board'

export class WorkspaceBoards {
  private pending = new Map<string, Promise<unknown>>()
  // The thread of each message that carries a Board. Only a removal changes it.
  private carrying = new Map<string, string>()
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
      // Versions published with `actions: 2` in their header: their clicks carry the version.
      `CREATE TABLE IF NOT EXISTS panel_actions(thread TEXT NOT NULL,v INTEGER NOT NULL,form INTEGER NOT NULL,PRIMARY KEY(thread,v))`,
      // The version of a Board its document in the Workspace was made from (document()). Kept when the
      // document is closed there, so it is not made again.
      `CREATE TABLE IF NOT EXISTS panel_documents(thread TEXT PRIMARY KEY,v INTEGER NOT NULL,attachment TEXT NOT NULL)`,
    ])
    this.carrying = new Map((await this.db.execute('SELECT thread,message FROM panels')).rows.map(r => [String(r.message), String(r.thread)]))
  }

  // Boards from before they were documents, and any whose document could not be made at the time.
  async documents() {
    const { rows } = await this.db.execute('SELECT p.thread FROM panels p LEFT JOIN panel_documents d ON d.thread=p.thread WHERE d.v IS NULL OR d.v<p.v')
    for (const r of rows) await this.serial(String(r.thread), () => this.document(String(r.thread)))
  }

  // A Board is an ordinary document of its thread's Workspace, under the address Board links always
  // had: its newest text, read only.
  private async document(thread: string) {
    try {
      const [head, live, choices, seen, made] = await this.db.batch([
        { sql: 'SELECT p.machine,p.v,v.title,v.markdown,v.updated_at FROM panels p JOIN panel_versions v ON v.thread=p.thread AND v.v=p.v WHERE p.thread=?', args: [thread] },
        { sql: 'SELECT b.id,b.text FROM panel_blocks b JOIN panels p ON p.thread=b.thread AND p.v=b.v WHERE b.thread=?', args: [thread] },
        { sql: 'SELECT c.block,c.option FROM panel_choices c JOIN panels p ON p.thread=c.thread AND p.v=c.v WHERE c.thread=?', args: [thread] },
        { sql: 'SELECT s.device FROM panel_seen s JOIN panels p ON p.thread=s.thread AND p.v=s.v WHERE s.thread=?', args: [thread] },
        { sql: 'SELECT v,attachment FROM panel_documents WHERE thread=?', args: [thread] },
      ], 'read')
      const row = head!.rows[0]
      if (!row || Number(made!.rows[0]?.v ?? 0) >= Number(row.v)) return
      const replaced = new Map(live!.rows.map(r => [String(r.id), String(r.text)]))
      const markdown = readBoard(String(row.markdown)).map(part => replaced.get(blockOf(part)?.id ?? '') ?? part.text).join('\n')
      const note = (file: string) => ({ sql: 'INSERT INTO panel_documents VALUES(?,?,?) ON CONFLICT(thread) DO UPDATE SET v=excluded.v,attachment=excluded.attachment', args: [thread, Number(row.v), file] })
      const kept = await this.hub.workspace.keep({
        thread, id: BOARD_ITEM, title: String(row.title), machine: String(row.machine), at: Date.parse(String(row.updated_at)),
        // Masked again: a Board from before may have been kept by rules that knew less.
        text: mask(boardText(markdown, Object.fromEntries(choices!.rows.map(r => [String(r.block), String(r.option)])))),
        seen: seen!.rows.map(r => String(r.device)), after: made!.rows[0] ? String(made!.rows[0].attachment) : null, note,
      })
      if (!kept) await this.db.execute(note(''))
    } catch (error) { console.error('[board] document', thread, error) }
  }

  private serial<T>(thread: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.pending.get(thread) ?? Promise.resolve()).catch(() => {}).then(fn)
    this.pending.set(thread, next)
    return next.finally(() => { if (this.pending.get(thread) === next) this.pending.delete(thread) })
  }

  async canRead(userId: string, thread: string) {
    const row = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { guildId: true, type: true } })
    return Boolean(row?.guildId && this.hub.guildIds.has(row.guildId) && THREAD_TYPES.has(row.type)) && await this.hub.access.can(userId, thread, P.READ_MESSAGE_HISTORY)
  }

  // A carrier is not a chat message, so no count a device reads includes it. One per thread at
  // most, and only while it is a stored row of that thread (a removal clears the board after).
  async withoutCarriers<T extends { id: string; message_count?: number }>(threads: T[]): Promise<T[]> {
    if (!this.carrying.size) return threads
    const counted = new Set(threads.flatMap((c) => (typeof c.message_count === 'number' ? [c.id] : [])))
    const held = [...this.carrying].filter(([, thread]) => counted.has(thread))
    if (!held.length) return threads
    const stored = await this.hub.twin.prisma.message.findMany({ where: { id: { in: held.map(([message]) => message) } }, select: { id: true, channelId: true } })
    const carried = new Set(stored.filter((m) => this.carrying.get(m.id) === m.channelId).map((m) => m.channelId))
    return threads.map((c) => (carried.has(c.id) && typeof c.message_count === 'number' ? { ...c, message_count: Math.max(0, c.message_count - 1) } : c))
  }

  // Those of these messages that carry a Board.
  carriers(ids: string[]) {
    return new Set(ids.filter((id) => this.carrying.has(id)))
  }

  /** What a press of the hub's own goes with, as a component click needs a message and the bot is given it whole: the newest of
   *  the hub bot's in the thread that carries no Board and is not a friend's agent's. */
  async pressedOn(thread: string) {
    const recent = await this.hub.twin.prisma.message.findMany({ where: { channelId: thread, authorId: this.hub.options.config.botUserId, ...NOT_A_FRIENDS }, orderBy: { id: 'desc' }, take: 20, select: { id: true } })
    return recent.find((r) => !this.carrying.has(r.id))
  }

  // The message that carries this thread's Board.
  carrierOf(thread: string) {
    for (const [message, of] of this.carrying) if (of === thread) return message
    return null
  }

  async fileThread(id: string) {
    const result = await this.db.execute({ sql: 'SELECT thread FROM panel_versions WHERE attachment=?', args: [id] })
    return result.rows[0] ? String(result.rows[0].thread) : null
  }

  // A Board goes with its thread: its document, its rows and its files. Its message takes nothing with it: no chat
  // shows that message, so whoever deletes it does not mean the document, and no Board can be made again.
  async removed(thread: string, message?: string) {
    if (message !== undefined) {
      if (this.carrying.delete(message)) await this.db.execute({ sql: 'DELETE FROM panels WHERE message=?', args: [message] })
      return
    }
    await this.serial(thread, async () => {
      const [files, made] = await this.db.batch([
        { sql: 'SELECT attachment FROM panel_versions WHERE thread=?', args: [thread] },
        { sql: 'SELECT attachment FROM panel_documents WHERE thread=?', args: [thread] },
      ], 'read')
      if (made!.rows[0]) await this.hub.workspace.unkeep(thread, BOARD_ITEM, String(made!.rows[0].attachment))
      await this.db.batch(['panel_documents', 'panels', 'panel_versions', 'panel_seen', 'panel_blocks', 'panel_open', 'panel_choices', 'panel_actions'].map(table => ({ sql: `DELETE FROM ${table} WHERE thread=?`, args: [thread] })))
      for (const [carrier, of] of this.carrying) if (of === thread) this.carrying.delete(carrier)
      for (const r of files!.rows) await this.discard(String(r.attachment))
    })
  }

  // Only a Board's own file: an ordinary attachment is never reclaimed here.
  private async discard(id: string) {
    if (!/^\d{1,20}$/.test(id)) return
    const result = await this.db.execute({ sql: 'DELETE FROM attachments WHERE id=? AND uploaded_by=? AND filename=?', args: [id, BOARD_UPLOAD, BOARD_FILE] })
    if (!result.rowsAffected) return
    const dir = path.join(this.hub.options.paths.attachments, id)
    await fs.promises.rm(path.join(dir, BOARD_FILE), { force: true })
    await fs.promises.rmdir(dir).catch(() => {})
  }
}
