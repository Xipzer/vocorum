// "Move from Discord" for whoever has no Kimaki there: a bot of the person's own, made on Discord's page. Its token is pasted
// once; with it the hub finds whose the bot is, turns on what it needs to read, gives the link that puts it into a server, and
// brings that server over with the import (import.ts). It reads there, and writes nothing.

import fs from 'node:fs'
import path from 'node:path'
import { P } from '../access.ts'
import { HttpError } from '../auth.ts'
import type { HubPaths } from '../config.ts'
import type { Overwrite } from '../store.ts'
import { AGAIN_MS, againAfter, comesAgain, lacksOf, readsOf, type Lacks } from './connect.ts'
import { detach, jobs, readJson, writeJson } from './local.ts'
import { iconOf, minutesLeft } from './icons.ts'
import { DiscordRest, restOf, TEXT_TYPES } from './rest.ts'
import { READS, shutTo } from './rights.ts'
import type { Named } from './side.ts'
import { agentHere, ownerOf, type DiscordUser } from './theirs.ts'
import { theirsHere } from './move.ts'

// In /client/state features, to the hub's owner.
export const DISCORD_BRING_FEATURE = 'discord-bring'

/** `closed`: its channels the bot may not read, by name. stopped: begun, and nothing works on it now. */
export type BringServer = { id: string; name: string; icon: string | null; channels: number; people: number | null; written: boolean; closed: string[]; state: 'found' | 'reading' | 'here' | 'stopped'; read?: number; of?: number; left?: number; /** Of one that is here: what did not come. */ lacks?: Lacks }
export type Bring = { /** Not beside a Kimaki on Discord: that way is better (move.ts). */ offered: boolean; /** The agent of the hub's computer, which can do all this too. */ agent: string | null; /** What comes next: its token, the bot's server, or what to bring. */ stage: 'token' | 'server' | 'ready'; link: string | null; failed: string | null; servers: BringServer[] }

type Run = { at: string; servers: string[]; /** Runs of its own accord, one after another, for what did not come. */ tries?: number }
type Kept = { token: string; bot: Named; /** Its number in a link: an old bot's own is another. */ app: string; asked: Named[]; run?: Run; /** Whose bot it is, where that made the account the owner's. */ owner?: string }

const file = (paths: HubPaths) => path.join(paths.root, 'discord-bring.json')
const kept = (paths: HubPaths) => readJson<Kept | null>(file(paths), null)
const keep = (paths: HubPaths, next: Kept) => writeJson(file(paths), next)

/** Its token, for the import. */
export function bringLogin(paths: HubPaths) {
  const login = kept(paths)
  if (!login) throw new Error('No Discord bot was given in the app. Pass --token-file <file>, or --kimaki.')
  return { token: login.token }
}

// How long somebody who looks at the page waits for Discord.
const ANSWERS_MS = 8_000
const asks = (token: string) => {
  const rest = restOf({ token })
  rest.within = ANSWERS_MS
  return rest
}

// --- its token

const TOKEN = /^[\w-]{20,40}\.[\w-]{5,10}\.[\w-]{25,60}$/
const CONTENT = 1 << 19, MEMBERS = 1 << 15
/** The same two for a bot that is in a hundred servers, which Discord gives by hand. */
const HAS = { content: CONTENT | (1 << 18), members: MEMBERS | (1 << 14) }
const NO_ANSWER = 'Discord did not answer. Try again.'
const UNKNOWN = 'Discord does not know this token. Press Reset Token again.'

/** Keeps it when Discord knows it and lets the bot read. Answers whose bot it is, where Discord says so and the owner's account
 *  there is not `known`: a bot may be another person's, and what this account wrote is shown as the owner's. */
export async function takeToken(paths: HubPaths, pasted: unknown, known: boolean): Promise<string | null> {
  const token = typeof pasted === 'string' ? pasted.trim().replace(/^Bot\s+/i, '') : ''
  if (!TOKEN.test(token)) throw new HttpError(400, 'This is not the token. Press Reset Token, then Copy.')
  const rest = asks(token), me = await rest.call<DiscordUser>('GET', '/users/@me')
  if (me.status === 401) throw new HttpError(400, UNKNOWN)
  if (!me.data) throw new HttpError(502, NO_ANSWER)
  const app = await appOf(rest)
  if (!(await reads(rest, app.flags ?? 0))) throw new HttpError(409, 'Turn on Message Content Intent under Bot, then paste again.')
  const before = kept(paths), owner = known ? before?.owner : (await ownerOf(rest, [], false).catch(() => null))?.id
  keep(paths, { token, app: app.id, bot: { id: me.data.id, name: me.data.global_name || me.data.username || me.data.id }, asked: before?.bot.id === me.data.id ? before.asked : [], ...(owner && { owner }) })
  seen = null
  details.clear()
  return known ? null : (owner ?? null)
}

async function appOf(rest: DiscordRest) {
  const app = await rest.call<{ id: string; flags?: number }>('GET', '/applications/@me')
  if (!app.data) throw new HttpError(502, NO_ANSWER)
  return app.data
}

/** Without these Discord sends other people's messages empty, and no list of who is in the server. */
async function reads(rest: DiscordRest, flags: number): Promise<boolean> {
  if (flags & HAS.content && flags & HAS.members) return true
  const now = await rest.call<{ flags?: number }>('PATCH', '/applications/@me', { flags: flags | (flags & HAS.content ? 0 : CONTENT) | (flags & HAS.members ? 0 : MEMBERS) })
  return Boolean((now.data?.flags ?? flags) & HAS.content)
}

// View Channels and Read Message History, and nothing else.
const linkFor = (app: string) => `https://discord.com/oauth2/authorize?client_id=${app}&scope=bot&permissions=${READS}`

// --- its servers

type Guild = { id: string; name: string; icon?: string | null }
type Whole = Guild & { owner_id?: string; roles?: Array<{ id: string; permissions: string }>; approximate_member_count?: number }
type Channel = { id: string; type: number; name?: string; last_message_id?: string | null; permission_overwrites?: Overwrite[] }
type Looked = Pick<BringServer, 'channels' | 'people' | 'written' | 'closed'>

const MOST = 1000
async function lookAt(rest: DiscordRest, guild: Guild, bot: string): Promise<Looked> {
  const [whole, channels, members] = await Promise.all([
    rest.maybe<Whole>(`/guilds/${guild.id}?with_counts=true`), rest.maybe<Channel[]>(`/guilds/${guild.id}/channels`),
    rest.maybe<Array<{ user: { bot?: boolean } }>>(`/guilds/${guild.id}/members?limit=${MOST}`),
  ])
  const chats = (channels ?? []).filter((c) => TEXT_TYPES.has(c.type)), shut = await shutTo(rest, whole, chats, bot)
  return {
    channels: chats.length,
    people: members && members.length < MOST ? members.filter((m) => !m.user.bot).length : (whole?.approximate_member_count ?? null),
    written: chats.some((c) => c.last_message_id),
    closed: chats.filter((c) => shut.has(c.id)).map((c) => c.name ?? c.id),
  }
}

type Seen = { at: number; token: string; servers: Promise<Array<Guild & Looked & { icon: string | null }> | 'refused' | null> }
let seen: Seen | null = null
// The page asks every three seconds while it waits for a server.
const FRESH_MS = 2_500
const details = new Map<string, { at: number; is: Promise<Looked> }>()
const DETAILS_MS = 60_000
// He is giving the bot what it lacks.
const CLOSED_MS = 5_000

function serversOf(login: Kept): Seen['servers'] {
  if (seen && seen.token === login.token && Date.now() - seen.at < FRESH_MS) return seen.servers
  const rest = asks(login.token)
  const servers = rest.call<Guild[]>('GET', '/users/@me/guilds?limit=200').then(async (answer) => {
    if (answer.status === 401) return 'refused' as const
    if (!answer.data) return null
    return Promise.all(answer.data.map(async (g) => {
      let known = details.get(g.id)
      if (!known || Date.now() - known.at > ((await known.is.catch(() => null))?.closed.length ? CLOSED_MS : DETAILS_MS)) details.set(g.id, known = { at: Date.now(), is: lookAt(rest, g, login.bot.id) })
      const is = await known.is.catch(() => { details.delete(g.id); return { channels: 0, people: null, written: true, closed: [] } })
      return { id: g.id, name: g.name, icon: g.icon ? await iconOf(g.id, g.icon) : null, ...is }
    }))
  })
  seen = { at: Date.now(), token: login.token, servers }
  return servers
}

export const lastRun = (paths: HubPaths) => readJson<{ started?: string; finished?: string | null }>(path.join(paths.root, 'import', 'report.json'), {})
export const running = async (paths: HubPaths) => (await jobs(paths)).some((job) => job.name === 'import' && job.running)
// Between the press and the job's first word.
const BEGINS_MS = 15_000
/** How long after its start the hub goes on with what was cut off. */
export const WAKES_MS = 5_000
// Begun before this hub was started, and not at work now: it was cut off with it, or gets another try.
const before = (at: number) => at < Date.now() - process.uptime() * 1000

export async function bringNow(paths: HubPaths): Promise<Bring> {
  const login = kept(paths), agent = (await agentHere(paths).catch(() => null))?.machine ?? null
  const nothing = { offered: login !== null || !(await theirsHere(paths)), agent, stage: 'token' as const, link: null, servers: [] }
  if (!login) return { ...nothing, failed: null }
  const found = await serversOf(login), link = linkFor(login.app)
  if (found === 'refused' && !login.asked.length) return { ...nothing, failed: UNKNOWN }
  // Discord out of reach, or done with this bot: what is here stays named.
  const there = Array.isArray(found) ? found : []
  const servers = [...there, ...login.asked.filter((g) => !there.some((s) => s.id === g.id)).map((g) => ({ ...g, icon: null, channels: 0, people: null, written: true, closed: [] }))]
  const works = await running(paths), report = readsOf(paths), at = Date.parse(login.run?.at ?? '') || 0
  const begins = Date.now() - at < BEGINS_MS, wakes = before(at) && process.uptime() * 1000 < WAKES_MS + BEGINS_MS, begun = Date.parse(lastRun(paths).started ?? '') >= at
  return {
    offered: true,
    agent,
    stage: servers.length ? 'ready' : 'server',
    link,
    failed: found === 'refused' ? UNKNOWN : found ? null : NO_ANSWER,
    servers: servers.map((g): BringServer => {
      const read = report[g.id], of = read ? read.channels + read.threads : 0, got = read ? read.complete + (read.unreadable?.length ?? 0) : 0
      if (!login.asked.some((a) => a.id === g.id)) return { ...g, state: 'found' }
      const inRun = login.run?.servers.includes(g.id) === true
      // One that is here does not go on at the hub's start: goOnBringing.
      if (read?.whole ? (works || begins) && inRun && (!begun || got < of) : works || begins || wakes) {
        const left = read ? minutesLeft(g.id, got, of) : null
        return { ...g, state: 'reading', ...(of > 0 && { read: got, of }), ...(left !== null && { left }) }
      }
      const lacks = read?.whole ? lacksOf(read) : null
      return { ...g, state: read?.whole ? 'here' : 'stopped', ...(lacks && { lacks }) }
    }),
  }
}

/** Brings it over, goes on where it stopped, or fetches what is new. A server asked for while another is read comes after it. */
export async function bringServer(paths: HubPaths, id: string): Promise<void> {
  const login = kept(paths), now = login && (await bringNow(paths)), server = now?.servers.find((g) => g.id === id)
  const there = login && (await serversOf(login))
  if (!login || !server || (Array.isArray(there) && !there.some((g) => g.id === id))) throw new HttpError(404, 'The bot is not in this server any more.')
  if (server.channels > 0 && server.closed.length === server.channels) throw new HttpError(409, 'The bot may not read anything there.')
  const asked = [...login.asked.filter((g) => g.id !== id), { id, name: server.name }]
  keep(paths, { ...login, asked })
  if (!(await running(paths))) await read(paths, server.state === 'here' ? [id] : left(paths, asked).filter((one) => !Array.isArray(there) || there.some((g) => g.id === one)), server.state === 'here')
}

const left = (paths: HubPaths, asked: Named[]) => { const report = readsOf(paths); return asked.filter((g) => !report[g.id]?.whole).map((g) => g.id) }

async function read(paths: HubPaths, servers: string[], quick: boolean, tries = 0) {
  // Without a name the import takes every server the bot is in.
  if (!servers.length) return
  // Discord was asked meanwhile, and somebody may have pressed.
  if (await running(paths)) return
  keep(paths, { ...kept(paths)!, run: { at: new Date().toISOString(), servers, ...(tries && { tries }) } })
  await detach(paths, 'import', ['discord', 'import', ...servers, '--bring', ...(quick ? ['--quick'] : [])])
}

// One that failed ends in its own words, and gets time. One that was cut off has none.
const CUT_OFF_MS = 60_000
/** What was cut off (the computer went off), what waited for another server, and what did not come, goes on by itself. */
export async function goOnBringing(paths: HubPaths, now = Date.now()): Promise<void> {
  const login = kept(paths)
  if (!login) return
  const last = login.run, at = Date.parse(last?.at ?? '') || 0, tries = last?.tries ?? 0, report = readsOf(paths)
  // Counted from its end: a long one would be followed at once.
  const ended = Math.max(at, Date.parse(lastRun(paths).finished ?? '') || 0)
  const lacking = now - ended < againAfter(tries) ? [] : login.asked.filter((g) => comesAgain(lacksOf(report[g.id]))).map((g) => g.id)
  if ((!left(paths, login.asked).length && !lacking.length) || (await running(paths))) return
  const there = await serversOf(login)
  if (!Array.isArray(there)) return
  // One the bot was put out of ends a run where it stands, and those after it would never come.
  const open = (ids: string[]) => ids.filter((id) => there.some((g) => g.id === id))
  const servers = open(left(paths, login.asked)), short = open(lacking)
  if (!servers.length) {
    if (short.length) await read(paths, short, true, tries + 1)
    return
  }
  if (last && !before(at) && servers.every((id) => last.servers.includes(id))) {
    const said = lastRun(paths), cutOff = Date.parse(said.started ?? '') >= at && !said.finished
    if (now - at < (cutOff ? CUT_OFF_MS : AGAIN_MS)) return
  }
  await read(paths, servers, false)
}

/** Done with Discord: the token goes. What came over stays. Answers the account that is not the owner's after all: a bot given up
 *  before anything was brought with it was the wrong one. */
export async function forgetBot(paths: HubPaths): Promise<string | null> {
  const login = kept(paths)
  if (login && (await running(paths))) throw new HttpError(409, 'A server is still coming over.')
  fs.rmSync(file(paths), { force: true })
  seen = null
  details.clear()
  return login?.asked.length ? null : (login?.owner ?? null)
}
