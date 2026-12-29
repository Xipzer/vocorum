// What of an agent's messages is said aloud, and when. Kimaki posts a run as messages: the agent's text,
// tool lines and thoughts as subtext ("-# ┣ shell ...", "-# thinking"), "-# *using provider/model ⋅ agent*"
// as it starts, and a footer ("-# *main ⋅ 2m 30s ⋅ ...*") as it ends, or
// "-# ✗ why" when it could not go on. Only the text, such a failure and a long wait are said, and code is not read out.

import { secretPlaces, secretsIn } from '../hidden-words.ts'
import { hideSpoilers } from '../spoiler-text.ts'
import { RUN_FOOTER } from '../thread-model.ts'
import { sayNumbers } from './numbers.ts'

const SUBTEXT = /^\s*-#\s/
const TOOL = /^\s*(┣|◼︎|◼|■|⨯)\s/
const FAILED = /^-# ✗\s+(.*)$/
// A run that waits a minute or more for its next try, as long as a used-up plan takes: he hears until when, once, and not silence.
const WAITS = /^-# retrying <t:(\d{1,11}):R>.*?\(attempt \d+\):\s*(.*)$/
const first = (why: string) => /^.*?[.!?](?=\s|$)/.exec(why)?.[0] ?? why
const at = (seconds: string, part: Intl.DateTimeFormatOptions) => new Date(Number(seconds) * 1000).toLocaleString('en-GB', part)

// What an agent writes under a line of --- is to be read and not heard: it is told so with what was said aloud (Kimaki's
// system-prompt.ts, spokenNote). Why a run could not go on may stand there too, and is said.
function forTheEar(lines: string[]): string[] {
  let code = false
  const at = lines.findIndex((line, i) => {
    if (/^\s*```/.test(line)) code = !code
    return !code && /^\s*-{3,}\s*$/.test(line) && lines.slice(0, i).some((before) => before.trim())
  })
  return at < 0 ? lines : [...lines.slice(0, at), ...lines.slice(at).filter((line) => FAILED.test(line))]
}

/** The agent's words in a message, '' when it has none. */
export const agentText = (content: string) =>
  forTheEar(content.split('\n').filter((line) => (!SUBTEXT.test(line) || FAILED.test(line) || WAITS.test(line)) && !TOOL.test(line)))
    // Of a failure its first sentence: the rest is for reading.
    .map((line) => line.replace(FAILED, (_, why: string) => `The agent could not go on: ${first(why)}`)
      .replace(WAITS, (_, then: string, why: string) => `${first(why)} The agent goes on by itself on ${at(then, { weekday: 'long' })} at ${at(then, { hour: '2-digit', minute: '2-digit' })}.`))
    .join('\n')
    .trim()

/** The footer of a run, or its failure: the agent's turn is over. */
export const runEnded = (content: string) => content.split('\n').some((line) => RUN_FOOTER.test(line.trim()) || FAILED.test(line))

const TOOK = /^(?:(\d+)h ?)?(?:(\d+)m ?)?(?:(\d+)s)?/

/** The latest moment a run can have begun, from its footer and when that was posted: Kimaki rounds down what it took.
 *  Null for a message without one. */
export function runBegan(content: string, postedAt: number): number | null {
  const footer = content.split('\n').map((line) => RUN_FOOTER.exec(line.trim())).findLast(Boolean)
  // "<1s" has none of the three.
  const took = footer ? TOOK.exec(footer[1]!) : null
  return took && postedAt - (Number(took[1] ?? 0) * 3600 + Number(took[2] ?? 0) * 60 + Number(took[3] ?? 0)) * 1000
}

// Each closed code block as "Code omitted.", and nothing from a block still being written on.
export function readable(text: string): string {
  const closed = text.replace(/```[\s\S]*?```/g, ' Code omitted. ')
  const open = closed.indexOf('```')
  return open < 0 ? closed : closed.slice(0, open)
}

/** Text as a person would say it: no markdown, no links, no long code, dashes and lists as pauses. */
export function spoken(text: string): string {
  const words = hideSpoilers(text)
    .replace(/`([^`\n]*)`/g, (_, code: string) => (code.length > 40 || /[{}();=<>]/.test(code) ? 'code omitted' : code))
    .replace(/<?https?:\/\/[^\s>)]+>?/g, 'link')
    .replace(/\[([^\]]+)\]\(link\)/g, '$1')
    .replace(/<a?:(\w+):\d+>/g, '')
    .replace(/<[@#][!&]?\d+>/g, '')
    .replace(/^\s*(?:[-•>]|\d+[.)])\s+/gm, '')
    .replace(/[*_`#|]+/g, ' ')
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d"]/g, '')
    .replace(/\s*[\u2014\u2013]\s*|\s+-\s+/g, ', ')
    .replace(/;\s*|:(?!\d)\s*/g, ', ')
    .replace(/[()[\]]/g, '')
    .replace(/\.{2,}|\u2026/g, '.')
    .replace(/,\s*,/g, ',')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/([.!?])[.,](?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return sayNumbers(words)
}

// "It is 3." can still become 3.5: a full stop after a digit, with nothing behind it, waits for what comes.
const END = /([.!?…]+["')\]]*)(\s+|(?<!\d\.)$)/g

/** How far into the words of a message a sentence goes. The end of one message and the start of the next can be one. */
export type Reach = { id: string; end: number }

/** So much of one message is a minute aloud and more. */
const LONG = 1000
const REST = 'The rest is in the chat.'

/** One reply, sentence by sentence as its messages come and grow. What is left at a message's end waits
 *  for flush(). */
export class Sentences {
  private at = new Map<string, number>()
  private long = new Set<string>()
  // The passwords and keys in it, known by the words around them: a sentence alone has those no more.
  private hidden: string[] = []
  private tail = ''
  private tailOf = ''
  private say: (sentence: string, reaches: Reach[]) => void

  constructor(say: (sentence: string, reaches: Reach[]) => void) {
    this.say = say
  }

  update(id: string, content: string) {
    const text = readable(agentText(content))
    const from = this.at.get(id) ?? 0
    // An edit that wrote over what is said: nothing of it is said again.
    if (text.length <= from) return
    let fresh = text.slice(from)
    let before: Reach[] = []
    // Words left at another message's end go with this one; this message's own are in `fresh` again.
    // What is left of a very long one is no part of them.
    if (from === 0 && this.tail && this.tailOf !== id && (this.at.get(this.tailOf) ?? 0) + this.tail.length > LONG) this.flush()
    if (from === 0 && this.tail && this.tailOf !== id) {
      before = [{ id: this.tailOf, end: (this.at.get(this.tailOf) ?? 0) + this.tail.length }]
      fresh = `${this.tail} ${fresh}`
    }
    this.hidden = secretsIn(before.length ? fresh : text)
    // A full stop inside a password ends no sentence, nor one at its end while more of it can come, nor one in a piece of
    // code that is still open: what is in it is only known when it is whole.
    const back = before.length ? 0 : from, open = /`[^`\n]*$/.exec(fresh)
    const places: Array<readonly [number, number]> = this.hidden.length ? secretPlaces(before.length ? fresh : text).map(([a, b]) => [a - back, b - back]) : []
    if (open && (fresh.slice(fresh.lastIndexOf('\n') + 1).match(/`/g)!.length % 2)) places.push([open.index, Infinity])
    let last = 0
    for (const m of fresh.matchAll(END)) {
      const end = m.index + m[0].length
      if (places.some(([a, b]) => a <= m.index && m.index < b && (end < b || !m[2]))) continue
      this.emit(fresh.slice(last, end), [...before, { id, end: text.length - fresh.length + end }])
      last = end
    }
    this.tail = fresh.slice(last)
    this.tailOf = id
    this.at.set(id, text.length - (text.endsWith(this.tail) ? this.tail.length : 0))
  }

  /** Text that was there before: only what is written after its last whole sentence is said. How far that goes. */
  pass(id: string, content: string): number {
    let end = 0
    for (const m of readable(agentText(content)).matchAll(END)) end = m.index + m[0].length
    this.at.set(id, end)
    return end
  }

  flush() {
    const rest = this.tail
    const end = (this.at.get(this.tailOf) ?? 0) + rest.length
    this.at.set(this.tailOf, end)
    this.tail = ''
    this.emit(rest, [{ id: this.tailOf, end }])
  }

  private withoutSecrets(text: string) {
    for (const secret of this.hidden) {
      const words = secret.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      // A full stop behind it is the sentence's.
      text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'gu'), () => `hidden${/[.!?]$/.exec(secret)?.[0] ?? ''}`)
    }
    return text
  }

  private emit(text: string, reaches: Reach[]) {
    const { id, end } = reaches.at(-1)!
    if (this.long.has(id)) return
    const start = end - text.length
    // A list without full stops comes as one piece: it ends at a line. A long sentence is said to its end.
    const cut = end <= LONG ? text.length : start > LONG / 2 ? 0 : text.lastIndexOf('\n', LONG - start)
    const whole = start + cut < LONG / 2 || cut === text.length
    const part = whole ? text : text.slice(0, cut)
    const words = spoken(this.withoutSecrets(part))
    if (/[\p{L}\p{N}]/u.test(words)) this.say(words, [...reaches.slice(0, -1), { id, end: start + part.length }])
    if (whole || !/[\p{L}\p{N}]/u.test(spoken(text.slice(cut)))) return
    this.long.add(id)
    this.say(REST, [])
  }
}
