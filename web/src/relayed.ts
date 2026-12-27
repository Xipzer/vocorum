// What another agent wrote into this thread, whichever way it came: over the hub in an envelope, written out by the chat's
// own bot, several taken together, a question of one or its answer. The work goes on between the agents there, so in the
// chat it is one quiet line, as the steps are: who, and the first words. A press opens all of it (Chat.tsx).
import type { Message } from './api.ts'
import { FROM, threadOf } from '../../src/source-line.ts'
import { momentAt } from './moment.ts'
import { agentWords } from './text.ts'

/** `words`: all of it. `first`: what its line begins with. `thread`, `from`: where from, and who wrote, as the message itself says it. `count`: of several taken together,
 *  with each of them (`parts`) and the `thread` they are all from, `at` the time of the last. */
export type Relayed = { words: string; first: string; thread?: string; at?: string; from?: string; count?: number; parts?: Part[] }
/** One of several: whose it is as it is written there, no name for an agent's, its words, and the thread it is from with the time (moment.ts). */
export type Part = { who?: string; words: string; thread?: string; at: string }
const PREFIX = 'kimaki-send-v2:'
// A person's words written out have his name there: they are no agent's.
const WRITTEN = /^-# » (?:\*\*CLI(?: \([^)\n]*\))?:\*\*|Queued message\b|Merged (\d+) queued messages)/
const PARTS = /^\*\*[^*\n]+\*\* \d\d?:\d\d: /gm
const EACH = /^-# (\*\*[^*\n]+\*\*) (?=(\d\d?:\d\d): )/m

function several({ id, content }: Message, count: number): Pick<Relayed, 'thread' | 'at' | 'parts'> {
  const [, ...cut] = content.split(EACH), parts: Part[] = []
  for (let i = 0; i < cut.length; i += 3) parts.push({ who: /^\*\*CLI\b/.test(cut[i]!) ? undefined : cut[i], words: agentWords(`-# » ${cut[i + 2]!.trimEnd()}`, true), thread: threadOf(cut[i + 2]!), at: momentAt(cut[i + 1]!, id) })
  // Words that look like the beginning of one: which is whose is not known then.
  if (parts.length !== count) return {}
  return { parts, ...(parts.every((part) => part.thread === parts[0]!.thread) && { thread: parts[0]!.thread, at: parts.at(-1)!.at }) }
}

function read(message: Message): Relayed | null {
  if (!message.author.bot || message.private_reply || message.poll || message.secret_ask || message.workspace || message.components?.length) return null
  const footer = message.embeds?.find((e) => e.footer?.text?.startsWith(PREFIX))?.footer?.text, written = WRITTEN.exec(message.content)
  if (!footer && !written && !message.author.writer) return null
  const all = agentWords(message.content, true), words = agentWords(message.content)
  if (written?.[1]) return { words: all, first: words.slice(words.indexOf('\n') + 1).replace(PARTS, ''), count: Number(written[1]), ...several(message, Number(written[1])) }
  // A friend's agent has no thread here: its name is in the envelope, and what it asks is quoted in it.
  let friend: string | undefined, ended = false, thread = written ? [...message.content.matchAll(FROM)].at(-1)?.[2] : undefined
  if (footer) try {
    const { asker, answers, sourceThreadId } = (JSON.parse(footer.slice(PREFIX.length)) as { options?: { sourceThreadId?: string; asker?: { thread?: string; name?: string }; answers?: { thread?: string } } }).options ?? {}
    ended = Boolean(answers)
    thread = sourceThreadId ?? asker?.thread ?? answers?.thread
    if (asker?.name && !asker.thread) friend = asker.name.replace(/ \([^)]*\)$/, '')
  } catch { /* One that was cut says nothing. */ }
  const quoted = friend ? words.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join('\n') : ''
  // An answer begins, for the agent that asked, with whom it is from and what was asked.
  const told = ended ? /^\*\*([^*\n]+)\*\* (?:answers ".*":\n\n)?/.exec(words) : null
  return { words: all, first: quoted || (told ? words.slice(told[0].length) : words), ...(thread && { thread }), ...((friend ?? told?.[1]) && { from: friend ?? told![1] }) }
}

const known = new WeakMap<Message, Relayed | null>()
export function relayed(message: Message): Relayed | null {
  let it = known.get(message)
  if (it === undefined) known.set(message, (it = read(message)))
  return it
}

// "Coordinator: page two is ready", "Theme to Hub, the pictures: ...": agents say who writes to whom, which the line says already.
const LABEL = /^(?:From )?(\p{L}[\p{L}\p{N} ]{0,30}?)( to [\p{L}\p{N} ,&]{1,40}?)?(?: \([^)\n]*\))?([:,.])\s+(?=\S)/u
export function withoutLabel(words: string, name: string) {
  const text = words.replace(/^[•\s]+/, ''), said = LABEL.exec(text)
  if (!said || !(name.toLowerCase().includes(said[1]!.toLowerCase()) || (said[2] && said[3] === ':' && !said[1]!.includes(' ')))) return text
  const rest = text.slice(said[0].length)
  return rest[0]!.toUpperCase() + rest.slice(1)
}
