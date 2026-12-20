// "#general is the litterbox" (Xipz): the first machine's Kimaki answers in Home #general, not in
// a channel of its own. Kimaki (any version, from npm or our fork) makes its own default channel on
// its first start and keeps the mapping in its database, which it reads on every message. This
// points that row at #general and removes the extra channel when nothing but Kimaki's welcome is in
// it. Run again, it changes nothing.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initHub, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { DiscordRest } from './discord/rest.ts'

type Channel = { id: string; name: string; type: number; parent_id?: string | null; position?: number }
type Message = { author?: { id?: string } }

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
async function defaultRow(db: string, directory: string, waitMs: number) {
  const until = Date.now() + waitMs
  for (;;) {
    if (fs.existsSync(db)) {
      const conn = new DatabaseSync(db, { readOnly: true })
      try {
        conn.exec('PRAGMA busy_timeout = 5000')
        const rows = conn.prepare("SELECT channel_id, directory FROM channel_directories WHERE channel_type = 'text'").all() as Array<{ channel_id: string; directory: string }>
        const row = rows.find((r) => path.resolve(r.directory) === directory)
        if (row) return row.channel_id
      } catch {
        // Its tables are made on its first start.
      } finally {
        conn.close()
      }
    }
    if (Date.now() >= until) return null
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

export async function kimakiGeneral(config: HubConfig, paths: HubPaths, { machine, waitMs = 300_000, hubUrl = `http://127.0.0.1:${config.port}` }: { machine: string; waitMs?: number; hubUrl?: string }): Promise<GeneralResult> {
  const bot = new DiscordRest(botToken(paths, machine), `${hubUrl}/api/v10`)
  const guild = config.guildId
  const channels = await bot.get<Channel[]>(`/guilds/${guild}/channels`)
  let general = channels.filter((c) => c.type === 0 && c.name === 'general').sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0]
  let created = false
  if (!general) {
    const made = await bot.call<Channel>('POST', `/guilds/${guild}/channels`, { name: 'general', type: 0, position: 0 })
    if (!made.data) throw new Error(`Home #general could not be made (${made.status}${made.message ? `: ${made.message}` : ''})`)
    general = made.data
    created = true
  }

  const dataDir = path.join(paths.root, 'kimaki-data')
  const db = path.join(dataDir, 'kimaki.db')
  const own = await defaultRow(db, defaultDirectory(dataDir), waitMs)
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
    // The extra channel goes only when nobody but Kimaki wrote in it.
    const extra = channels.find((c) => c.id === own)
    if (extra) {
      const me = (await bot.get<{ id: string }>('/users/@me')).id
      const messages = await bot.get<Message[]>(`/channels/${own}/messages?limit=100`)
      if (messages.every((m) => m.author?.id === me)) {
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
