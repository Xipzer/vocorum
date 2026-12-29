// What another agent wrote into this thread, whichever way it came: over the hub in an envelope, written out by the chat's
// own bot, several taken together, a question of one or its answer. The work goes on between the agents there, so in the
// chat it is one quiet line, as the steps are: who, and the first words. A press opens all of it (Chat.tsx).
import type { Message } from './api.ts'
import { cameToNothing, endedBy } from '../../src/connect-words.ts'
import { FROM, mergedParts, threadOf } from '../../src/source-line.ts'
import { momentAt } from './moment.ts'
import { agentWords } from './text.ts'

/** `words`: all of it. `first`: what its line begins with. `thread`, `from`: where from, and who wrote, as the message itself says it. `count`: of several taken together,
 *  with each of them (`parts`, under `words`) and the `thread` they are all from, `at` the time of the last. */
export type Relayed = { words: string; first: string; thread?: string; at?: string; from?: string; count?: number; parts?: Part[] }
/** One of several: whose it is, no name for an agent's, its words with the time, and the thread it is from with that time (moment.ts). */
export type Part = { who?: string; words: string; thread?: string; at: string }
type Unsaid = NonNullable<Message['unsaid']>[number]
const PREFIX = 'kimaki-send-v2:'
// A person's words written out have his name there: they are no agent's.
const WRITTEN = /^-# » (?:\*\*CLI(?: \([^)\n]*\))?:\*\*|Queued message\b|Merged (\d+) queued messages)/
const PARTS = /^\*\*[^*\n]+\*\* \d\d?:\d\d: /gm

/** Several taken together. Of them stands here what is written nowhere else in the chat, where the hub says which that is (src/merged.ts). */
function several({ id, content, unsaid }: Message): Relayed | null {
  const all = mergedParts(content)
  if (!all) return null
  const words = (text: string, notes = false) => agentWords(`-# » ${text}`, notes)
  const parts = (unsaid ?? all.map((_, part): Unsaid => ({ part }))).flatMap(({ part, writer }) => {
    const it = all[part]
    return it ? [{ ...it, who: /^CLI\b/.test(it.who) ? undefined : it.who, thread: threadOf(it.words) ?? writer?.thread, at: momentAt(it.clock, id) }] : []
  })
  const [one] = parts, last = parts.at(-1)
  if (!one || !last) return null
  const from = { ...(one.thread && parts.every((part) => part.thread === one.thread) && { thread: one.thread, at: last.at }) }
  if (parts.length === 1) return { words: words(one.words, true), first: words(one.words), ...from, ...(one.who && { from: one.who }) }
  return { words: parts.length === all.length ? agentWords(content.split('\n', 1)[0]!) : '', first: parts.map((part) => words(part.words)).join('\n'), count: parts.length, ...from,
    parts: parts.map(({ who, clock, words: own, thread, at }) => ({ who, words: words(`${clock}: ${own}`, true), thread, at })) }
}
/** Nothing of it is new: all that is written out once more in it stands in the chat already. */
export const repeats = (message: Message) => message.unsaid?.length === 0

/** One job or question between his agents and a friend's (friends/FriendLine.tsx). On Trusted always a line; else a card for as long
 *  as it asks, works or has something to take, and a line once nothing is left to do: what a press opens is the card then. */
function friendLine(job: NonNullable<Message['friend_job']>): Relayed | null {
  const no = job.state === 'refused'
  if (job.held || !(job.line || no || (job.state === 'ended' && (job.question || job.taken)))) return null
  const n = job.files ?? 0, what = job.what ?? '', early = endedBy(job.why), changed = job.line && n ? `Changed ${n} ${n === 1 ? 'file' : 'files'}` : null
  const first = job.state !== 'ended' && !no ? what : job.question && job.answer ? job.answer : no || job.question ? cameToNothing(job.why, what)
    : changed ? [early, changed].filter(Boolean).join('. ') : early ? cameToNothing(early, what) : what
  return { words: [what, job.question && job.answer].filter(Boolean).join('\n\n'), first }
}

function read(message: Message): Relayed | null {
  if (message.friend_job) return friendLine(message.friend_job)
  if (!message.author.bot || message.private_reply || message.poll || message.secret_ask || message.workspace || message.components?.length) return null
  const footer = message.embeds?.find((e) => e.footer?.text?.startsWith(PREFIX))?.footer?.text, written = WRITTEN.exec(message.content)
  if (!footer && !written && !message.author.writer) return null
  const all = agentWords(message.content, true), words = agentWords(message.content), together = several(message)
  if (together) return together
  // Words that look like the beginning of one of them: which is whose is not known then.
  if (written?.[1]) return { words: all, first: words.slice(words.indexOf('\n') + 1).replace(PARTS, ''), count: Number(written[1]) }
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
