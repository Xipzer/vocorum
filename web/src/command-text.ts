// The text of a picked command in the box (SlashCommand.tsx): "/name", then its options as "name: value" in any order,
// each drawn as a chip, and words that are in none of them. Every letter and the caret stand where the box itself sets
// them, so the room round a chip is in the text, in spaces our own font has: they are as wide on every device (it has no
// U+2003, which each device then draws at its own width). `\s` and trim() know them, and they never leave the box.

import type { CommandOption } from './api.ts'

// Ends a chip: what is typed on is not in it.
const END = '\u2002'
// The room before a chip goes with it to a new line, and its name with its value: no line breaks at a no-break space.
const LEFT = '\u2009\u00a0\u00a0'
// Each begins as the shorter one before it, so that a word put into an option only adds to what stands there and Undo
// takes it back whole: the space after the name, the room after a chip.
const BEFORE = ` ${LEFT}`
export const AFTER = `${END}${END}`
const BETWEEN = `${AFTER}${LEFT}`
// Between a chip's name, whose colon is not drawn, and its value.
const LEAD = '\u00a0\u00a0\u00a0'
/** The text with the spaces he would type, for anywhere but a command in the box. */
export const plainText = (text: string) => text.replace(/ ?[\u2002\u2009][\u2002\u2009\u00a0]*/g, ' ').replaceAll(`:${LEAD}`, ': ')
/** Whether this is all room, from its beginning: one step for Backspace. */
export const isRoom = (text: string) => Boolean(text) && (BEFORE.startsWith(text) || BETWEEN.startsWith(text))

/** `end`: where the chip ends, by its wide space or with the text. */
export type Segment = { option: CommandOption; start: number; after: number; valueStart: number; valueEnd: number; value: string; end: number }
type Text = { text: string; at: number }

/** The text from the "/" it begins with, undefined where it begins with anything else: how to ask whether words are a command.
 *  Spaces and line ends before it mean nothing. */
export const fromSlash = (text: string) => /^\s*(\/[\s\S]*)$/.exec(text)?.[1]
/** The same without them, the caret at its letter. */
export const atSlash = ({ text, at }: Text): Text => {
  const line = fromSlash(text) ?? text
  return { text: line, at: Math.max(0, at - (text.length - line.length)) }
}

/** Whether the command's name is there whole: "/invite" is not "/inv" and more. */
export const hasName = (text: string, head: string) => text.startsWith(head) && !/\S/.test(text.charAt(head.length))

export function segmentsOf(text: string, head: string, options: CommandOption[]): Segment[] {
  if (!options.length || !hasName(text, head)) return []
  const names = [...options].sort((a, b) => b.name.length - a.name.length).map((o) => o.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`(\\s)(${names.join('|')}):`, 'g')
  re.lastIndex = head.length
  const found: Array<{ option: CommandOption; start: number; after: number }> = []
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const option = options.find((o) => o.name === m![2])!
    if (found.some((f) => f.option === option)) continue
    const start = m.index + 1
    found.push({ option, start, after: start + option.name.length + 1 })
  }
  return found.map((f, i) => {
    const next = found[i + 1]?.start ?? text.length
    const mark = text.indexOf(END, f.after), ended = mark >= 0 && mark < next
    const raw = text.slice(f.after, ended ? mark : next), value = raw.trim()
    const valueStart = f.after + (value ? raw.length - raw.trimStart().length : Math.min(raw.length, LEAD.length))
    const valueEnd = valueStart + value.length
    return { ...f, valueStart, valueEnd, value, end: ended ? mark : next === text.length ? next : valueEnd }
  })
}

// Where words in no option stand: after the name, and after a chip that has ended.
const gaps = (text: string, head: string, segments: Segment[]) =>
  [head.length, ...segments.map((s) => s.end)].map((start, i) => ({ start, end: segments[i]?.start ?? text.length })).filter((g) => text.slice(g.start, g.end).trim())

// The last ones to their end, as he types them.
const wordsOf = (text: string, { start, end }: { start: number; end: number }) => text.slice(start, end)[end === text.length ? 'trimStart' : 'trim']()

/** The words in no option. */
export const looseWords = (text: string, head: string, options: CommandOption[]) =>
  gaps(text, head, segmentsOf(text, head, options)).map((g) => wordsOf(text, g)).join(' ')

/** The same text with the room its chips have, however they came there; the caret stays at its letter. */
export function spaced({ text, at }: Text, head: string, options: CommandOption[]): Text {
  let out = '', from = 0, caret = at
  const put = (start: number, end: number, insert: string) => {
    out += text.slice(from, start) + insert
    if (at >= end) caret += insert.length - (end - start)
    else if (at > start) caret = out.length
    from = end
  }
  const segments = segmentsOf(text, head, options)
  // Plain words after the name stand behind an ordinary space.
  const room = /^\s*(?=\S)/.exec(text.slice(head.length))?.[0]
  if (room !== undefined && head.length + room.length !== segments[0]?.start && (!room || plainText(room) !== room)) put(head.length, head.length + room.length, ' ')
  segments.forEach((s, i, all) => {
    const before = all[i - 1], last = text.slice(0, s.start).trimEnd().length
    if (before && last <= before.end) put(before.end, s.start, BETWEEN)
    else put(last, s.start, BEFORE)
    put(s.after, s.value ? s.valueStart : s.end, LEAD)
  })
  return { text: out + text.slice(from), at: caret }
}

/** An empty chip for `option` at the text's end. */
export function withChip(text: string, option: CommandOption, head: string, options: CommandOption[]): string {
  // The beginning of its name, typed by hand, is that chip.
  const typed = gaps(text, head, segmentsOf(text, head, options)).find((g) => option.name.startsWith(text.slice(g.start, g.end).trim()))
  const next = `${(typed ? `${text.slice(0, typed.start)} ${text.slice(typed.end)}` : text).trimEnd()} ${option.name}: `
  return spaced({ text: next, at: next.length }, head, options).text
}

/** `value` picked for a chip: it is whole, so the chip ends with it. */
export const withValue = (text: string, { valueStart, valueEnd }: Segment, value: string) =>
  `${text.slice(0, valueStart)}${value}${text.slice(valueEnd).trim() ? text.slice(valueEnd) : AFTER}`

/** Whether a chip has its room in the text. */
export const roomy = (text: string, { start }: Segment) => text.slice(0, start).endsWith(LEFT)

/** `segment`'s chip taken out; the caret where it stood, in no option. */
export function withoutChip(text: string, segment: Segment, head: string, options: CommandOption[]): Text {
  const before = text.slice(0, segment.start).trimEnd()
  const room = segmentsOf(text, head, options).some((s) => s.start < segment.start && s.end >= before.length) ? AFTER : ' '
  return spaced({ text: before + room + text.slice(segment.end).trimStart(), at: before.length + room.length }, head, options)
}

/** The words in no option, put into those not in the box yet: the required ones first, then in the command's order, never a
 *  file. `typing`: not while they are the beginning of an option's own name, which can be typed by hand. */
export function intoOptions(now: Text, head: string, options: CommandOption[], typing: boolean): Text {
  const segments = segmentsOf(now.text, head, options), gap = gaps(now.text, head, segments)[0]
  const left = options.filter((o) => !segments.some((s) => s.option === o)), open = left.filter((o) => o.type !== 11)
  const option = open.find((o) => o.required) ?? open[0]
  if (!gap || !option) return spaced(now, head, options)
  const typed = wordsOf(now.text, gap), start = now.text.indexOf(typed, gap.start)
  if (typing && left.length > 1 && left.some((o) => o.name.startsWith(typed))) return spaced(now, head, options)
  const label = ` ${option.name}: `
  return intoOptions({ text: now.text.slice(0, start) + label + now.text.slice(start), at: now.at >= start ? now.at + label.length : now.at }, head, options, typing)
}

// A number and yes or no are one word: whole, a space after it ends the chip.
const whole = (o: CommandOption, word: string) => !o.choices?.length && !o.autocomplete &&
  (o.type === 4 ? /^[+-]?\d+$/.test(word) : o.type === 10 ? !Number.isNaN(Number(word)) : o.type === 5 && /^(true|false|yes|no)$/i.test(word))

/** What was typed or pasted into `was`, the text before it: each word in its option, if they are to `fill` them, and each
 *  chip with its room. */
export function withTyped(was: string, now: Text, head: string, options: CommandOption[], fill = true): Text {
  let { text, at } = atSlash(now)
  // Behind the command's name it is a word of its own. At a chip's name it goes into its value, right before the name
  // before the chip, and in the room after a chip behind that: neither is his to edit.
  const from = at - (text.length - was.length), typed = text.slice(Math.max(0, from), at)
  if (typed && was.slice(0, from) + typed + was.slice(from) === text) {
    const chips = segmentsOf(was, head, options), label = chips.find((s) => s.start <= from && from < s.valueStart)
    const after = chips.find((s) => s.end < from && from < s.end + AFTER.length && was.startsWith(AFTER, s.end))
    const to = after ? after.end + AFTER.length : !label || from === label.start ? from : label.valueStart
    const lead = from === head.length && /\S/.test(typed[0]!) ? ' ' : ''
    text = `${was.slice(0, to)}${lead}${typed}${label && to === from ? ' ' : ''}${was.slice(to)}`
    at = to + lead.length + typed.length
  }
  if (!hasName(text, head)) return { text, at }
  const cut = (start: number, end: number, insert = '') => {
    text = text.slice(0, start) + insert + text.slice(end)
    at = at >= end ? at + insert.length - (end - start) : Math.min(at, start)
  }
  for (const option of options) {
    const chip = () => segmentsOf(text, head, options).find((s) => s.option === option)
    // Its own name typed in its chip is that chip.
    const named = chip()
    if (named?.value.startsWith(`${option.name}:`)) cut(named.valueStart, named.valueStart + option.name.length + 1)
    const s = chip(), word = s && /^(\S+)[^\S\u2002]+/.exec(text.slice(s.valueStart, s.end))
    if (word && whole(option, word[1]!)) cut(s.valueStart + word[1]!.length, s.valueStart + word[0].length, AFTER)
  }
  return fill ? intoOptions({ text, at }, head, options, true) : spaced({ text, at }, head, options)
}
