// What someone said, as a recogniser wrote it down, with the names of this hub spelled right. A recogniser writes a name
// it has never seen as what it sounds like ("Fennec" for Fennick, "copper J" for copperjay). Here what is written is
// compared by its sound with the names there are: a word that is none, or a few that make none together, becomes the
// name it sounds like. An ordinary word on its own stays: a wrong name is worse than a missed one.

import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as pause } from 'node:timers/promises'

/** One sign for each sound, vowels in capitals of their own. */
const SPELLED: [RegExp, string][] = [
  [/tsch|tch/g, 'C'], [/sch|sh/g, 'S'], [/x(?=[aeiouy])/g, 'ks'], [/x/g, 'ks'], [/^kn|^gn/g, 'n'], [/^wr/g, 'r'], [/^wh/g, 'w'], [/^ps/g, 's'],
  [/ph/g, 'f'], [/ough/g, 'O'], [/augh/g, 'O'], [/igh/g, 'I'], [/gh/g, 'g'], [/ck/g, 'k'], [/qu/g, 'kw'], [/q/g, 'k'], [/ch/g, 'C'], [/th/g, 'T'], [/dg(?=[eiy])/g, 'j'],
  [/tz|ts/g, 's'], [/[st]ion/g, 'SEn'], [/c(?=[eiy])/g, 's'], [/c/g, 'k'], [/ng(?=$|[^aeiouy])/g, 'n'],
  [/eau|au|aw|oa|ou|ow/g, 'O'], [/ee|ea|ie|ei/g, 'Y'], [/oo|ue|ew|eu/g, 'U'], [/ai|ay|ey|ae/g, 'A'], [/oi|oy/g, 'O'],
  [/^y(?=[aeiou])/g, 'y'], [/a([^aeiouy])e$/g, 'A$1'], [/i([^aeiouy])e$/g, 'I$1'], [/o([^aeiouy])e$/g, 'O$1'], [/u([^aeiouy])e$/g, 'U$1'],
  [/([^aeiouyAIOUYE])e$/g, '$1'], [/y/g, 'Y'], [/e/g, 'E'], [/i/g, 'Y'], [/a/g, 'E'], [/o/g, 'O'], [/u/g, 'U'], [/z/g, 'z'],
]
const LETTERS: Record<string, string> = { a: 'A', b: 'bY', c: 'sY', d: 'dY', e: 'Y', f: 'Ef', g: 'jY', h: 'AC', i: 'I', j: 'jA', k: 'kA', l: 'El', m: 'Em', n: 'En', o: 'O', p: 'pY', q: 'kU', r: 'Or', s: 'Es', t: 'tY', u: 'U', v: 'vY', w: 'dEbElU', x: 'Eks', y: 'wI', z: 'zE' }
const spelledOut = (word: string) => /^[B-HJ-Z]$/.test(word) || (/^[A-Z]{2,4}$/.test(word) && (word.length < 3 || !/[AEIOUY]/.test(word))) || /^[b-df-hj-np-tv-xz]{2,3}$/i.test(word)

export function sounds(word: string): string {
  if (spelledOut(word)) return [...word.toLowerCase()].map((l) => LETTERS[l]).join('')
  let s = word.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')
  for (const [from, to] of SPELLED) s = s.replace(from, to)
  return s.replace(/(.)\1+/g, '$1')
}

const VOWEL = /[AEIOUY]/
const NEAR = new Map<string, number>()
for (const [pair, cost] of Object.entries({ pb: 0.4, td: 0.3, kg: 0.4, fv: 0.3, sz: 0.1, Tf: 0.4, Td: 0.4, Tt: 0.4, Ts: 0.5, SC: 0.4, Cj: 0.4, Ss: 0.5, Sj: 0.4, Sz: 0.5, mn: 0.4, lr: 0.6, wv: 0.4, Uw: 0.3, yj: 0.4, Ck: 0.4, Ct: 0.6, sk: 0.7, hk: 0.8, hj: 0.7, jg: 0.4 })) NEAR.set(pair, cost), NEAR.set(pair[1]! + pair[0]!, cost)
const instead = (a: string, b: string) => (a === b ? 0 : VOWEL.test(a) && VOWEL.test(b) ? (a === 'E' || b === 'E' ? 0.2 : 0.35) : NEAR.get(a + b) ?? 1.1)
const alone = (a: string, before: string) => (VOWEL.test(a) ? 0.4 : a === 'h' || a === 'y' || a === 'w' ? 0.5 : a === 'r' && VOWEL.test(before) ? 0.4 : a === before ? 0.1 : 0.9)

// What it costs to hear one sound for another, by their signs, and one more sound after another; worked out once.
const SIGNS = 128
const INSTEAD = new Float64Array(SIGNS * SIGNS)
const ALONE = new Float64Array(SIGNS * SIGNS)
for (let a = 0; a < SIGNS; a++) for (let b = 0; b < SIGNS; b++) {
  INSTEAD[a * SIGNS + b] = instead(String.fromCharCode(a), String.fromCharCode(b))
  ALONE[a * SIGNS + b] = alone(String.fromCharCode(a), String.fromCharCode(b))
}
let row = new Float64Array(64)
let next = new Float64Array(64)

/** How far two sounds are from each other; Infinity where it is more than `most`. */
export function apart(a: string, b: string, most = Infinity): number {
  if (b.length >= row.length) (row = new Float64Array(b.length * 2)), (next = new Float64Array(b.length * 2))
  row[0] = 0
  for (let j = 0; j < b.length; j++) row[j + 1] = row[j]! + ALONE[b.charCodeAt(j) * SIGNS + (j && b.charCodeAt(j - 1))]!
  for (let i = 0; i < a.length; i++) {
    const sign = a.charCodeAt(i) * SIGNS
    const more = ALONE[sign + (i && a.charCodeAt(i - 1))]!
    let least = (next[0] = row[0]! + more)
    for (let j = 0; j < b.length; j++) {
      const c = b.charCodeAt(j)
      const far = Math.min(row[j + 1]! + more, next[j]! + ALONE[c * SIGNS + (j && b.charCodeAt(j - 1))]!, row[j]! + INSTEAD[sign + c]!)
      next[j + 1] = far
      if (far < least) least = far
    }
    if (least > most) return Infinity
    ;[row, next] = [next, row]
  }
  return row[b.length]!
}

/** How far the sound may be off, for each sound of the name; in a short name one sound is much of it. */
export const LIMITS = { word: 0.17, short: 0.1, several: 0.1, least: 4, leastOfTwo: 6, leastSeveral: 8 }
type Name = { write: string; letters: string; digits: string; sound: string; words: number }
/** An ordinary English word, one that is seldom said (and so is a good name), the name of a person or a place that many
 *  have, or none of them. */
export type Usual = 'word' | 'seldom' | 'name' | null
export type HowUsual = (word: string) => Usual

let list = ''
function listed(word: string): Usual {
  // As the built program is one file in dist, this one is in src: the list lies beside both.
  list ||= fs.readFileSync(path.join(import.meta.dirname, '../src/ordinary-words.txt'), 'utf8').replace(/^(#.*\n)*/, '\n')
  for (let low = 0, high = list.length - 1; low < high; ) {
    const from = list.lastIndexOf('\n', (low + high) >> 1)
    const to = list.indexOf('\n', from + 1)
    const line = list.slice(from + 1, to)
    const found = line.replace(/[*?]$/, '')
    if (found === word) return line.endsWith('*') ? 'name' : line.endsWith('?') ? 'seldom' : 'word'
    if (found < word) low = to
    else high = from
  }
  return null
}

/** By the list, which has no plural whose singular it has. */
export const usually: HowUsual = (word) => (/^\d/.test(word) ? 'word' : listed(word) ?? (['ies', 'es', 's'] as const).map((end) => (word.length > 3 && word.endsWith(end) ? listed(word.slice(0, -end.length) + (end === 'ies' ? 'y' : '')) : null)).find((u) => u) ?? null)
const parts = (name: string) => name.split(/[^\p{L}\p{N}']+/u).filter(Boolean)
// A version is said or not, and heard right: "Qwen4" is looked for as "Qwen", and what digits were heard stay.
const VERSION = /[\s._-]*\d[\d.]*$/

/** The names as they are looked for: whole, and each word in them that is no ordinary one. Not one of ordinary words
 *  alone: that comes right by itself. */
export function namesBySound(names: string[], usual: HowUsual = usually): Name[] {
  const ordinary = (word: string) => usual(word.toLowerCase()) === 'word'
  const found = new Map<string, Name>()
  const add = (write: string, words: string[]) => {
    const sound = words.flatMap((w) => w.split(/(?<=[a-z])(?=[A-Z])/)).map(sounds).join('')
    if (words.every(ordinary) && !/[-_]/.test(write)) return
    if (sound.length >= LIMITS.least && !found.has(write.toLowerCase())) found.set(write.toLowerCase(), { write, letters: words.join('').toLowerCase(), digits: write.replace(/\D/g, ''), sound, words: words.length })
  }
  for (const said of names) {
    const name = said.replace(VERSION, '')
    const words = parts(name).map((word) => word.replace(/(?<=\D)\d+$/, ''))
    if (!words.length) continue
    add(name, words)
    if (words.length > 1) for (const word of words) if (!ordinary(word)) add(word, [word])
  }
  return [...found.values()]
}

// What is no speech: links, paths, code, mentions, and what an app put in brackets.
// (A word is looked at from its beginning alone, and a bracket up to the next one: a long text without spaces took seconds.)
const NOT_SAID = /`[^`]*`|\[[^\][]*\]|<[^<>]*>|(?<!\S)(?:\S*[/\\@#_=]\S*|\S+\.\w\S*)/g
const MOST_WORDS = 5

export function spellNames(text: string, names: Name[], usual: HowUsual = usually): string {
  const work = spelling(text, names, usual)
  for (;;) {
    const { done, value } = work.next()
    if (done) return value
  }
}

/** The same, with a rest after every few milliseconds: a note of a quarter of an hour is a second of work, and the hub has others to answer. */
export async function spellNamesInTurns(text: string, names: Name[], usual: HowUsual = usually): Promise<string> {
  const work = spelling(text, names, usual)
  for (let since = performance.now(); ; ) {
    const { done, value } = work.next()
    if (done) return value
    if (performance.now() - since < 8) continue
    await pause()
    since = performance.now()
  }
}

function* spelling(text: string, names: Name[], usual: HowUsual): Generator<undefined, string> {
  const said = text.replace(NOT_SAID, (kept) => '|'.repeat(kept.length))
  const known = new Set(names.map((n) => n.write.toLowerCase()))
  const heard = [...said.matchAll(/[\p{L}\p{N}][\p{L}\p{N}']*/gu)].map((m) => {
    const rest = /(?<=[^\d.,])\d[\d.]*$|'s?$/i.exec(m[0])?.[0] ?? ''
    const word = m[0].slice(0, m[0].length - rest.length)
    return { from: m.index, to: m.index + m[0].length, rest, word, sound: sounds(word), usual: usual(word.toLowerCase()), known: known.has(word.toLowerCase()) }
  })
  // In another language all is strange, and each word could turn into a name.
  if (heard.filter((word) => word.usual).length < heard.length / 2) return text
  const found: { from: number; to: number; first: number; last: number; write: string; worth: number }[] = []
  for (let first = 0; first < heard.length; first++) {
    yield
    if (!heard[first]!.sound) continue
    let sound = ''
    let letters = ''
    let digits = ''
    let ordinary = true
    let strange = false
    const right: string[] = []
    let rightSound = 0
    for (let last = first; last < Math.min(heard.length, first + MOST_WORDS); last++) {
      const word = heard[last]!
      if (last > first && /[^\s-]/.test(said.slice(heard[last - 1]!.to, word.from))) break
      sound += word.sound
      digits += word.word.replace(/\D/g, '')
      letters += word.word.toLowerCase()
      if (word.known) right.push(word.word.toLowerCase()), (rightSound += word.sound.length)
      ordinary &&= word.usual === 'word' || word.usual === 'seldom'
      strange ||= word.usual === null
      if (!word.sound || (ordinary && (last === first || word.word.length < 4 || heard[first]!.word.length < 4))) continue
      for (const name of names) {
        // Not a number that was not said.
        if (name.digits !== digits) continue
        // A name that is right already stays, or is a part of this one: then the rest of it has to fit.
        if (right.length && (last === first || name.letters === right[0] || !right.every((known) => name.letters.includes(known)))) continue
        const as = text.slice(heard[first]!.from, word.to)
        if (as.toLowerCase() === name.write.toLowerCase()) {
          found.push({ from: heard[first]!.from, to: word.to, first, last, write: as, worth: name.sound.length })
          continue
        }
        const most = Math.max(name.sound.length, sound.length)
        if (Math.abs(name.words - (last - first + 1)) > 2 || (ordinary && most < LIMITS.leastSeveral && letters !== name.letters)) continue
        // "of X" is no "fx", and "remediated" no Remediate.
        if (last > first ? name.sound.length < LIMITS.leastOfTwo && letters !== name.letters : letters.startsWith(name.letters)) continue
        const limit = (letters === name.letters ? most : most - rightSound) * (ordinary ? LIMITS.several : most < 6 ? LIMITS.short : LIMITS.word) * (ordinary || strange ? 1 : 0.4)
        if (Math.abs(name.sound.length - sound.length) * 0.4 > limit) continue
        const far = apart(sound, name.sound, limit)
        if (far <= limit) found.push({ from: heard[first]!.from, to: word.to, first, last, write: name.write + word.rest, worth: name.sound.length * 0.06 - far })
      }
    }
  }
  // The nearest first; of two as near the longer name.
  const taken = new Set<number>()
  const kept = found.sort((a, b) => b.worth - a.worth).filter(({ first, last }) => {
    for (let i = first; i <= last; i++) if (taken.has(i)) return false
    for (let i = first; i <= last; i++) taken.add(i)
    return true
  })
  let out = ''
  let done = 0
  for (const { from, to, write } of kept.sort((a, b) => a.from - b.from)) {
    out += text.slice(done, from) + write
    done = to
  }
  return out + text.slice(done)
}
