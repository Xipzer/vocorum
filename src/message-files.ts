// Which messages name a file: in their own attachments, or in a forward's snapshot. Asked on
// every file request without a signed URL, so it is an index beside the messages and not a
// search through them. The index only finds candidates: whoever asks reads each message again
// and decides, so a row too many costs a lookup and never shows a file.
//
// It lives in the twin's database and is kept by triggers on its Message table, so every writer
// keeps it (the twin's routes, copies from Discord, the command line, an older release run on
// the same database). Messages from before the index are added in the background.

import type { Hub } from './hub.ts'

const TABLE = 'hub_message_files'
const STATE = 'hub_message_files_state'
// Rows of the Message table read per step of the first fill.
const BATCH = 2000

// The file ids in one message, as rows. `m` is NEW in a trigger and a table alias in the fill.
// Only arrays are walked, and every value is checked to be JSON before it is read: text that
// is not, or a shape nobody expected, adds no row and never stops the message being written.
function rowsOf(m: string) {
  const own = `CASE WHEN json_valid(${m}."attachments") AND json_type(${m}."attachments") = 'array' THEN ${m}."attachments" ELSE '[]' END`
  const extra = `CASE WHEN json_valid(${m}."extra") AND json_type(${m}."extra", '$.message_snapshots') = 'array' THEN ${m}."extra" ELSE '{}' END`
  const files = (doc: string) => `CASE WHEN json_type(${doc}, s.fullkey || '.message.attachments') = 'array' THEN ${doc} ELSE '{}' END`
  return [
    `SELECT json_extract(${own}, a.fullkey || '.id'), ${m}."id", 0 FROM json_each(${own}) a WHERE json_type(${own}, a.fullkey || '.id') = 'text'`,
    `SELECT json_extract(${extra}, a.fullkey || '.id'), ${m}."id", 1 FROM json_each(${extra}, '$.message_snapshots') s, json_each(${files(extra)}, s.fullkey || '.message.attachments') a WHERE json_type(${extra}, a.fullkey || '.id') = 'text'`,
  ]
}
const insert = (select: string) => `INSERT OR IGNORE INTO ${TABLE} (attachment_id, message_id, snapshot) ${select}`

export const MESSAGE_FILES_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${TABLE} (attachment_id TEXT NOT NULL, message_id TEXT NOT NULL, snapshot INTEGER NOT NULL, PRIMARY KEY (attachment_id, message_id, snapshot)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_message ON ${TABLE} (message_id)`,
  // 'filled': the Message rowid the first fill has reached, then 'done'.
  `CREATE TABLE IF NOT EXISTS ${STATE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_insert AFTER INSERT ON "Message" BEGIN ${rowsOf('NEW').map((select) => `${insert(select)};`).join(' ')} END`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_update AFTER UPDATE OF "attachments", "extra" ON "Message" WHEN OLD."attachments" IS NOT NEW."attachments" OR OLD."extra" IS NOT NEW."extra" BEGIN DELETE FROM ${TABLE} WHERE message_id = OLD."id"; ${rowsOf('NEW').map((select) => `${insert(select)};`).join(' ')} END`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_delete AFTER DELETE ON "Message" BEGIN DELETE FROM ${TABLE} WHERE message_id = OLD."id"; END`,
]
export const MESSAGE_FILES_LOOKUP = `SELECT DISTINCT message_id FROM ${TABLE} WHERE attachment_id = ?`

export class MessageFiles {
  // The first fill has finished: until then the index is not asked.
  private filled = false
  private stopped = false
  private running: Promise<void> | null = null

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.twin.prisma
  }

  // The table and its triggers; made once, and made again harmlessly on every start.
  async init() {
    for (const statement of MESSAGE_FILES_SCHEMA) await this.db.$executeRawUnsafe(statement)
    this.filled = (await this.state()) === 'done'
  }

  private async state() {
    const rows = await this.db.$queryRawUnsafe<Array<{ value: string }>>(`SELECT value FROM ${STATE} WHERE key = 'filled'`)
    return rows[0]?.value ?? null
  }

  get ready() {
    return this.filled
  }

  // Messages written before the index: read in steps of `batch` rows, each in one transaction
  // with the place reached, so a stop or a crash continues where it was. New and changed
  // messages are indexed by the triggers meanwhile; a step that meets one adds nothing twice.
  // Returns true when there is nothing left.
  async fillStep(batch = BATCH): Promise<boolean> {
    if (this.filled) return true
    const from = Number((await this.state()) ?? 0)
    const [{ last } = { last: null }] = await this.db.$queryRawUnsafe<Array<{ last: number | bigint | null }>>(`SELECT max(rowid) AS last FROM (SELECT rowid FROM "Message" WHERE rowid > ? ORDER BY rowid LIMIT ?)`, from, batch)
    if (last === null) {
      await this.db.$executeRawUnsafe(`INSERT INTO ${STATE} (key, value) VALUES ('filled', 'done') ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      this.filled = true
      return true
    }
    const to = Number(last)
    await this.db.$transaction([
      // Most messages have no file: they are passed over before any JSON is read.
      ...rowsOf('m').map((select, snapshot) => this.db.$executeRawUnsafe(`${insert(select.replace(' FROM ', ' FROM "Message" m, '))} AND m.rowid > ? AND m.rowid <= ? AND ${snapshot ? `m."extra" IS NOT NULL` : `m."attachments" <> '[]'`}`, from, to)),
      this.db.$executeRawUnsafe(`INSERT INTO ${STATE} (key, value) VALUES ('filled', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, String(to)),
    ])
    return false
  }

  // Runs the first fill without holding anything up: one step, then everything else gets a turn.
  fill(): Promise<void> {
    this.running ??= (async () => {
      const started = performance.now()
      let steps = 0
      while (!this.stopped && !(await this.fillStep())) {
        steps++
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      if (steps && this.filled) console.log(`[files] indexed the files of earlier messages in ${Math.round((performance.now() - started) / 1000)} s`)
    })().catch((error) => console.error('[files]', error))
    return this.running
  }

  async stop() {
    this.stopped = true
    await this.running
  }

  // The ids of every message that names this file, own or forwarded. From the index once it
  // is filled; before that by reading the messages, as the hub did before it had an index.
  async naming(attachmentId: string): Promise<string[]> {
    if (!/^\d{1,20}$/.test(attachmentId)) return []
    if (this.filled) return (await this.db.$queryRawUnsafe<Array<{ message_id: string }>>(MESSAGE_FILES_LOOKUP, attachmentId)).map((row) => row.message_id)
    const quoted = `"${attachmentId}"`
    const found = await this.db.message.findMany({ where: { OR: [{ attachments: { contains: quoted } }, { AND: [{ extra: { contains: '"message_snapshots"' } }, { extra: { contains: quoted } }] }] }, select: { id: true } })
    return found.map((row) => row.id)
  }
}
