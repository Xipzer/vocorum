// After "Move from Discord" (connect.ts) this computer is one in the app: the hub's side takes over what the
// person chose on Discord, and the server of the hub's own goes where nobody ever wrote in it.

import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initHub, loadConfig, type HubPaths } from '../config.ts'
import { choosePrimary } from '../home-server.ts'
import { HubAdmin, openHubDb, openTwin } from './local.ts'

const open = (dataDir: string, readOnly = false) => {
  const db = new DatabaseSync(path.join(dataDir, 'kimaki.db'), { readOnly })
  db.exec('PRAGMA busy_timeout = 20000')
  return db
}

// What a person sets for one channel, and the model of all others.
const PER_CHANNEL = ['channel_models', 'channel_agents', 'channel_verbosity', 'channel_mention_mode', 'channel_worktrees']

/** The models, agents and ways of answering chosen on Discord hold for the hub's side too. Once: from then on each choice is made in the app. */
export function takeChoices(from: string, to: string) {
  const theirs = open(from, true), ours = open(to)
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

/** Where most of the person's projects are: the server that takes the place of the hub's own. */
function mainServer(dataDir: string, servers: string[]) {
  const db = open(dataDir, true)
  try {
    const rows = db.prepare("SELECT guild_id AS id, count(*) AS n FROM channel_directories WHERE channel_type = 'text' GROUP BY guild_id ORDER BY n DESC").all() as Array<{ id: string }>
    return rows.find((row) => servers.includes(row.id))?.id ?? servers[0]!
  } finally {
    db.close()
  }
}

/** Kimaki's channel for anything among those of a server, else the first it made there. */
function anythingIn(dataDir: string, server: string): string | null {
  const db = open(dataDir, true)
  try {
    const rows = db.prepare("SELECT channel_id AS id, directory FROM channel_directories WHERE channel_type = 'text' AND guild_id = ? ORDER BY created_at").all(server) as Array<{ id: string; directory: string }>
    return (rows.find((row) => path.resolve(row.directory) === path.resolve(dataDir, 'projects', 'kimaki')) ?? rows[0])?.id ?? null
  } finally {
    db.close()
  }
}

/** Nobody but the agent wrote in the hub's own server, nobody else is in it, and it has only the channels it came with. */
async function untouched(paths: HubPaths, server: string, owner: string) {
  const twin = openTwin(paths), hub = openHubDb(paths)
  try {
    const bots = [loadConfig(paths)!.botUserId, ...(await hub.execute('SELECT user_id FROM bot_users')).rows.map((r) => String(r['user_id']))]
    const none = async (sql: string, args: string[]) => (await twin.execute({ sql: `${sql} LIMIT 1`, args })).rows.length === 0
    const list = bots.map(() => '?').join(', ')
    return (
      (await none(`SELECT 1 FROM Message m JOIN Channel c ON c.id = m.channelId WHERE c.guildId = ? AND m.authorId NOT IN (${list})`, [server, ...bots])) &&
      (await none(`SELECT 1 FROM GuildMember WHERE guildId = ? AND userId NOT IN (${[owner, ...bots].map(() => '?').join(', ')})`, [server, owner, ...bots])) &&
      (await none("SELECT 1 FROM Channel WHERE guildId = ? AND type != 2 AND name != 'general'", [server]))
    )
  } finally {
    twin.close()
    hub.close()
  }
}

/** The empty server the hub made goes, and the one from Discord takes its place. `restart`: a hub reads which is its home at its start. False: it stays. */
export async function dropOwnServer(paths: HubPaths, { machine, theirs, own, servers, restart }: { machine: string; theirs: string; own: string; servers: string[]; restart: () => Promise<unknown> }): Promise<boolean> {
  const config = loadConfig(paths)!, server = config.guildId
  const { canRestart } = await import('../setup.ts')
  if (servers.includes(server) || !(await canRestart(paths)) || !(await untouched(paths, server, config.ownerUserId))) return false
  const { outsideStore } = await import('../store.ts')
  const store = outsideStore(paths)
  try {
    await store.migrate()
    const home = mainServer(theirs, servers), anything = anythingIn(theirs, home)
    const bots = await store.botGuilds()
    for (const [name, guilds] of bots) if (guilds.includes(server) || name === machine) await store.setBotGuilds(name, [...new Set([...guilds.filter((id) => id !== server), home])])
    initHub(paths, { ...choosePrimary(await store.listGuilds(), config, home), generalAgent: anything ? { channelId: anything, machine } : null })
  } finally {
    store.close()
  }
  await restart()
  // Somebody may have come in since.
  if (!(await untouched(paths, server, config.ownerUserId))) return false
  await new HubAdmin(loadConfig(paths)!, paths).call('DELETE', `/admin/guilds/${server}`)
  const db = open(own)
  try {
    db.exec('PRAGMA foreign_keys = OFF')
    for (const table of ['channel_directories', 'guild_categories']) db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(server)
  } finally {
    db.close()
  }
  return true
}
