// A made-up Discord of one server, and a stand-in Kimaki, for "Move from Discord" (discord-connect.test.ts, and by hand
// on computers with a service manager).
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const G = '1500000000000000100', GENERAL = '1500000000000000101', SHED = '1500000000000000102', THREAD = '1500000000000000103'
export const SAM = '1500000000000000011', ROBIN = '1500000000000000012', BOT = '1500000000000000099'
const said = (id: string, channel: string, by: string, content: string) => ({ id, channel_id: channel, type: 0, content, author: { id: by, username: by === SAM ? 'sam' : by === ROBIN ? 'robin' : 'helper', ...(by === BOT && { bot: true }) }, timestamp: '2026-01-05T12:00:00Z', attachments: [], embeds: [], components: [], mentions: [], mention_roles: [] })
export const routes: Record<string, unknown> = {
  '/users/@me': { id: BOT, username: 'helper', global_name: 'Helper', bot: true },
  '/users/@me/guilds': [{ id: G, name: 'Garden Club', icon: null }],
  '/oauth2/applications/@me': { id: BOT, owner: { id: SAM, username: 'sam', global_name: 'Sam' } },
  '/applications/@me': { id: BOT, flags: 1 << 18 },
  [`/guilds/${G}`]: { id: G, name: 'Garden Club', icon: null, owner_id: SAM },
  [`/guilds/${G}/channels`]: [
    { id: GENERAL, type: 0, name: 'general', position: 0, last_message_id: '1500000000000001001' },
    { id: SHED, type: 0, name: 'shed', position: 1, last_message_id: null },
  ],
  [`/guilds/${G}/threads/active`]: { threads: [{ id: THREAD, type: 11, name: 'Roses', parent_id: SHED, guild_id: G, last_message_id: '1500000000000001101' }] },
  [`/guilds/${G}/roles`]: [{ id: G, name: '@everyone', permissions: '104320577', position: 0, color: 0 }],
  [`/guilds/${G}/members`]: [SAM, ROBIN].map((id) => ({ user: { id, username: id === SAM ? 'sam' : 'robin' }, roles: [], joined_at: '2024-01-01T00:00:00Z' })),
  [`/guilds/${G}/members/${SAM}`]: { user: { id: SAM, username: 'sam' } },
  [`/guilds/${G}/emojis`]: [], [`/guilds/${G}/stickers`]: [], [`/guilds/${G}/scheduled-events`]: [],
  [`/channels/${GENERAL}/messages`]: [said('1500000000000001001', GENERAL, ROBIN, 'The gate is open')],
  [`/channels/${SHED}/messages`]: [],
  [`/channels/${THREAD}/messages`]: [said('1500000000000001100', THREAD, SAM, 'When do I cut them?'), said('1500000000000001101', THREAD, BOT, 'In late winter.')],
}

// A Kimaki to look at: its port, its folder, the hub it signs in to; and what it was started with.
export const STAND_IN = `
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
// A service manager starts it with nothing of the test's environment.
const told = path.join(process.env.HOME, 'stand-in.json')
if (fs.existsSync(told)) process.env = { ...JSON.parse(fs.readFileSync(told, 'utf8')), ...process.env }
const args = process.argv.slice(2), theirs = process.argv[1].includes('/own/')
if (args.includes('--help')) { console.log(theirs ? '--data-dir' : '--data-dir --peer-data-dir  Another one beside it: with the copy off,\\n  Discord still answers what is written there'); process.exit(0) }
const data = args[args.indexOf('--data-dir') + 1], root = process.env.STAND_IN_ROOT
fs.mkdirSync(data, { recursive: true })
fs.appendFileSync(path.join(root, 'started'), JSON.stringify({ theirs, side: data.endsWith('.kimaki') ? 'discord' : 'hub', args, key: process.env.OPENAI_API_KEY ?? null, garden: process.env.GARDEN_TOKEN ?? null }) + '\\n')
if (!theirs && data.endsWith('.kimaki') && fs.existsSync(path.join(root, 'break'))) process.exit(1)
if (!fs.existsSync(path.join(data, 'kimaki.db'))) {
  const db = new DatabaseSync(path.join(data, 'kimaki.db'))
  db.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'))
  db.close()
}
if (theirs) fs.writeFileSync(path.join(data, 'autostart.command'), '#!/bin/sh\\nexec ' + [process.execPath, ...process.argv.slice(1)].map((a) => "'" + a + "'").join(' ') + '\\n')
fs.writeFileSync(path.join(data, 'lock-token'), 'made-up')
const port = Number(process.env.KIMAKI_LOCK_PORT ?? process.env.STAND_IN_PORT)
fs.writeFileSync(path.join(data, 'lock-port'), String(port))
let ready = data.endsWith('.kimaki')
http.createServer((req, res) => {
  if (req.url === '/health') return res.end(JSON.stringify({ pid: process.pid, wrapperPid: null }))
  res.statusCode = ready ? 200 : 503
  res.end(JSON.stringify({ dataDir: data, opencode: { url: 'http://127.0.0.1:1' } }))
}).listen(port, '127.0.0.1')
console.log('OPENCODE    connected to OpenCode')
if (!ready) {
  const { Client, GatewayIntentBits } = createRequire(process.env.STAND_IN_REPO + '/package.json')('discord.js')
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: process.env.STAND_IN_HUB + '/api', retries: 1 } })
  bot.once('clientReady', async () => {
    const db = new DatabaseSync(path.join(data, 'kimaki.db')), guild = bot.guilds.cache.first()
    if (!db.prepare('SELECT 1 FROM channel_directories').get()) {
      const made = await guild.channels.create({ name: 'kimaki' })
      db.prepare("INSERT INTO channel_directories VALUES (?, ?, 'text', ?, '2026')").run(made.id, path.join(data, 'projects', 'kimaki'), guild.id)
    }
    db.close()
    ready = true
  })
  await bot.login(process.env.KIMAKI_BOT_TOKEN)
}
`
export const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE channel_directories (channel_id TEXT PRIMARY KEY NOT NULL, directory TEXT NOT NULL, channel_type TEXT NOT NULL, guild_id TEXT, created_at TEXT);
CREATE TABLE guild_categories (guild_id TEXT, category_id TEXT);
CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT);
CREATE TABLE bot_tokens (app_id TEXT PRIMARY KEY, token TEXT, bot_mode TEXT, client_id TEXT, client_secret TEXT, proxy_url TEXT, last_used_at TEXT);
CREATE TABLE channel_models (channel_id TEXT PRIMARY KEY, model_id TEXT);
CREATE TABLE global_models (app_id TEXT PRIMARY KEY, model_id TEXT);
`


export const madeUpDiscord = () => http.createServer((req, res) => {
  const url = new URL(req.url!, 'http://x'), data = routes[url.pathname.replace(/^\/api\/v10/, '')], after = url.searchParams.get('after')
  const archived = url.pathname.includes('/threads/archived/')
  res.writeHead(data === undefined && !archived ? 404 : 200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(archived ? { threads: [] } : Array.isArray(data) && after && after !== '0' ? data.filter((m: { id?: string }) => !m.id || BigInt(m.id) > BigInt(after)) : data ?? { code: 10003 }))
})

/** An agent takes the first free port at its setup and opens it seconds later, so two being set up on one computer take the
 *  same. Held by the test that sets one up, in whichever run it is; ends with its process. */
export const onlyOneSetsUp = () => new Promise<() => void>((resolve) => {
  const door = net.createServer()
  const knock = () => door.listen(29971, '127.0.0.1')
  door.on('error', () => setTimeout(knock, 250)).on('listening', () => resolve(() => door.close()))
  knock()
})

/** The database of a Kimaki that has talked on Discord for a while. */
export function usedKimaki(dataDir: string) {
  const db = new DatabaseSync(path.join(dataDir, 'kimaki.db'))
  db.exec(SCHEMA)
  db.prepare("INSERT INTO bot_tokens (app_id, token, bot_mode, last_used_at) VALUES (?, 'made-up', 'self_hosted', '2026')").run(BOT)
  db.prepare("INSERT INTO channel_directories VALUES (?, ?, 'text', ?, '2026')").run(SHED, path.join(dataDir, 'shed'), G)
  db.prepare("INSERT INTO thread_sessions VALUES (?, 'ses_roses')").run(THREAD)
  db.prepare("INSERT INTO channel_models VALUES (?, 'good/model')").run(SHED)
  db.prepare("INSERT INTO global_models VALUES (?, 'usual/model')").run(BOT)
  db.close()
}
