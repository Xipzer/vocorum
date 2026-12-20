// Which messages may name a systemd unit: their text holds one of the words a unit command or a
// unit file's path is written with. The Services page says from these which threads and agents
// ran a unit's commands, so it is an index beside the messages and not a search through all of
// them. The index only finds candidates: whoever asks takes the unit names out of each
// message's text, so a row too many costs a lookup and never shows a thread.
//
// Kept as the file index is (message-files.ts): in the twin's database, by triggers on its
// Message table, so every writer keeps it (the twin's routes, copies from Discord, the command
// line, an older release run on the same database). Messages from before the index are added in
// the background.

import type { Hub } from './hub.ts'

const TABLE = 'hub_message_units'
const STATE = 'hub_message_units_state'
// Rows of the Message table read per step of the first fill.
const BATCH = 2000
// The words, matched as the hub matched them when it read every message (LIKE: in either case).
// `m` is NEW in a trigger and a table alias in a query.
const WORDS = ['systemctl --user', 'systemd-run --user', 'systemd/user/']
const mayName = (m: string) => `(${WORDS.map((word) => `${m}."content" LIKE '%${word}%'`).join(' OR ')})`

export const MESSAGE_UNITS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${TABLE} (message_id TEXT PRIMARY KEY) WITHOUT ROWID`,
  // 'filled': the message id the first fill has reached, then 'done'.
  `CREATE TABLE IF NOT EXISTS ${STATE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_insert AFTER INSERT ON "Message" WHEN ${mayName('NEW')} BEGIN INSERT OR IGNORE INTO ${TABLE} (message_id) VALUES (NEW."id"); END`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_update AFTER UPDATE OF "content" ON "Message" WHEN OLD."content" IS NOT NEW."content" BEGIN DELETE FROM ${TABLE} WHERE message_id = OLD."id"; INSERT OR IGNORE INTO ${TABLE} (message_id) SELECT NEW."id" WHERE ${mayName('NEW')}; END`,
  `CREATE TRIGGER IF NOT EXISTS ${TABLE}_delete AFTER DELETE ON "Message" BEGIN DELETE FROM ${TABLE} WHERE message_id = OLD."id"; END`,
]

export type UnitMessage = { id: string; channelId: string; content: string; authorId: string; guildId: string | null }

// A page of the messages that may name a unit, newest first by id as text (the order the hub has
// always read them in here). Through the index each message is found by its id; without it every
// message's text is read, as the hub did before it had the index.
export const messageUnitsPage = (indexed: boolean, after: boolean) =>
  `SELECT m."id" AS "id", m."channelId" AS "channelId", m."content" AS "content", m."authorId" AS "authorId", c."guildId" AS "guildId" FROM ${indexed ? `${TABLE} u CROSS JOIN "Message" m ON m."id" = u.message_id` : '"Message" m'} LEFT JOIN "Channel" c ON c."id" = m."channelId" WHERE ${mayName('m')}${after ? ` AND ${indexed ? 'u.message_id' : 'm."id"'} < ?` : ''} ORDER BY ${indexed ? 'u.message_id' : 'm."id"'} DESC LIMIT ?`

export class MessageUnits {
  // The first fill has finished: until then the index is not asked.
  private filled = false
  private stopped = false
  private made: Promise<void> | null = null
  private running: Promise<void> | null = null

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.twin.prisma
  }

  // The table and its triggers; made once, and made again harmlessly on every start. Whatever
  // needs them asks, so nothing reads or fills an index that is not there yet.
  private init(): Promise<void> {
    return (this.made ??= (async () => {
      for (const statement of MESSAGE_UNITS_SCHEMA) await this.db.$executeRawUnsafe(statement)
      this.filled = (await this.state()) === 'done'
    })())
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
  // The place is a message id (in order as text, as the table's own key is), which a copy or a
  // compaction of the database leaves as it is. Returns true when there is nothing left.
  async fillStep(batch = BATCH): Promise<boolean> {
    await this.init()
    if (this.filled) return true
    const from = (await this.state()) ?? ''
    const [{ last } = { last: null }] = await this.db.$queryRawUnsafe<Array<{ last: string | null }>>(`SELECT max("id") AS last FROM (SELECT "id" FROM "Message" WHERE "id" > ? ORDER BY "id" LIMIT ?)`, from, batch)
    if (last === null) {
      await this.db.$executeRawUnsafe(`INSERT INTO ${STATE} (key, value) VALUES ('filled', 'done') ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      this.filled = true
      return true
    }
    await this.db.$transaction([
      this.db.$executeRawUnsafe(`INSERT OR IGNORE INTO ${TABLE} (message_id) SELECT m."id" FROM "Message" m WHERE m."id" > ? AND m."id" <= ? AND ${mayName('m')}`, from, last),
      this.db.$executeRawUnsafe(`INSERT INTO ${STATE} (key, value) VALUES ('filled', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, last),
    ])
    return false
  }

  // Runs the first fill without holding anything up: one step, then everything else gets a turn.
  // Resolves when it is done, or was stopped, or could not go on (said once, on the log).
  fill(): Promise<void> {
    this.running ??= (async () => {
      const started = performance.now()
      let steps = 0
      while (!this.stopped && !(await this.fillStep())) {
        steps++
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      if (steps && this.filled) console.log(`[services] indexed the earlier messages that name a unit in ${Math.round((performance.now() - started) / 1000)} s`)
    })().catch((error) => {
      if (!this.stopped) console.error('[services]', error)
    })
    return this.running
  }

  stop() {
    this.stopped = true
  }

  // `take` messages that may name a unit, newest first, older than `before` when given. From the
  // index once it is filled; before that by reading the messages.
  page(before: string | undefined, take: number): Promise<UnitMessage[]> {
    return this.db.$queryRawUnsafe<UnitMessage[]>(messageUnitsPage(this.filled, before !== undefined), ...(before === undefined ? [] : [before]), take)
  }
}
