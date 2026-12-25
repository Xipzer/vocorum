// The first machine's Kimaki answers in Home #general, not in
// a channel of its own. Kimaki (any version, from npm or our fork) makes its own default channel on
// its first start and keeps the mapping in its database, which it reads on every message. This
// points that row at #general and removes the extra channel when nothing but Kimaki's welcome is in
// it. Run again, it changes nothing.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { initHub, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { DiscordRest } from './discord/rest.ts'
import { kimakiDbMade } from './kimaki-db.ts'

type Channel = { id: string; name: string; type: number; parent_id?: string | null; position?: number }
type Message = { author?: { id?: string } }

/** Home #general among a server's channels: the first text channel of that name, the older of two in one place. */
export const generalOf = <C extends { id: string; type: number; name?: string | null; position?: number }>(channels: C[]): C | undefined => channels.filter((c) => c.type === 0 && c.name === 'general').sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || compareSnowflakes(a.id, b.id))[0]

export type GeneralResult = { channelId: string; created: boolean; removed: string[]; kept: string[] }

function botToken(paths: HubPaths, machine: string) {
  const file = path.join(paths.root, `${machine}.env`)
  if (!fs.existsSync(file)) throw new Error(`No hub bot "${machine}" on this computer (${file} is missing). Set it up first: vocorum kimaki setup ${machine}`)
  const token = /^KIMAKI_BOT_TOKEN=(.+)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1]?.trim()
  if (!token) throw new Error(`${file} holds no KIMAKI_BOT_TOKEN`)
  return token
}

// Kimaki's own default project folder (its onboarding makes the channel for it).
const defaultDirectory = (dataDir: string) => path.resolve(dataDir, 'projects', 'kimaki')

// The text channel Kimaki made for its default project, once its first start wrote it.
async function defaultRow(db: string, directory: string, waitMs: number, stopped: () => boolean | Promise<boolean>) {
  const until = Date.now() + waitMs
  for (;;) {
    if (kimakiDbMade(db)) {
      const conn = new DatabaseSync(db, { readOnly: true })
      try {
        conn.exec('PRAGMA busy_timeout = 5000')
        const rows = conn.prepare("SELECT channel_id, directory FROM channel_directories WHERE channel_type = 'text'").all() as Array<{ channel_id: string; directory: string }>
        const row = rows.find((r) => path.resolve(r.directory) === directory)
        if (row) return row.channel_id
      } catch {
        // Not read this time.
      } finally {
        conn.close()
      }
    }
    if (await stopped()) throw new Error('Kimaki stopped during its first start. Its log says why: kimaki.log in the hub\'s folder')
    if (Date.now() >= until) return null
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

// True only when the channel and every thread in it (Kimaki's welcome starts one, and every session is
// one) hold the bot's messages alone, each within one page. Anything unread, or an error, keeps it.
async function onlyKimaki(bot: DiscordRest, guild: string, channel: string) {
  const PAGE = 100
  try {
    const me = (await bot.get<{ id: string }>('/users/@me')).id
    const active = (await bot.get<{ threads: Channel[] }>(`/guilds/${guild}/threads/active`)).threads.filter((c) => c.parent_id === channel)
    const archived = await Promise.all(['public', 'private'].map((kind) => bot.get<{ threads: Channel[]; has_more?: boolean }>(`/channels/${channel}/threads/archived/${kind}?limit=${PAGE}`)))
    if (archived.some((page) => page.has_more)) return false
    const threads = [...active, ...archived.flatMap((page) => page.threads)]
    for (const id of [channel, ...new Set(threads.map((c) => c.id))]) {
      const messages = await bot.get<Message[]>(`/channels/${id}/messages?limit=${PAGE}`)
      if (messages.length >= PAGE || !messages.every((m) => m.author?.id === me)) return false
    }
    return true
  } catch {
    return false
  }
}

async function homeGeneral(bot: DiscordRest, guild: string): Promise<{ general: Channel; created: boolean }> {
  const general = generalOf(await bot.get<Channel[]>(`/guilds/${guild}/channels`))
  if (general) return { general, created: false }
  const made = await bot.call<Channel>('POST', `/guilds/${guild}/channels`, { name: 'general', type: 0, position: 0 })
  if (!made.data) throw new Error(`Home #general could not be made (${made.status}${made.message ? `: ${made.message}` : ''})`)
  return { general: made.data, created: true }
}

/** Home #general for an agent that has not started yet (first-start.ts). */
export const generalFor = async (config: HubConfig, paths: HubPaths, machine: string) =>
  (await homeGeneral(new DiscordRest(botToken(paths, machine), `http://127.0.0.1:${config.port}/api/v10`), config.guildId)).general.id

export async function kimakiGeneral(config: HubConfig, paths: HubPaths, { machine, waitMs = 300_000, hubUrl = `http://127.0.0.1:${config.port}`, stopped = () => false }: { machine: string; waitMs?: number; hubUrl?: string; /** Its process has ended, so there is nothing to wait for. */ stopped?: () => boolean | Promise<boolean> }): Promise<GeneralResult> {
  const bot = new DiscordRest(botToken(paths, machine), `${hubUrl}/api/v10`)
  const guild = config.guildId
  const { general, created } = await homeGeneral(bot, guild)

  const dataDir = path.join(paths.root, 'kimaki-data')
  const db = path.join(dataDir, 'kimaki.db')
  const own = await defaultRow(db, defaultDirectory(dataDir), waitMs, stopped)
  if (!own) throw new Error(`Kimaki has not made its first channel yet (nothing in ${db} after ${Math.round(waitMs / 1000)} s). Start it, then run: vocorum kimaki general ${machine}`)

  const removed: string[] = []
  const kept: string[] = []
  if (own !== general.id) {
    const conn = new DatabaseSync(db)
    try {
      conn.exec('PRAGMA busy_timeout = 5000')
      conn.prepare('UPDATE channel_directories SET channel_id = ?, guild_id = ? WHERE channel_id = ?').run(general.id, guild, own)
    } finally {
      conn.close()
    }
    // The extra channel goes only when nobody but Kimaki wrote in it or in any of its threads.
    // Asked now: on a first start it was made while this waited for it.
    const extra = (await bot.get<Channel[]>(`/guilds/${guild}/channels`)).find((c) => c.id === own)
    if (extra) {
      if (await onlyKimaki(bot, guild, own)) {
        const gone = await bot.call('DELETE', `/channels/${own}`)
        if (gone.status >= 200 && gone.status < 300) removed.push(own)
        else kept.push(own)
      } else kept.push(own)
    }
  }

  initHub(paths, { generalAgent: { channelId: general.id, machine } })
  await fetch(`${hubUrl}/admin/reload`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)
  return { channelId: general.id, created, removed, kept }
}
