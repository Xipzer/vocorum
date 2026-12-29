// How a Kimaki on this computer talks to Discord. Read with Node.js alone, also on a computer that was added to a hub.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Its database, which that Kimaki may be writing at this moment. */
export const openTheirs = (file: string) => new DatabaseSync(file, { timeout: 5000 })

/** `api` and `servers`: only for Kimaki's shared bot, which its makers' proxy speaks for, in the servers this person put it into. */
export type DiscordLogin = { token: string; api?: string; servers?: string[] }

/** The folder of the person's own Kimaki on this computer. Named by the tests: the one of whoever runs them is real, with a login. */
export const theirKimaki = () => process.env['VOCORUM_THEIR_KIMAKI'] || path.join(os.homedir(), '.kimaki')

/** How the Kimaki of this folder talks to Discord. Null: it has no login for Discord (one for a hub is none). */
export async function kimakiLogin(dir = theirKimaki()): Promise<DiscordLogin | null> {
  const file = path.join(dir, 'kimaki.db')
  if (!fs.existsSync(file)) return null
  const db = openTheirs(file)
  try {
    const row = db.prepare("SELECT * FROM bot_tokens ORDER BY (bot_mode = 'self_hosted') DESC, last_used_at DESC LIMIT 1").get()
    const text = (name: string) => (typeof row?.[name] === 'string' ? (row[name] as string) : '')
    if (text('bot_mode') !== 'gateway') return text('token') ? { token: text('token') } : null
    const proxy = text('proxy_url') || 'https://discord-gateway.kimaki.dev'
    if (!SHARED.test(proxy)) return null
    const servers = db.prepare('SELECT DISTINCT guild_id FROM channel_directories WHERE guild_id IS NOT NULL').all().map((r) => String(r['guild_id']))
    return { token: text('client_id') ? `${text('client_id')}:${text('client_secret')}` : text('token'), api: `${proxy.replace(/^ws/, 'http').replace(/\/$/, '')}/api/v10`, servers }
  } finally {
    db.close()
  }
}
const SHARED = /^(https|wss):\/\/(([a-z0-9-]+\.)*kimaki\.dev|kimaki-gateway-production\.fly\.dev)\/?$/
