// What agents finished today (docs/daily-use.md, "Today"): the last list of the Today board. A script reads it off the
// chats, no model writes it: a run that is over has its footer line, and what its agent said just before is what it did.
//
// Nothing is kept: the ids of the footers are looked up when someone opens the board, then only the newer ones, and the
// words are read from the messages at each answer, so an edited or deleted one never lives on here. An extension can add
// what it knows to be in place (HubExtension.outcomes).

import type http from 'node:http'
import { readable } from './access.ts'
import type { Viewer } from './client-api.ts'
import { HttpError } from './auth.ts'
import { match } from './http.ts'
import type { Hub } from './hub.ts'
import { fromFriend } from './writer-in.ts'
import { envelopeSource, withoutLines } from './writers.ts'
import { maskSecrets, REDACTED } from './mask-secrets.ts'
import { displayText } from './hidden-words.ts'
import { deliveryOf, isToolOnly, plainText, wordsOf, type LiteMessage } from './sessions.ts'
import { hideSpoilers } from './spoiler-text.ts'
import { RUN_FOOTER } from './thread-model.ts'
import type { Outcome, TodayReply, TodayRun, TodayThread } from './today-types.ts'

export const TODAY_FEATURE = 'today'
const HOUR = 3_600_000
// A day in the zone farthest from here, and the summer hour.
const LONGEST = 26 * HOUR
const LINE_MAX = 160
// Fewer letters say nothing by themselves: "Done.", "Two things".
const SHORT = 24
const SENTENCE = new RegExp(`^.{${SHORT},}?[.!?](?=\\s|$)`)
// How far above its footer a run's words are looked for, and how many of a thread's runs are read out.
const ABOVE = 14
const RUNS = 20

export const snowflake = (ms: number) => String((BigInt(Math.max(0, Math.floor(ms) - 1_420_070_400_000))) << 22n)
const timeOf = (id: string) => Number((BigInt(id) >> 22n) + 1_420_070_400_000n)

/** The first thing said, as one line: its first sentence, not a heading, a table or code, unless there is nothing else.
 *  A secret is hidden before lines are joined and cut: only the whole message shows that it is one. By the rules of what
 *  leaves its chat (a step, a queue), which also know a value by the name before or above it. */
export function firstLine(content: string): string {
  const parts = hideSpoilers(withoutLines(displayText(maskSecrets(content.replace(RUN_FOOTER, ''))))).replace(/```[\s\S]*?(?:```|$)/g, '\n\n').split(/\n\s*\n|\n(?=\s*(?:[-*#>|]|\d+\.)\s?)/)
  const read = (part: string) => plainText(part.replace(/^\s*[-*]\s+/, '')).replace(/^\d+\.\s+/, '')
  // A few words in bold by themselves (whom it is for, what follows) are a heading too.
  const heads = (p: string) => /^\s*(#|\||-#)/.test(p) || (/^\s*(\*\*|__)(?:(?!\1).)+\1:?\s*$/.test(p) && read(p).length < SHORT)
  const part = parts.find((p) => p.trim() && !heads(p) && read(p) && read(p) !== REDACTED) ?? parts.find((p) => !/^\s*(\||-#)/.test(p) && read(p))
  if (!part) return ''
  const words = read(part), line = (SENTENCE.exec(words)?.[0] ?? words).replace(/[.:]$/, '')
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1).replace(/\s+\S*$/, '')}…` : line
}

export class Today {
  // Each thread's footers from `from` on, oldest first, as far as `last`.
  private runs = new Map<string, string[]>()
  private from = Infinity
  private last = ''
  private looking: Promise<void> = Promise.resolve()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.twin.prisma
  }

  private look(since: number): Promise<void> {
    const next = this.looking.catch(() => {}).then(async () => {
      if (since < this.from) {
        this.runs.clear()
        this.from = since
        this.last = snowflake(since)
      }
      const authors = this.hub.sessions.agentAuthors()
      // Two written at once may be stored in the other order: the last minute is read again.
      const after = snowflake(Math.max(this.from, timeOf(this.last) - 60_000))
      const found = await this.db.message.findMany({ where: { id: { gt: after }, authorId: { in: authors }, content: { startsWith: '-# *', contains: '⋅' } }, orderBy: { id: 'asc' }, select: { id: true, channelId: true, content: true } })
      for (const m of found) {
        if (m.id > this.last) this.last = m.id
        if (!RUN_FOOTER.test(m.content)) continue
        const list = this.runs.get(m.channelId)
        if (!list) this.runs.set(m.channelId, [m.id])
        else if (!list.includes(m.id)) list.push(m.id), list.sort()
      }
      const old = snowflake(Date.now() - LONGEST)
      if (snowflake(this.from) >= old) return
      this.from = timeOf(old)
      for (const [id, list] of this.runs) {
        const kept = list.filter((m) => m >= old)
        if (kept.length) this.runs.set(id, kept)
        else this.runs.delete(id)
      }
    })
    this.looking = next
    return next
  }

  // What its agent said last before this footer, whole: from after its last step, or after what someone sent it.
  private async words(channelId: string, footer: string): Promise<TodayRun | null> {
    const authors = new Set(this.hub.sessions.agentAuthors())
    const rows = await this.db.message.findMany({ where: { channelId, id: { lte: footer } }, orderBy: { id: 'desc' }, take: ABOVE })
    // Deleted meanwhile.
    if (rows[0]?.id !== footer) return null
    let said: (typeof rows)[number] | undefined
    for (const row of rows.slice(1)) {
      if (fromFriend(row.extra)) continue
      if (!authors.has(row.authorId) || (row.type !== 0 && row.type !== 19) || envelopeSource(row.embeds) || /^-# » /.test(row.content)) break
      const m = lite(row)
      if (isToolOnly(m) || (RUN_FOOTER.test(row.content) && row.content.startsWith('-# *'))) break
      if (firstLine(wordsOf(m))) said = row
    }
    return { at: timeOf(footer), text: said ? firstLine(wordsOf(lite(said))) : '', message_id: said?.id ?? footer }
  }

  private async outcomes(since: number, may: Set<string>) {
    const all = await Promise.all(this.hub.extensions.map((e) => Promise.resolve(e.outcomes?.(since)).catch((error) => (console.error(`[today] ${e.id}:`, error), undefined))))
    const by = new Map<string, Outcome[]>()
    for (const o of all.flatMap((list) => list ?? []).sort((a, b) => b.at - a.at)) if (may.has(o.thread) && o.at >= since) by.set(o.thread, [...(by.get(o.thread) ?? []), o])
    return by
  }

  // GET /client/today?since=<ms>: one line for each thread in which a run ended since then, newest first.
  // GET /client/today/<thread>?since=<ms>: that thread's, one by one.
  async handleClient(req: http.IncomingMessage, url: URL, v: Viewer): Promise<unknown> {
    const one = match('/client/today/:thread', url.pathname)?.['thread']
    if (req.method !== 'GET' || (!one && url.pathname !== '/client/today')) return undefined
    const since = Number(url.searchParams.get('since')), now = Date.now()
    if (!Number.isFinite(since) || since <= 0 || since > now) throw new HttpError(400, 'since must be a time in milliseconds')
    const start = Math.max(since, now - LONGEST), first = snowflake(start)
    const may = readable(await this.hub.access.view(v.userId))
    if (one && !may.has(one)) throw new HttpError(404, 'Unknown thread')
    const [, outcomes] = await Promise.all([this.look(start), this.outcomes(start, may)])
    const ended = (id: string) => (this.runs.get(id) ?? []).filter((m) => m >= first)
    const told = (o: Outcome): TodayRun => ({ at: o.at, text: displayText(maskSecrets(o.text)), state: o.state })
    if (one) {
      const runs = (await Promise.all(ended(one).slice(-RUNS).map((m) => this.words(one, m)))).filter((r) => r !== null && r.text) as TodayRun[]
      return { runs: [...runs, ...(outcomes.get(one) ?? []).map(told)].sort((a, b) => b.at - a.at).slice(0, RUNS) }
    }
    const ids = [...new Set([...this.runs.keys(), ...outcomes.keys()])].filter((id) => may.has(id) && (outcomes.has(id) || ended(id).length))
    const channels = new Map((await this.db.channel.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, parentId: true } })).map((c) => [c.id, c]))
    const parents = new Map((await this.db.channel.findMany({ where: { id: { in: [...new Set([...channels.values()].flatMap((c) => c.parentId ?? []))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]))
    const threads: TodayThread[] = []
    for (const id of ids) {
      const c = channels.get(id)
      if (!c) continue
      const runs = ended(id), done = outcomes.get(id)
      let line: TodayRun | null = done?.[0] ? told(done[0]) : null
      // The newest that says something; one that ended without a word says nothing of the day.
      for (const m of line ? [] : runs.slice(-3).reverse()) if ((line = await this.words(id, m))?.text) break
      if (!line?.text) continue
      const session = this.hub.sessions.summaryOf(id)
      threads.push({ ...line, id, title: session?.title ?? (plainText(c.name ?? '') || 'untitled'), project: session?.project ?? parents.get(c.parentId ?? '') ?? null, machine: session?.machine ?? null, runs: runs.length + (done?.length ?? 0) })
    }
    const reply: TodayReply = { since: start, threads: threads.sort((a, b) => b.at - a.at), jobs: this.hub.jobs.running(may) }
    return reply
  }
}

const json = (text: string) => { try { return JSON.parse(text) } catch { return [] } }
const lite = (r: { id: string; authorId: string; type: number; content: string; components: string; attachments: string; timestamp: Date; extra: string | null }): LiteMessage => ({
  id: r.id, authorId: r.authorId, bot: true, type: r.type, content: r.content, components: json(r.components), attachments: json(r.attachments), timestamp: r.timestamp.toISOString(), ...deliveryOf(r.extra),
})
