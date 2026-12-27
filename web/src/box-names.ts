// A person, a role or a channel put into the message box, or standing in a message that is edited, reads there
// as its name, as in Discord: "@Sam", never "<@1234>". What is sent, scheduled or saved has the id again.
import { GOES_ON, SAME_WORD } from '../../src/letters.ts'
import { keepText } from './keep-text.ts'
import { writer } from './input-owner.ts'
import { nameOfChannel, nameOfUser, roleById } from './store.ts'

// A backslash takes what follows it for its letters, here as in the chat.
const TOKEN = /\\[^]|<(@[!&]?|#)(\d+)>/g
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/
const BEFORE = new RegExp(GOES_ON, 'u'), AFTER = new RegExp(SAME_WORD, 'u')
/** Name to `<@id>`, the one picked longest ago first. */
type Names = Map<string, string>

/** What it is called now, with its sign; null when that is not known or cannot stand in a text for it. */
function called(kind: string, id: string) {
  const name = kind === '#' ? nameOfChannel(id) : kind === '@&' ? roleById(id)?.name : nameOfUser(id)
  // "@everyone", "@here" and "@silent" are Discord's own words.
  return name && !/[`\n<>]/.test(name) && !(kind !== '#' && /^(everyone|here|silent)$/i.test(name)) ? `${kind[0]}${name}` : null
}
const renamed = (word: string, tag: string) => {
  const [, kind, id] = /^<(@[!&]?|#)(\d+)>$/.exec(tag) ?? [], now = kind && id ? called(kind, id) : null
  return now !== null && word !== now && !word.startsWith(`${now} (`)
}
// What this device keeps for later with that name in it: a draft, a message on its way (outbox.ts).
const waits = (word: string) => {
  const written = JSON.stringify(word).slice(1, -1)
  return Object.keys(localStorage).some((key) => {
    const text = /^(draft|outbox):/.test(key) && localStorage.getItem(key)
    return text && (text.includes(word) || text.includes(written))
  })
}

// Words that wait in a draft must never come to mean somebody else: a name stands for one id for as long as
// anything that waits has it, and the next one of that name has a number after it.
function nameFor(names: Names, tag: string, kind: string, id: string) {
  const name = called(kind, id)
  if (!name) return tag
  for (let n = 1; ; n++) {
    const word = n === 1 ? name : `${name} (${n})`, has = names.get(word)
    if (has && has !== tag && !(renamed(word, has) && !waits(word))) continue
    names.delete(word)
    names.set(word, tag)
    return word
  }
}
const literal = (word: string) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
function identified(text: string, names: Names) {
  const words = [...names.keys()].filter((word) => text.includes(word)).sort((a, b) => b.length - a.length)
  if (!words.length) return text
  // Not in the middle of a word, nor "#web" in "#web-site".
  const all = new RegExp(`\\\\[^]|(?<!<|${GOES_ON})(?:${words.map((word) => `${literal(word)}(?!${word[0] === '#' ? '-|' : ''}${SAME_WORD})`).join('|')})`, 'gu')
  return text.split(CODE).map((part, i) => (i % 2 ? part : part.replace(all, (word) => names.get(word) ?? word))).join('')
}
/** With names for ids, between what stands `before` and `after` it. An id that touches a letter stays one, and all of
 *  them do where the names would not bring the same text back. */
function named(text: string, names: Names, before = '', after = '') {
  let out = before
  const parts = text.split(CODE)
  parts.forEach((part, i) => {
    let at = 0
    if (i % 2 === 0) for (const m of part.matchAll(TOKEN)) {
      const [tag, kind, id] = m
      out += part.slice(at, m.index)
      at = m.index + tag.length
      const next = part[at] ?? (i === parts.length - 1 ? after[0] : '`') ?? ''
      out += !kind || !id || BEFORE.test(out.at(-1) ?? '') || AFTER.test(next) || (kind === '#' && next === '-') ? tag : nameFor(names, tag, kind, id)
    }
    out += part.slice(at)
  })
  return identified(out + after, names) === before + text + after ? out.slice(before.length) : text
}

/** The names in one text that is edited, and in what is pasted into it. */
export function editNames(text: string) {
  const names: Names = new Map(), shown = named(text, names)
  // They would not have brought the same text back.
  if (shown === text) names.clear()
  return { shown, ids: (words: string) => identified(words, names), pasted: (words: string, before: string, after: string) => named(words, names, before, after) }
}

// The message boxes' names are kept with the drafts, for each server its own: a draft of yesterday, or in another
// window, still means who was picked, and "#general" is the one of the server it is written in.
const MOST = 200
const unkept = new Map<string, Names>()
const place = (guild: string | undefined) => `box-names:${writer()}:${guild ?? ''}`
function read(guild: string | undefined): Names {
  const key = place(guild)
  try { return unkept.get(key) ?? new Map(JSON.parse(localStorage.getItem(key) ?? '[]') as [string, string][]) } catch { return new Map() }
}
/** Lets go of the oldest beyond so many, and of names their owners have no more. Never of one that waits in a text, nor
 *  of one that goes into a box `now`. */
function keep(guild: string | undefined, names: Names, now = '') {
  const key = place(guild)
  try {
    for (const [word, tag] of names) if ((names.size > MOST || renamed(word, tag)) && !now.includes(word) && !waits(word)) names.delete(word)
    keepText(key, JSON.stringify([...names]))
    unkept.delete(key)
  } catch { unkept.set(key, names) }
}
/** Before a name is typed by hand: one that somebody had, and has no more, is nobody's. */
export function tidyNames(guild: string | undefined) {
  const names = read(guild)
  if ([...names].some(([word, tag]) => renamed(word, tag))) keep(guild, names)
}
/** Words on their way into a message box, between the letters `before` and `after` them: who and what they mention by name. */
export function boxWords(text: string, guild: string | undefined, before = '', after = ''): string {
  if (!text.includes('<')) return text
  const names = read(guild), words = named(text, names, before, after)
  if (words !== text) keep(guild, names, words)
  return words
}
/** Words on their way out of a message box: its names as the ids they stand for. */
export const sentWords = (text: string, guild: string | undefined) => (/[@#]/.test(text) ? identified(text, read(guild)) : text)
