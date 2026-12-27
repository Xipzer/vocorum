// What a person chose in Kimaki on Discord, for the agent that answers beside it (theirs.ts).

import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const openKimaki = (dataDir: string, readOnly = false) => {
  const db = new DatabaseSync(path.join(dataDir, 'kimaki.db'), { readOnly })
  db.exec('PRAGMA busy_timeout = 20000')
  return db
}

// What a person sets for one channel, and the model of all others.
const PER_CHANNEL = ['channel_models', 'channel_agents', 'channel_verbosity', 'channel_mention_mode', 'channel_worktrees']

/** The models, agents and ways of answering chosen on Discord hold for the hub's side too. Once: from then on each choice is made in the app. */
export function takeChoices(from: string, to: string) {
  const theirs = openKimaki(from, true), ours = openKimaki(to)
  try {
    ours.exec('PRAGMA foreign_keys = OFF')
    const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
    const copy = (table: string, own: Record<string, string> = {}) => {
      const known = new Set(columns(ours, table)), names = columns(theirs, table).filter((c) => known.has(c))
      if (!names.length) return
      const put = ours.prepare(`INSERT OR REPLACE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      for (const row of theirs.prepare(`SELECT ${names.join(', ')} FROM ${table}`).all() as Array<Record<string, string | number | null>>) put.run(...names.map((c) => own[c] ?? row[c]!))
    }
    for (const table of PER_CHANNEL) copy(table)
    const bot = ours.prepare('SELECT app_id FROM bot_tokens LIMIT 1').get() as { app_id: string } | undefined
    if (bot) copy('global_models', { app_id: bot.app_id })
  } finally {
    theirs.close()
    ours.close()
  }
}
