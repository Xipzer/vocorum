// Messages that waited for an agent and went to it as one are written out by the chat's bot once more, all of them in one
// message (Kimaki src/queue.ts hubEcho). Each stands in the chat already: a person's as he sent it, an agent's as that bot wrote
// it out when it came. What stands nowhere else is said here (`unsaid`), and the app draws only that: one that came while the hub
// was away, or one so long that its bot cut it where it stands.

import type { Hub } from './hub.ts'
import { mergedParts, NOTE, type MergedPart } from './source-line.ts'
import { RELAY_FOOTER } from './writers.ts'
import { writerIn, type Writer } from './writer-in.ts'

/** `part`: which of them, from 0. `writer`: who wrote it, as the line that was cut says it. */
export type Unsaid = { part: number; writer?: Writer }
type Told = { id?: string; channel_id?: string; content?: string; author?: { id?: string; bot?: boolean } }

const MARK = '-# » '
const EPOCH = 1420070400000n, MINUTE = 60_000, DAY = 86_400_000
const timeOf = (id: string) => Number((BigInt(id) >> 22n) + EPOCH)
const idAt = (time: number) => String((BigInt(Math.floor(time)) - EPOCH) << 22n)

/** The words alone: written out again, open code is closed, a heading is bold and empty lines are gone. */
const flat = (words: string) => words.replace(/^-# /gm, '').replace(/[\s`~\\#*]+/g, '')
const said = (words: string) => words.split('\n').filter((line) => !NOTE.test(line) && !/^(?:-# )+from .+? · (?:thread|session)\b/.test(line)).join('\n').trimEnd()

/** When the clock (UTC) last stood there before `written`; one that is a little ahead of the hub's counts as now. */
const last = ({ clock }: MergedPart, written: number) => {
  const [hours, minutes] = clock.split(':').map(Number) as [number, number], until = written + MINUTE
  return until - (until - (hours * 60 + minutes) * MINUTE) % DAY
}

/** Without the names of its files behind it. Other words in such a bracket are its own: `(with the door open)`. */
const withoutFiles = (words: string) => words.replace(/\(with ((?:(?!\(with ).)*)\)$/, (all, names: string) => (names.split(', ').every((name) => /\.[a-z]\w{0,9}$/i.test(name)) ? '' : all))

export class Merged {
  constructor(private readonly hub: Hub) {}
  private known = new Map<string, { chat: string; content: string; unsaid: Promise<Unsaid[] | void> }>()

  /** One that was written out there above them is gone, or says something else: looked for again. */
  forget(chat: string) {
    for (const [id, held] of this.known) if (held.chat === chat) this.known.delete(id)
  }

  /** The message with what of it stands nowhere else in its chat. Any other is given back as it is. */
  async told<T extends Told>(message: T): Promise<T & { unsaid?: Unsaid[] }> {
    const { id, channel_id: chat, content, author } = message
    if (!id || !chat || !author?.id || !author.bot || !content?.startsWith(MARK)) return message
    let held = this.known.get(id)
    if (held?.content !== content) {
      const parts = mergedParts(content)
      if (!parts) return message
      held = { chat, content, unsaid: this.look(id, chat, author.id, parts).catch((error) => { console.error('[merged]', error); this.known.delete(id) }) }
      this.known.delete(id)
      this.known.set(id, held)
      if (this.known.size > 500) this.known.delete(this.known.keys().next().value!)
    }
    // Where nothing is known of it, it is drawn whole.
    const unsaid = await held.unsaid
    return unsaid ? { ...message, unsaid } : message
  }

  private async look(id: string, chat: string, bot: string, parts: MergedPart[]): Promise<Unsaid[]> {
    const written = timeOf(id), from = Math.min(...parts.map((part) => last(part, written))) - 2 * MINUTE
    const rows = await this.hub.twin.prisma.message.findMany({
      where: { channelId: chat, id: { gt: idAt(from), lt: id }, OR: [{ authorId: { not: bot } }, { content: { startsWith: `${MARK}**` } }, { embeds: { contains: RELAY_FOOTER } }] },
      select: { content: true, embeds: true, attachments: true, extra: true },
    })
    const lines = rows.flatMap(({ content, embeds, attachments, extra }) => {
      const own = content.replace(/^-# » \*\*[^*\n]+:\*\*/, ''), files = (JSON.parse(attachments) as Array<{ filename: string }>).map((file) => file.filename).join(', ')
      const told = embeds.includes(RELAY_FOOTER) ? (JSON.parse(embeds) as Array<{ description?: string }>).map((e) => e.description ?? '').join('\n') : ''
      return [own, told, files && `${own} (with ${files})`].filter(Boolean).map((words) => ({ words: said(words), extra }))
    })
    const whole = new Set(lines.map(({ words }) => flat(words)).filter(Boolean))
    const cut = lines.flatMap(({ words, extra }) => (words.endsWith('…') ? [{ words: flat(words.slice(0, -1)), extra }] : []))
    return parts.flatMap(({ words }, part) => {
      const all = said(words), own = flat(all)
      if (whole.has(own) || whole.has(flat(withoutFiles(all)))) return []
      const begun = cut.findLast((line) => own.startsWith(line.words)), writer = begun && writerIn(begun.extra)
      return [{ part, ...(writer && { writer }) }]
    })
  }
}
