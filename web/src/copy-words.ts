// The words of a message as a copy holds them: what stood on the screen, with its Markdown as it was written. One reading for
// every place that copies, so none of them takes `content` for itself: a callout and a table have none, the line of another
// agent begins with the marks of the bot that wrote it out, and whoever is mentioned is a number there.
//
//   wordsOf  ─▶ Copy Text and the key C: names for the codes, and beside it the same for Vocorum's own message box
//   quoteOf  ─▶ the key Q: its codes stay, for the box makes names of them itself
import { api, ApiError, type Attachment, type Component, type Embed, type Message, type Poll } from './api.ts'
import { apostrophes } from '../../src/apostrophes.ts'
import { coverSecrets, uncovered } from '../../src/hidden-words.ts'
import { permissionWords } from '../../src/permission-ask.ts'
import { unnoted } from '../../src/source-line.ts'
import { modelWords } from '../../src/thread-model.ts'
import { clickedLabel } from './chosen.ts'
import { copyWords, justText, textItem, type LateWords, type Words } from './clipboard.tsx'
import { comparison } from './components.tsx'
import { spelled, type Code } from './markdown.tsx'
import { fileText, kindOf, stamp, unavailableFile, wordCards } from './Media.tsx'
import { isVoiceNote, recordingOf } from './recording.ts'
import { relayed, type Relayed } from './relayed.ts'
import { errorText, planCause, resumeParts, rowMore, unheard } from './resume.ts'
import { isSpoiler, listedFiles } from './spoiler-file.ts'
import { nameOfChannel, nameOfUser, roleById, store, writerThread } from './store.ts'
import { agentWords, messageWords, plain } from './text.ts'

/** A piece of a message, written out with its codes as `say` has them. */
type Part = (say: (code: Code) => string) => string
const NAMES = { userName: nameOfUser, channelName: nameOfChannel, role: roleById }
/** Words that the chat draws as Markdown. A password or a key stays as it was written, whatever its letters look like. */
const written = (text = ''): Part => (say) => {
  const { text: covered, values } = coverSecrets(text)
  return uncovered(spelled(apostrophes(covered), NAMES, say), values)
}
/** Words that are shown as they are. */
const bare = (text = ''): Part => () => text
const joined = (parts: Part[], by: string): Part => (say) => parts.map((part) => part(say)).filter((words) => words.trim()).join(by)
const under = (...parts: Part[]) => joined(parts, '\n')
const apart = (...parts: Part[]) => joined(parts, '\n\n')

const shown = ({ shown }: Code) => shown
// Whom and what the message box makes a name of (box-names.ts).
const forBox = ({ kind, all, shown }: Code) => (kind === 'user' || kind === 'role' || kind === 'channel' ? all : shown)
const asWritten = ({ all }: Code) => all

/** What another agent wrote, without what the bot that wrote it out put around it. */
function relayWords({ words, count, parts }: Relayed): Part {
  const all = unnoted(words)
  // Its first line only says how many they are.
  if (!parts) return written(count ? all.slice(all.indexOf('\n') + 1) : all)
  return apart(...parts.map(({ who, words, thread }): Part => {
    const name = writerThread(store.data.state, { thread })
    if (!name && who) return written(`**${who}** ${unnoted(words)}`)
    // Its thread, the time and the words are one line there.
    return (say) => `${name ? say({ kind: 'channel', all: `<#${thread}>`, shown: `#${plain(name)}` }) : 'Another agent'} ${written(unnoted(words))(say)}`
  }))
}

/** Its own words, as its row draws them (Chat.tsx). */
function ownWords(message: Message): Part {
  const { content, author } = message
  if (isVoiceNote(message)) return (message.voice_note || !recordingOf(message) ? bare : written)(content)
  if (!author.bot) return written(content)
  const chosen = clickedLabel(message), asked = permissionWords(content)
  if (chosen !== null) return bare(`Chose ${chosen}`)
  if (asked) return written(asked)
  if (resumeParts(message.components) || unheard(message) || planCause(message)) {
    const { error, more } = errorText(content)
    return under(written(error), written(rowMore(more)))
  }
  const said = relayed(message)
  return said ? relayWords(said) : written(modelWords(author.writer ? agentWords(content) : content))
}

const cardWords = ({ provider, author, title, description, fields, footer, timestamp }: Embed): Part => under(
  bare(provider?.name), bare(author?.name), bare(title), written(description),
  ...(fields ?? []).flatMap(({ name, value }) => [bare(name), written(value)]),
  bare([footer?.text, timestamp && stamp(timestamp)].filter(Boolean).join(' • ')))

const pollWords = ({ question, answers }: Poll): Part => under(bare(question.text),
  ...answers.map(({ poll_media: { emoji, text } }) => bare(`- ${[!emoji?.id && emoji?.name, text].filter(Boolean).join(' ')}`)))

// A bar in a cell opens no other one; the marks of a spoiler stay.
const row = (cells: string[]) => `| ${cells.map((cell) => cell.replace(/(?<![\\|])\|(?!\|)/g, '\\|')).join(' | ')} |`
const tableWords = ({ head, rows }: NonNullable<ReturnType<typeof comparison>>) =>
  written([row(head), `|${' --- |'.repeat(head.length)}`, ...rows.map(([label, values]) => row([label, ...values]))].join('\n'))

/** The words its components show, none of a button or a list to pick from. A box that was sent covered stays covered. */
const componentWords = (components: Component[] | undefined): Part[] => (components ?? []).flatMap((c) => {
  if (c.type === 10) return [written(c['content'])]
  if (c.type !== 9 && c.type !== 17) return []
  const table = c.type === 17 ? comparison(c['components'] ?? []) : null, words = table ? [tableWords(table)] : componentWords(c['components'])
  return c['spoiler'] ? [covered(apart(...words))] : words
})
const covered = (part: Part): Part => (say) => {
  const words = part(say).replace(/\|\|/g, '')
  return !words.trim() ? '' : words.includes('\n') ? `||\n${words}\n||` : `||${words}||`
}

type Carrier = Pick<Message, 'content' | 'flags' | 'components' | 'poll'> & { embeds?: Embed[] }
/** The preview of a link that stands in the words: it says no more than the link. */
const previews = ({ type, url }: Embed, content: string) => Boolean(content) && ((type ?? 'rich') !== 'rich' || Boolean(url && content.includes(url)))
/** What stands under its words: cards, a poll, components. */
function carried({ content, flags, embeds, components, poll }: Carrier): Part[] {
  const cards = wordCards((flags ?? 0) & 4 ? [] : embeds ?? []).filter((e) => !previews(e, content))
  return [...cards.map(cardWords), ...(poll ? [pollWords(poll)] : []), ...componentWords(components)]
}
const forwarded = (message: Message) => (message.message_reference?.type === 1 ? message.message_snapshots?.[0]?.message : undefined)
function said(message: Message): Part {
  const forward = forwarded(message)
  return apart(ownWords(message), bare(message.heard), ...(forward ? [written(forward.content), ...carried(forward)] : []), ...carried(message))
}

/** Files that came without a word: a text its words, which are fetched, any other its name. A picture has none. */
function filesOf(message: Message): Words | LateWords | null {
  const forward = forwarded(message)
  const files = isVoiceNote(message) ? [] : [...listedFiles(message), ...(forward ? listedFiles(forward) : [])]
    .filter((a) => !isSpoiler(a) && (unavailableFile(a) || !/image|video/.test(kindOf(a))))
  if (!files.length) return null
  const reads = (a: Attachment) => kindOf(a) === 'text' && !unavailableFile(a)
  if (!files.some(reads)) return justText(files.map((a) => a.filename).join('\n'))
  if (files.length === 1) return fileWords(files[0]!)
  return async () => justText((await Promise.all(files.map(async (a) => (reads(a) ? `${a.filename}\n${await fileText(a)}` : a.filename)))).join('\n\n'))
}
/** A file's words: a text's own, any other's name. */
export const fileWords = (a: Attachment): Words | LateWords => (kindOf(a) === 'text' ? async () => justText((await fileText(a)) || a.filename) : justText(a.filename))

/** What a person wrote or an agent said, in a message of its own. The others are lines about the chat, whose words are those
 *  of their row (copy-selection.ts). */
const TALK = new Set([0, 19, 20, 21, 23])
const read = (words: Part): Words | null => {
  const text = words(shown)
  return text.trim() ? { text, box: words(forBox) } : null
}
/** What Copy Text gives of a message; null where it has no words. */
export function wordsOf(message: Message): Words | LateWords | null {
  if (!TALK.has(message.type)) return null
  // One that cannot be drawn (Failsafe.tsx) shows its own words, and those can be copied.
  try { return read(said(message)) ?? filesOf(message) } catch { return read(bare(messageWords(message))) }
}
/** The same of words that are no message, or none here: one that is scheduled, a reminder's note, what an agent asks. */
export const wordsIn = (text: string | null | undefined) => read(written(text ?? ''))
/** A message of which a row has only the first letters (`cut`): whole, from its chat or from the hub, while it is there. */
export function wholeWords(channelId: string, id: string, cut: string): Words | LateWords | null {
  const here = store.data.messages[channelId]?.list.find((m) => m.id === id)
  if (here) return wordsOf(here)
  return !cut ? null : async () => {
    const words = await api.message(channelId, id).then(wordsOf, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    })
    return (typeof words === 'function' ? words() : words) ?? justText(cut)
  }
}
/** The same for a quote; empty where it has none, or only a file. */
export const quoteOf = (message: Message) => (TALK.has(message.type) ? said(message)(asWritten) : '')

/** Copy Text for a message's menu, first of its group. */
export const copyItem = (message: Message) => textItem(wordsOf(message))
/** Copies a message; false where there is nothing to copy. */
export function copyMessage(message: Message) {
  const words = wordsOf(message)
  if (words) void copyWords(words)
  return Boolean(words)
}
