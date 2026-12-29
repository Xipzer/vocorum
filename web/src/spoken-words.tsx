// A voice note that came with files (R249): its agent's bot writes out what it heard as an answer to it. In the chat those
// words are the note's own, under its player, and the number of a picture he tapped while he spoke stands in them.
import { TRANSCRIBING } from '../../src/old-lines.ts'
import type { Message } from './api.ts'
import { PlainWords } from './markdown.tsx'
import { saidByTag } from './queue.ts'
import { isVoiceNote } from './recording.ts'
import { repeats } from './relayed.ts'
import { agentWords } from './text.ts'

const withFiles = (m: Message) => isVoiceNote(m) && (m.attachments?.length ?? 0) > 1
/** The note whose words this message of its bot is. */
const noteOf = (m: Message, list: readonly Message[]) => {
  if (!m.author.bot || m.author.writer || !m.content.startsWith('-# » **') || !m.message_reference?.message_id) return undefined
  const note = list.find((n) => n.id === m.message_reference!.message_id)
  return note && withFiles(note) && note.channel_id === m.channel_id ? note : undefined
}
/** Where a message stands that has no row of its own because it is a note's words, or said by the head of what it answers. One that
 *  only repeats what stands in the chat: the row before it (`row` says what has one), or the first after it. */
export const standsIn = (list: readonly Message[] | undefined, id: string, row: (m: Message) => boolean) => {
  const at = list?.findIndex((m) => m.id === id) ?? -1, m = list?.[at]
  if (m && (repeats(m) || wasWriting(m, list!))) return (list!.slice(0, at).findLast(row) ?? list!.slice(at).find(row))?.id
  return m && (noteOf(m, list!)?.id ?? saidByTag(m, list!))
}
// An older Kimaki said that it writes his words down, and then what they were in a message of its own.
const wasWriting = (m: Message, list: readonly Message[]) => m.author.bot && m.content === TRANSCRIBING && list.at(-1) !== m
const unseen = (m: Message, list: readonly Message[]) => repeats(m) || wasWriting(m, list) || saidByTag(m, list) !== undefined
export const isWords = (m: Message, list: readonly Message[]) => Boolean(noteOf(m, list)) || unseen(m, list)

const joined = new WeakMap<Message, { by: Message; row: Message }>()
/** The rows as they are drawn: each such note with its words, and those without a row. */
export function withWords(all: Message[]): Message[] {
  const list = all.some((m) => unseen(m, all)) ? all.filter((m) => !unseen(m, all)) : all
  const words = new Map<Message, Message>()
  for (const m of list) { const note = noteOf(m, list); if (note && !words.has(note)) words.set(note, m) }
  if (!words.size) return list
  const gone = new Set(words.values())
  return list.flatMap((m) => {
    if (gone.has(m)) return []
    const by = words.get(m)
    if (!by) return [m]
    let it = joined.get(m)
    // The same row for as long as neither changes.
    if (it?.by !== by) joined.set(m, (it = { by, row: { ...m, heard: agentWords(by.content) } }))
    return [it.row]
  })
}

const NUMBER = /\[(?:picture|video|file) (\d{1,2})\]/
/** `files`: how many stand under it. A number no file has stays as it is written. */
export function SpokenWords({ text, files }: { text: string; files: number }) {
  return <>{text.split(/(\[(?:picture|video|file) \d{1,2}\])/).map((part, i) => {
    const n = Number(NUMBER.exec(part)?.[1])
    return n >= 1 && n <= files ? <span key={i} className="said-number num" role="img" aria-label={part.slice(1, -1)}>{n}</span> : <PlainWords key={i} text={part} />
  })}</>
}
