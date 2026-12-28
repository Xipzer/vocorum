// "Move from Discord" as the app shows it (Setup and health, the first steps): what is on this computer, how far
// the move is, and for each server whether both sides show the same. The work itself is connect.ts.

import path from 'node:path'
import type { HubPaths } from '../config.ts'
import type { Check } from '../doctor.ts'
import { JOB, againAfter, comesAgain, lacksOf, startDiscordJob, notWhileUpdating, readsOf, startHistory, namesFromTerminal, togetherByHand, trustNow, withoutCopy, type Lacks } from './connect.ts'
import { discordRuns, lookAtDiscord, startDiscordSide, type Found } from './theirs.ts'
import { machineName } from '../machine-names.ts'
import { jobs, openHubDb, readJson } from './local.ts'
import { iconOf, minutesLeft } from './icons.ts'
import { kimakiLogin } from './login.ts'
import { goOnBringing, lastRun, running, WAKES_MS } from './bring.ts'
import { restOf, snowflakeTime, TEXT_TYPES } from './rest.ts'
import { cutOff, discordPeer, going, readSide, type ConnectStage } from './side.ts'

// In /client/state features, to the hub's owner.
export const DISCORD_MOVE_FEATURE = 'discord-move'

/** off: the Discord side does not run. reading: the history is on its way. behind: Discord has something newer than is here. */
export type InStep = { id: string; name: string; state: 'step' | 'off' | 'reading' | 'behind' | 'unknown'; read?: number; of?: number; /** Minutes left, at the pace since it was first asked. */ left?: number; /** Of one that is behind: messages and files that did not come. */ lacks?: Lacks }
export type Move = {
  /** Asked for at the hub's own computer: only there it is begun. */
  here: boolean
  computer: string
  found: { bot: string; you: string | null; threads: number; /** Names of what comes along from the person's Terminal. */ keys: string[]; /** It works without sending anything to Discord too: the Kimaki here can. */ without: boolean; servers: Array<{ id: string; name: string; icon: string | null }> } | null
  /** Null: not begun, or taken back. */
  stage: ConnectStage | null
  failed: string | null
  on: boolean
  servers: InStep[]
}

const KEEP_MS = 60_000
let looked: { at: number; found: Promise<(Found & { keys: string[]; without: boolean }) | null> } | null = null
function look(paths: HubPaths) {
  if (!looked || Date.now() - looked.at > KEEP_MS) looked = { at: Date.now(), found: lookAtDiscord().then(async (found) => found && !(await togetherByHand(paths, found.dataDir)) ? { ...found, keys: await namesFromTerminal(found.dataDir), without: await withoutCopy(paths) } : null).catch(() => null) }
  return looked.found
}

/** A Kimaki that talks to Discord is on this computer, moved or not. */
export const theirsHere = async (paths: HubPaths) => discordPeer(paths) !== null || (await look(paths).then((found) => found !== null, () => true))

// The job says itself how far it is, a second or two after the press.
let pressed: { at: number; stage: 'look' | 'back' } | null = null
const BEGINS_MS = 20_000
export async function begin(paths: HubPaths, copy: boolean | null) {
  pressed = { at: Date.now(), stage: copy === null ? 'back' : 'look' }
  await startDiscordJob(paths, copy === null ? ['disconnect'] : ['connect', copy ? '--copy' : '--no-copy']).catch((error) => {
    pressed = null
    throw error
  })
}

// The page says that long that a move cut off is at work, then what it is, with its button. Tried again it still is.
const SOON_MS = 5 * 60_000
/** For goes-on.ts. */
export const moveStands = (paths: HubPaths) => (cutOff(readSide(paths)) ? 'cut' as const : false)
export async function moveGoesOn(paths: HubPaths) {
  const side = readSide(paths)
  // Without the internet one asks Discord for minutes.
  if (!cutOff(side) || (await jobs(paths)).some((job) => job.name === JOB && job.running)) return
  await startDiscordJob(paths, side.stage === 'back' ? ['disconnect'] : ['connect', side.copy ? '--copy' : '--no-copy'])
}

export async function moveNow(paths: HubPaths, here: boolean): Promise<Move> {
  const side = readSide(paths)
  if (pressed && (Date.now() - pressed.at > BEGINS_MS || going(side) || (pressed.stage === 'back' ? !side : Date.parse(side?.at ?? '') > pressed.at))) pressed = null
  if (pressed) return { here, computer: machineName(), found: null, stage: pressed.stage, failed: null, on: false, servers: [] }
  const on = side?.was !== undefined && side.stage !== 'failed', begins = cutOff(side) && Math.min(Date.now() - Date.parse(side.at), process.uptime() * 1000) < SOON_MS, working = going(side) || begins
  const found = on || working ? null : await look(paths)
  return {
    here,
    computer: machineName(),
    found: found?.servers.length
      ? { bot: found.bot.name, you: found.you?.name ?? null, threads: found.threads, keys: found.keys, without: found.without, servers: await Promise.all(found.servers.map(async ({ id, name, icon }) => ({ id, name, icon: icon ? await iconOf(id, icon) : null }))) }
      : null,
    // A job that ended without a word: the computer went off.
    stage: !side ? null : working || side.stage === 'ready' ? side.stage : 'failed',
    failed: side?.failed ?? null,
    on,
    servers: on && !working ? await inStep(paths) : [],
  }
}

type Chat = { id: string; type: number; last_message_id?: string | null }
type Said = { id: string; author: { bot?: boolean }; type?: number }
// Discord's newest words of this many chats of a server are looked for here.
const NEWEST = 5
// Doctor and Setup and health wait for this: a Discord out of reach is said soon.
const ANSWERS_MS = 8_000
// What was just said is on its way.
const ON_ITS_WAY_MS = 20_000
// A message somebody wrote; the others are Discord's own lines.
const WRITTEN = new Set([0, 19])

/** Measured, not assumed: what people said last on Discord is looked for here. */
export async function inStep(paths: HubPaths): Promise<InStep[]> {
  const side = readSide(paths)
  if (!side) return []
  const all = (state: InStep['state']) => side.servers.map((g): InStep => ({ ...g, state }))
  if (!(await discordRuns(paths))) return all('off')
  const reads = readsOf(paths), first = side.servers.filter((g) => !reads[g.id]?.whole)
  if (first.length && (await jobs(paths)).some((job) => job.name === 'import' && job.running)) {
    return side.servers.map((g) => {
      if (!first.includes(g)) return { ...g, state: 'step' }
      const read = reads[g.id]
      if (!read) return { ...g, state: 'reading' }
      const of = read.channels + read.threads, left = minutesLeft(g.id, read.complete, of)
      return { ...g, state: 'reading', read: read.complete, of, ...(left !== null && { left }) }
    })
  }
  const login = await kimakiLogin(side.dataDir)
  if (!login) return all('off')
  const rest = restOf(login), hub = openHubDb(paths)
  rest.within = ANSWERS_MS
  try {
    return await Promise.all(side.servers.map(async (g): Promise<InStep> => {
      const read = await Promise.all([rest.maybe<Chat[]>(`/guilds/${g.id}/channels`), rest.maybe<{ threads: Chat[] }>(`/guilds/${g.id}/threads/active`)]).catch(() => null)
      if (!read?.[0]) return { ...g, state: 'unknown' }
      const chats = [...read[0].filter((c) => TEXT_TYPES.has(c.type)), ...(read[1]?.threads ?? [])].filter((c) => c.last_message_id)
      const newest = chats.sort((a, b) => (BigInt(a.last_message_id!) > BigInt(b.last_message_id!) ? -1 : 1)).slice(0, NEWEST)
      for (const chat of newest) {
        const said = (await rest.maybe<Said[]>(`/channels/${chat.id}/messages?limit=20`).catch(() => null)) ?? []
        // The agent's own words have another id on each side.
        const last = said.find((m) => !m.author.bot && WRITTEN.has(m.type ?? 0) && Date.now() - snowflakeTime(m.id) > ON_ITS_WAY_MS)
        // Also one that was deleted here has come.
        if (last && !(await hub.execute({ sql: 'SELECT 1 FROM message_origins WHERE message_id = CAST(? AS INTEGER)', args: [last.id] })).rows.length) return { ...g, state: 'behind' }
      }
      const lacks = lacksOf(reads[g.id])
      return comesAgain(lacks) ? { ...g, state: 'behind', lacks: lacks! } : { ...g, state: 'step' }
    }))
  } finally {
    hub.close()
  }
}

const LINE: Record<InStep['state'], (g: InStep) => string> = {
  step: () => 'In step with Discord',
  off: () => 'Discord side is not running',
  reading: (g) => (g.of ? `History: ${g.read} of ${g.of} channels and threads` : 'History is on its way'),
  behind: (g) => (g.lacks ? `${g.lacks.messages + g.lacks.files} of its messages or files did not come over` : 'Discord has newer messages'),
  unknown: () => 'Discord did not answer',
}

const CURE: Partial<Record<InStep['state'], string>> = { off: 'Start', behind: 'Catch up' }

/** The same for `vocorum doctor` and wherever a check is shown: one for each server. */
export const discordSideChecks = (servers: InStep[]): Check[] =>
  servers.map((g) => ({
    id: `discord-side ${g.id}`,
    status: g.state === 'step' || g.state === 'reading' ? 'ok' : 'warn',
    detail: LINE[g.state](g),
    said: { title: g.name, group: 'discord', ...(CURE[g.state] && { cure: CURE[g.state] }) },
    ...(CURE[g.state] && { fix: `Settings, Setup and health: ${CURE[g.state]}` }),
  }))

/** The one button of such a row. */
export async function mend(paths: HubPaths) {
  if (!discordPeer(paths)) return
  await notWhileUpdating(paths)
  if (!(await discordRuns(paths))) await startDiscordSide(paths)
  await startHistory(paths, discordPeer(paths)!, { quick: true })
}

const LOOK_MS = 60_000
const DAY = 24 * 3600_000

/** What Discord got while this computer slept or a side was off comes by itself: at the hub's start, when the Discord side is back, after a sleep, once a day, and when a run left something for the next. */
export class CatchUp {
  private timer: NodeJS.Timeout | null = null
  private first: NodeJS.Timeout | null = null
  private last = 0
  private seen = 0
  private ran: boolean | null = null
  private tries = 0

  constructor(private readonly paths: HubPaths) {}

  start(everyMs = LOOK_MS) {
    this.first = setTimeout(() => void this.bring(), WAKES_MS).unref()
    this.timer = setInterval(() => void this.look().catch((error) => console.warn(`vocorum: catching up with Discord (${(error as Error).message})`)), everyMs)
    this.timer.unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    if (this.first) clearTimeout(this.first)
  }

  private bring() {
    return goOnBringing(this.paths).catch((error) => console.warn(`vocorum: a server from Discord did not go on (${(error as Error).message})`))
  }

  async look(now = Date.now()) {
    await this.bring()
    const slept = this.seen > 0 && now - this.seen > 3 * LOOK_MS
    this.seen = now
    const dataDir = discordPeer(this.paths)
    if (!dataDir || going(readSide(this.paths))) return
    await trustNow(this.paths)
    const runs = await discordRuns(this.paths), back = runs && this.ran !== true
    this.ran = runs
    // A run writes its report anew as it goes: before it comes to what failed, nothing seems to be missing. One begun by hand or
    // by a timer is no job of the hub's, and only its report tells that it works.
    const works = (await running(this.paths)) || !lastRun(this.paths).finished
    const reads = readsOf(this.paths), short = (readSide(this.paths)?.servers ?? []).some((g) => comesAgain(lacksOf(reads[g.id])))
    if (!short && !works) this.tries = 0
    const again = short && !works && now - Math.max(this.last, Date.parse(lastRun(this.paths).finished!)) > againAfter(this.tries)
    if (!runs || !(slept || back || again || now - this.last > DAY || (now - this.last > 5 * LOOK_MS && this.waits()))) return
    if (again) this.tries++
    this.last = now
    await startHistory(this.paths, dataDir, { quick: true })
  }

  private waits() {
    return Object.keys(readJson<Record<string, string>>(path.join(this.paths.root, 'import', 'read-again.json'), {})).length > 0
  }
}
