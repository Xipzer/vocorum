// What is typed against what is there: one way for every field that finds a name, a place, a setting, a command or an emoji.
// People leave out accents, hyphens and apostrophes, type half a word, the words the other way round, or two letters swapped.
// Messages have their own index (search.ts).
import { asTyped } from './letters.ts'

/** What a thing is called, and other words people have for it. */
export type Called = { names: ReadonlyArray<string | null | undefined>; also?: string; /** Where it stands: counts only together with a word of its name. */ beside?: string }

type Joined = { text: string; /** Where a word begins in it. */ starts: Set<number> }
/** `whole` keeps a mark between two numbers, so that 12.5 is not 125; `tight` does not, for who types v21. */
type Text = { words: string[]; whole: Joined; tight: Joined; raw: string }
const known = new Map<string, Text>()
const KNOWN_AT_MOST = 30_000

function joined(words: string[], marks: boolean): Joined {
  const starts = new Set<number>()
  let text = ''
  for (const word of words) {
    if (marks && /\p{N}$/u.test(text) && /^\p{N}/u.test(word)) text += '.'
    starts.add(text.length)
    text += word
  }
  return { text, starts }
}
function read(text: string): Text {
  const was = known.get(text)
  if (was) return was
  const raw = asTyped(text).replace(/['’ʼ‘`´]/g, ''), words = raw.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
  const whole = joined(words, true), tight = joined(words, false), it = { words, whole: tight.text === whole.text ? tight : whole, tight, raw: raw.trim() }
  if (known.size >= KNOWN_AT_MOST) known.clear()
  known.set(text, it)
  return it
}

/** The words of a text as they are compared. */
export const wordsOf = (text: string) => read(text).words
// Said around what is meant. They never shut a thing out.
const AROUND = new Set('a an the my me i it is are to of on in at do does did how can what where with and or for from this that be let make so you your there when'.split(' '))
const meant = (typed: Text) => { const left = typed.words.filter((w) => !AROUND.has(w)); return left.length ? left : typed.words }
// One of several, or several of one.
const single = (word: string) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word)
export const begins = (word: string, typed: string) => word.startsWith(typed) || word === single(typed)
export const same = (word: string, typed: string) => word === typed || single(word) === single(typed)

/** 110 it is that, 100 begins with it, 80 a word in it does; 0 is not at all. "lightmode" is "light mode". */
function asOne({ text, starts }: Joined, typed: string) {
  if (text === typed) return 110
  if (text.startsWith(typed)) return 100
  for (let at = text.indexOf(typed); at >= 0; at = text.indexOf(typed, at + 1)) if (starts.has(at)) return 80
  return 0
}
function name(text: Text, typed: Text) {
  const whole = typed.whole.text
  // A sign alone, such as "?" or "+".
  if (!whole) return typed.raw && text.raw.includes(typed.raw) ? 60 : 0
  const one = asOne(text.whole, whole) || (text.tight === text.whole ? 0 : asOne(text.tight, whole))
  if (one) return one
  // One that begins in the middle of a word ends in it.
  if (text.words.some((w) => w.includes(whole)) || (typed.words.length > 1 && text.raw.includes(typed.raw))) return 60
  const said = meant(typed)
  if (said.every((w) => text.words.some((one) => begins(one, w)))) return 70
  // A short number inside another one is not that number.
  return said.every((w) => text.words.some((one) => (/^\d{1,2}$/.test(w) ? begins(one, w) : one.includes(w)))) ? 50 : 0
}

/** How well the typed words fit a thing: 0 is not at all, 60 and more its name, less its other words. */
export function fit(typed: string, { names, also, beside }: Called): number {
  const said = read(typed)
  if (!said.raw) return 1
  let best = 0
  for (const one of names) if (one) best = Math.max(best, name(read(one), said))
  if (best || (!also && !beside) || !said.words.length) return best
  const words = meant(said), own = names.flatMap((one) => (one ? read(one).words : []))
  if (also) {
    const other = read(also), all = [...own, ...other.words]
    if (words.every((w) => all.some((one) => same(one, w)))) return 45
    if (asOne(other.whole, said.whole.text)) return 40
    if (words.every((w) => all.some((one) => begins(one, w)))) return 35
  }
  if (!beside || words.length < 2 || !words.some((w) => own.some((one) => begins(one, w)))) return 0
  const all = [...own, ...read(beside).words]
  return words.every((w) => all.some((one) => begins(one, w))) ? 40 : 0
}

/** How many letters of a word may be wrong. */
export const mostOff = (typed: string) => (typed.length >= 8 ? 2 : typed.length >= 4 ? 1 : 0)
// Letters wrong, missing, too many, or two the other way round.
export function off(a: string, b: string, most: number) {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let before: number[] = [], row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      let n = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) n = Math.min(n, before[j - 2]! + 1)
      next.push(n)
    }
    before = row
    row = next
  }
  return row[b.length]!
}
/** 0: not this word. A letter left out or two swapped is likelier than one wrong, and that than one too many. */
function slip(word: string, typed: string) {
  if (begins(word, typed)) return 4
  const most = mostOff(typed)
  if (!most || word.length < 4) return 0
  if (off(word, typed, most) <= most) return word.length > typed.length || [...word].sort().join('') === [...typed].sort().join('') ? 3 : word.length === typed.length ? 2 : 1
  // As much of it as he has typed.
  return word.length > typed.length && off(word.slice(0, typed.length), typed, most) <= most ? 1 : 0
}
/** Meant, though typed wrong. Only for a list in which nothing fits. */
export function nearly(typed: string, { names, also = '' }: Called): number {
  const said = meant(read(typed)), fits = (words: string[]) => (said.length ? Math.min(...said.map((w) => Math.max(0, ...words.map((one) => slip(one, w))))) : 0)
  const own = names.map((one) => (one ? read(one).words : []))
  const best = Math.max(0, ...own.map(fits), ...own.map((words) => fits([words.join('')])))
  return best ? 20 + best : fits([...own.flat(), ...read(also).words])
}

type Looked<T> = { hits: T[]; /** Nothing fits: these he may have meant. */ guess: boolean }
/** Those that fit, the best first and otherwise as they stood. */
export function look<T>(list: readonly T[], typed: string, called: (one: T) => Called): Looked<T> {
  if (!read(typed).raw) return { hits: list.slice(), guess: false }
  const rank = (by: typeof fit) => list.flatMap((one, at) => { const n = by(typed, called(one)); return n ? [{ one, at, n }] : [] })
  let hits = rank(fit)
  const guess = !hits.length
  if (guess) hits = rank(nearly)
  return { hits: hits.sort((a, b) => b.n - a.n || a.at - b.at).map(({ one }) => one), guess: guess && hits.length > 0 }
}
export const found = <T>(list: readonly T[], typed: string, called: (one: T) => Called): T[] => look(list, typed, called).hits
/** For several lists under one field: whether one of them stays. */
export function sieve(typed: string, all: readonly Called[]): (one: Called) => boolean {
  const by = !read(typed).raw || all.some((one) => fit(typed, one)) ? fit : nearly
  return (one) => by(typed, one) > 0
}
/** The same ones in their own order: a list that has one keeps it. */
export function narrowed<T>(list: readonly T[], typed: string, called: (one: T) => Called): T[] {
  const hits = new Set(found(list, typed, called))
  return list.filter((one) => hits.has(one))
}
