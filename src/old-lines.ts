// What Kimaki wrote before it wrote its lines as today, read as today's line. Until September 2026 its notes, the prompts it
// writes out, the end of a run and an agent's own words each had a mark of their own and stood in full size. Every reader
// here knows today's form alone, so an old message is given it as it is handed out; what is stored stays as it was.
//   "⬥ The page opens now."                             the agent's words, without the mark
//   "⬦ context usage 30%"                               -# context usage 30%
//   "» **sam:** and the tests"                          -# » **sam:** and the tests
//   "*main ⋅ 2m ⋅ 31% ⋅ gpt-5.2*", "> *main ⋅ …*"       -# *main ⋅ 2m ⋅ 31% ⋅ gpt-5.2*
//   "_Completed in 1m 4s ⋅ 20% ⋅ ses_… ⋅ gpt-5.2_"      -# *1m 4s ⋅ 20% ⋅ gpt-5.2*
//   "🎤 Transcribing voice message...", "📝 **Transcribed message:** …"   -# transcribing, and » with what was said
import { secretPlaces } from './hidden-words.ts'
import { spoilerSpans } from './spoiler-text.ts'
import { RUN_FOOTER } from './thread-model.ts'

const OLD = /^(?:[⬥⬦»*_>]|🎤|📝)|^-# ⬦ /mu
/** What stands for a voice note's words until they are there. */
export const TRANSCRIBING = '-# Transcribing voice message...'

/** Each line as small print, as Kimaki does it: a code block keeps its lines, a heading is bold, an empty line goes. */
function small(text: string): string {
  let fenced = false
  return text.split('\n').flatMap((line) => {
    const fence = /^ {0,3}(?:```|~~~)/.test(line)
    if (fence) fenced = !fenced
    if (fence || fenced || line.startsWith('-# ')) return [line]
    return line.trim() ? [`-# ${line.replace(/^ {0,3}#{1,6}\s+(.+?)\s*$/, '**$1**')}`] : []
  }).join('\n')
}

/** The end of a run in one of its older forms, as today's line; null for any other line. */
function runEnd(line: string): string | null {
  const done = /^_Completed in (.+)_$/.exec(line)
  const items = done && done[1]!.split(' ⋅ ').filter((item) => !/^ses\\?_\w+$/.test(item)).map((item) => item.replace(/^\*\*(.+)\*\*$/, '$1').replace(/(\d+)\.\d+s$/, '$1s'))
  const today = `-# ${items ? `*${items.join(' ⋅ ')}*` : line.replace(/^> /, '')}`
  return RUN_FOOTER.test(today) || (items?.length === 1 && /^[\dhms ]+$/.test(items[0]!)) ? today : null
}

/** The words of a text that are covered, under a spoiler or taken for a password: which they are, not how many. As its lines
 *  are read alone, two spoilers can change places with what stands between them. */
const covered = (text: string) => [...spoilerSpans(text), ...secretPlaces(text)].map(([start, end]) => text.slice(start, end).replace(/^-# |\s/gm, '')).join('\n')

/** A bot's words as today's Kimaki would have written them. Small lines are each read alone, so a spoiler over two of them, or a
 *  password in a table, would come to show: such words stay as they are. */
export function linesOfToday(content: string): string {
  if (!OLD.test(content)) return content
  const today = asToday(content)
  return today === content || covered(today) === covered(content) ? today : content
}

function asToday(content: string): string {
  if (content.startsWith('⬥')) return content.replace(/^⬥\s*/, '')
  // The one note the chat knows by its old mark (run-words.ts, web/src/resume.ts): a try that failed.
  if (/^⬦ .* - retrying in /.test(content)) return content
  if (content.startsWith('⬦ ')) return small(content.slice(2))
  if (/^» \*\*[^*\n]+:?\*\*/.test(content)) return small(content.replace(/^» \*\*kimaki-cli:\*\*/, '» **CLI:**'))
  if (/^🎤 Transcribing/u.test(content)) return TRANSCRIBING
  if (/^📝 \*\*Transcribed message:\*\*/u.test(content)) return small(`» ${content.replace(/^📝 \*\*Transcribed message:\*\*\s*/u, '')}`)
  if (/^\*using [\w.\-:]+\/\S+\*$/.test(content)) return `-# ${content}`
  return content.split('\n').map((line) => line.startsWith('-# ⬦ ') ? `-# ${line.slice(5)}` : /^(?:> )?[*_]/.test(line) ? runEnd(line) ?? line : line).join('\n')
}

type Said = { content?: string | null; author?: { bot?: boolean } | null; referenced_message?: unknown }
/** A message, and the one it answers, with a bot's lines as today's. The same one where nothing is old in it. */
export function asOfToday<T extends object>(message: T): T {
  const { content, author, referenced_message: answers } = message as Said
  const words = author?.bot && content ? linesOfToday(content) : content, above = answers && typeof answers === 'object' ? asOfToday(answers) : answers
  return words === content && above === answers ? message : { ...message, content: words, ...(above !== answers && { referenced_message: above }) }
}
