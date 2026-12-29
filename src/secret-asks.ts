// An agent asks for keys by name (`kimaki secret ask`): the hub posts a card in its thread, where the person puts the
// values in, and they go from there straight into his vault (vault.ts). The agent hears only the names they were saved
// under, or that he dismissed it (docs/secrets-vault.md, "Keys an agent asks for").
//
// A card is a message the hub itself writes, with `secret_ask` among its extra fields. Nothing that comes in from outside
// (a bot's own message, a copy from Discord, a member's words) can carry that field, and a save is taken only for an ask
// that this table knows, so no text can pass for one.

import crypto from 'node:crypto'
import type http from 'node:http'
import { MessageType } from 'discord-api-types/v10'
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import { publicSite } from './ca.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { maskSecrets } from './mask-secrets.ts'
import type { SecretAsk } from './secret-ask-types.ts'
import { SECRET_NAME_RULE } from './vault.ts'

/** Said in a bot's hello and in the hub's answer: both know these routes. */
export const SECRET_ASK_FEATURE = 'secret-ask'
export const SECRET_ASK_SETTLED = 'SECRET_ASK_SETTLED'

const NAMES_MAX = 12
// He may paste more lines than were asked for.
const ROWS_MAX = 24
const WHY_MAX = 120

const bad = (message: string): never => { throw new HttpError(400, message) }
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!)

/** Another device was first: the app shows how it stands. */
export class AskSettled extends HttpError {
  constructor(readonly ask: SecretAsk) {
    super(409, ask.state === 'saved' ? 'These keys were already saved.' : 'This was already dismissed.')
  }
}
export class NamesTaken extends HttpError {
  constructor(readonly names: string[]) {
    super(409, `You already have ${listed(names)}`)
  }
}

export class SecretAsks {
  private serials = new Map<string, Promise<unknown>>()
  // The card that waits in a thread, if one does: at most one.
  private readonly waiting = new Map<string, string>()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    // told: its machine knows how it ended. message: the card.
    await this.db.execute(`CREATE TABLE IF NOT EXISTS secret_asks (
      id TEXT PRIMARY KEY, thread TEXT NOT NULL, machine TEXT NOT NULL, message TEXT NOT NULL, json TEXT NOT NULL,
      state TEXT NOT NULL, by_user TEXT, told INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
    )`)
    await this.db.execute('CREATE INDEX IF NOT EXISTS secret_asks_by_thread ON secret_asks (thread, state)')
    for (const row of (await this.db.execute(`SELECT thread, message FROM secret_asks WHERE state = 'open'`)).rows) {
      this.waiting.set(String(row['thread']), String(row['message']))
      void this.hub.sessions.recompute(String(row['thread']))
    }
  }
  open(thread: string): string | undefined { return this.waiting.get(thread) }

  // One change at a time in a thread: of two devices that save, the second sees what the first did.
  private async serial<T>(thread: string, work: () => Promise<T>): Promise<T> {
    const next = (this.serials.get(thread) ?? Promise.resolve()).then(work, work)
    this.serials.set(thread, next)
    try { return await next } finally {
      if (this.serials.get(thread) === next) this.serials.delete(thread)
    }
  }

  private async find(thread: string, id: string) {
    const row = (await this.db.execute({ sql: 'SELECT machine, message, json FROM secret_asks WHERE id = ? AND thread = ?', args: [id, thread] })).rows[0]
    if (!row) throw new HttpError(404, 'Unknown request')
    return { machine: String(row['machine']), message: String(row['message']), ask: JSON.parse(String(row['json'])) as SecretAsk }
  }

  private settle(ask: SecretAsk, by: string | null) {
    return { sql: `UPDATE secret_asks SET json = ?, state = ?, by_user = ?, told = ? WHERE id = ? AND state = 'open'`, args: [JSON.stringify(ask), ask.state, by, ask.state === 'replaced' ? 1 : 0, ask.id] }
  }

  // The card as it now stands, for every window that shows it. No edit of its words, so no edited mark.
  private async show(message: string, ask: SecretAsk) {
    const { count } = await this.hub.twin.prisma.message.updateMany({ where: { id: message }, data: { extra: JSON.stringify({ secret_ask: ask }) } })
    if (count) await this.hub.events.messageChanged(message)
  }

  private async settled(thread: string, machine: string, message: string, ask: SecretAsk) {
    if (this.waiting.get(thread) === message) this.waiting.delete(thread)
    await this.show(message, ask)
    void this.hub.sessions.recompute(thread)
    // Only a wake: what it finds is read with its own token, and stays until it says that it took it.
    this.hub.queues.dispatch(machine, SECRET_ASK_SETTLED, { id: ask.id }, SECRET_ASK_FEATURE)
  }

  // --- the person, in the app

  // A key somebody else puts in could send what the agent makes to an account of his: only whom it works for, or the
  // hub's owner, while they may write here. It goes into the vault of who puts it in.
  private async mayAnswer(v: Viewer, thread: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { id: true, type: true, locked: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !(await this.hub.access.can(v.userId, thread, P.READ_MESSAGE_HISTORY))) throw new HttpError(404, 'Unknown thread')
    if (!(await this.hub.access.can(v.userId, thread, this.hub.agentChats.right(thread))) || (channel.locked && !(await this.hub.access.can(v.userId, thread, P.MANAGE_THREADS)))) throw new HttpError(403, 'You cannot answer in this thread')
  }

  /** `rows`: {asked, name, value}, or {asked, name, kept: true} for one already in his vault that this machine may use. */
  async save(v: Viewer, thread: string, id: string, body: Record<string, unknown>) {
    await this.mayAnswer(v, thread)
    const answer = await this.serial(thread, async () => {
      const { machine, message, ask } = await this.find(thread, id)
      if (!this.hub.access.isHubOwner(v.userId) && ask.user_id !== v.userId) throw new HttpError(403, 'Only whom the agent works for here can answer')
      if (ask.state !== 'open') throw new AskSettled(ask)
      const given = Array.isArray(body['rows']) && body['rows'].length && body['rows'].length <= ROWS_MAX ? (body['rows'] as Array<Record<string, unknown> | null>) : bad('rows lists the keys to save')
      const rows = given.map((row) => {
        const name = typeof row?.['name'] === 'string' ? row['name'] : '', asked = row?.['asked'] ?? null
        if (asked !== null && !ask.names.includes(asked as string)) bad('asked is one of the names the agent asked for')
        const kept = row?.['kept'] === true
        if (!kept && (typeof row?.['value'] !== 'string' || !row['value'])) bad('value is required')
        return { asked: asked as string | null, name, kept, value: kept ? '' : String(row!['value']) }
      })
      const twice = (list: Array<string | null>) => new Set(list).size !== list.length
      if (twice(rows.map((r) => r.name)) || twice(rows.flatMap((r) => (r.asked === null ? [] : [r.asked])))) bad('Two keys have the same name')
      // One he kept must be there, and open to the agent that asked: nothing is opened to a machine without his passkey.
      const own = rows.some((r) => r.kept) ? await this.hub.vault.list(v.userId) : []
      for (const r of rows) if (r.kept && !own.find((s) => s.name === r.name)?.machines.includes(machine.toLowerCase())) throw new HttpError(409, `${r.name} is not open to this agent`)
      const done: SecretAsk = { ...ask, state: 'saved', saved: rows.map(({ asked, name }) => ({ asked, name })) }
      const taken = await this.hub.vault.addAll(v, rows.filter((r) => !r.kept), body['machines'], [this.settle(done, v.userId)])
      if (taken.length) throw new NamesTaken(taken)
      await this.settled(thread, machine, message, done)
      return { ask: done }
    })
    await this.given(v.userId)
    return answer
  }

  /** Something in a vault is new or open to more machines: an ask that is his to answer and whose keys are all there now, however he put them in, has its answer. */
  async given(by: string) {
    for (const row of (await this.db.execute(`SELECT id, thread, at FROM secret_asks WHERE state = 'open'`)).rows) {
      // His key is in the vault whatever becomes of a card.
      await this.end(String(row['thread']), String(row['id']), by, async (ask) => {
        if (!this.hub.access.isHubOwner(by) && ask.user_id !== by) return null
        const there = new Set(await this.hub.vault.names(ask.machine, String(row['thread']), ask.fresh ? Number(row['at']) : 0))
        return ask.names.every((name) => there.has(name)) ? { ...ask, state: 'saved', saved: ask.names.map((name) => ({ asked: name, name })) } : null
      }).catch((error) => console.error('[secret asks]', error))
    }
  }

  async computerGone(name: string) {
    for (const row of (await this.db.execute({ sql: `SELECT id, thread FROM secret_asks WHERE machine = ? COLLATE NOCASE AND state = 'open'`, args: [name] })).rows) {
      await this.end(String(row['thread']), String(row['id']), null, async (ask) => ({ ...ask, state: 'dismissed' }))
    }
  }

  // An ask that ends without a press on its card.
  private end(thread: string, id: string, by: string | null, how: (ask: SecretAsk) => Promise<SecretAsk | null>) {
    return this.serial(thread, async () => {
      const { machine, message, ask } = await this.find(thread, id), done = ask.state === 'open' ? await how(ask) : null
      if (!done) return
      await this.db.execute(this.settle(done, by))
      await this.settled(thread, machine, message, done)
    })
  }

  async dismiss(v: Viewer, thread: string, id: string) {
    await this.mayAnswer(v, thread)
    return this.serial(thread, async () => {
      const { machine, message, ask } = await this.find(thread, id)
      if (!this.hub.access.isHubOwner(v.userId) && ask.user_id !== v.userId) throw new HttpError(403, 'Only whom the agent works for here can answer')
      if (ask.state !== 'open') throw new AskSettled(ask)
      const done: SecretAsk = { ...ask, state: 'dismissed' }
      await this.db.execute(this.settle(done, v.userId))
      await this.settled(thread, machine, message, done)
      return { ask: done }
    })
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const params = match('/client/threads/:id/secret-asks/:ask/:act', pathname)
    if (!params || req.method !== 'POST') return undefined
    if (params['act'] === 'save') return this.save(v, params['id']!, params['ask']!, await readJson(req))
    if (params['act'] === 'dismiss') return this.dismiss(v, params['id']!, params['ask']!)
    return undefined
  }

  // --- the agent, with its machine's bot token

  private async ask(machine: string, body: Record<string, unknown>) {
    const thread = typeof body['thread'] === 'string' ? body['thread'] : bad('thread is required: the thread the agent works in')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { id: true, type: true, guildId: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    const owner = this.hub.sessions.summaryOf(thread)?.machine
    if (owner && owner.toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, "This thread is another machine's")
    const wanted = Array.isArray(body['names']) ? [...new Set(body['names'] as unknown[])] : []
    if (!wanted.length || wanted.length > NAMES_MAX) bad(`names lists 1 to ${NAMES_MAX} names`)
    for (const name of wanted) if (typeof name !== 'string' || !SECRET_NAME_RULE.test(name)) bad('A secret name is capital letters, digits and _, starting with a letter (like GITHUB_TOKEN)')
    const why = typeof body['for'] === 'string' && body['for'].trim() ? maskSecrets(body['for'].trim().replace(/\s+/g, ' ')).slice(0, WHY_MAX) : null
    return this.serial(thread, async () => {
      // What it may use already it does not ask him for, unless it needs a new value.
      const usable = new Set(await this.hub.vault.names(machine, thread))
      const had = body['new'] === true ? [] : (wanted as string[]).filter((name) => usable.has(name))
      const names = (wanted as string[]).filter((name) => !had.includes(name))
      if (!names.length) return { id: null, had }
      const before = (await this.db.execute({ sql: `SELECT id FROM secret_asks WHERE thread = ? AND state = 'open'`, args: [thread] })).rows
      const bots = (await this.hub.twin.prisma.user.findMany({ where: { bot: true }, select: { id: true } })).map((u) => u.id)
      const writer = await this.hub.twin.prisma.message.findFirst({ where: { channelId: thread, type: { in: [MessageType.Default, MessageType.Reply] }, authorId: { notIn: bots } }, orderBy: { id: 'desc' }, select: { authorId: true } })
      const ask: SecretAsk = { id: crypto.randomBytes(9).toString('base64url'), machine, names, why, user_id: writer?.authorId ?? null, state: 'open', ...(body['new'] === true && { fresh: true as const }) }
      // For a window from before this card, for his notifications and the thread's line in a list. The names stand in the
      // sentence: after "a key:" one would be taken for a key itself, and hidden.
      const content = `Needs ${listed(names.map((n) => `\`${n}\``))}${why ? ` ${/^(?:for|to)\b/i.test(why) ? why : `for ${why}`}` : ''}`
      const sent = await this.hub.twin.simulateUserMessage({ channelId: thread, userId: this.hub.options.config.botUserId, content, extra: { secret_ask: ask } })
      await this.db.execute({ sql: `INSERT INTO secret_asks (id, thread, machine, message, json, state, at) VALUES (?, ?, ?, ?, ?, 'open', ?)`, args: [ask.id, thread, machine, sent.id, JSON.stringify(ask), Date.now()] })
      this.waiting.set(thread, sent.id)
      for (const row of before) {
        const old = await this.find(thread, String(row['id']))
        const done: SecretAsk = { ...old.ask, state: 'replaced' }
        await this.db.execute(this.settle(done, null))
        await this.show(old.message, done)
      }
      void this.hub.sessions.recompute(thread)
      const { publicUrl } = this.hub.options.config
      return { id: ask.id, message_id: sent.id, ...(publicSite(publicUrl) && { url: `${publicUrl}/#/c/${thread}/${sent.id}` }), names, had }
    })
  }

  // How the asks of this machine ended that it has not taken yet, oldest first: names, never a value.
  private async ended(machine: string) {
    const rows = (await this.db.execute({ sql: `SELECT thread, json, by_user FROM secret_asks WHERE machine = ? COLLATE NOCASE AND told = 0 AND state != 'open' ORDER BY at`, args: [machine] })).rows
    return { asks: await Promise.all(rows.map(async (row) => {
      const ask = JSON.parse(String(row['json'])) as SecretAsk, given = new Set(ask.saved?.map((s) => s.asked))
      const by = row['by_user'] === null ? null : String(row['by_user'])
      const user = by && (await this.hub.twin.prisma.user.findUnique({ where: { id: by }, select: { username: true, globalName: true } }))
      return { id: ask.id, thread: String(row['thread']), state: ask.state, saved: ask.saved ?? [], missing: ask.state === 'saved' ? ask.names.filter((n) => !given.has(n)) : ask.names, user: { id: by, name: (user && (user.globalName || user.username)) || 'Someone' } }
    })) }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (pathname === '/hub/secret-asks' && req.method === 'POST') return this.ask(machine, await readJson(req))
    if (pathname === '/hub/secret-asks/ended' && req.method === 'GET') return this.ended(machine)
    const params = match('/hub/secret-asks/:id/told', pathname)
    if (params && req.method === 'POST') {
      req.resume()
      const { rowsAffected } = await this.db.execute({ sql: `UPDATE secret_asks SET told = 1 WHERE id = ? AND machine = ? COLLATE NOCASE AND state != 'open'`, args: [params['id']!, machine] })
      if (!rowsAffected) throw new HttpError(404, 'Unknown request')
      return {}
    }
    throw new HttpError(404, 'Not found')
  }

  /** A card deleted while it waits can be answered by nobody: its agent hears that it was dismissed. */
  async deleted(messages: string[]) {
    for (const message of messages) {
      const row = (await this.db.execute({ sql: `SELECT id, thread FROM secret_asks WHERE message = ? AND state = 'open'`, args: [message] })).rows[0]
      if (!row) continue
      await this.end(String(row['thread']), String(row['id']), null, async (ask) => ({ ...ask, state: 'dismissed' }))
    }
  }

  /** The thread is gone, and with it everything asked in it. */
  async removed(thread: string) {
    this.waiting.delete(thread)
    await this.db.execute({ sql: 'DELETE FROM secret_asks WHERE thread = ?', args: [thread] })
  }
}

/** Whether a message is an ask, and one that still waits for him. */
export function askState(extra: string | null): 'open' | 'over' | null {
  if (!extra?.includes('"secret_ask":{')) return null
  return (JSON.parse(extra) as { secret_ask?: SecretAsk }).secret_ask?.state === 'open' ? 'open' : 'over'
}
