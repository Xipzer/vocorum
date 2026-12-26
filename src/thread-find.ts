// A thread as somebody says it. By its name, "the login page thread", also from a voice note: words in any order, small
// mistakes, "log in" for "login". And by what was done there, "the one who did the login page": by how often its messages
// have these words. Pure, no hub in it (docs/thread-reading.md).

/** `home`: in the project of the asking chat. `last`: when the last message came. */
export type Candidate = { id: string; name: string; before: string[]; beside: string[]; archived: boolean; home?: boolean; last?: number; /** It began with a question to another thread. */ errand?: boolean }
/** One thing to look for in the messages, and in how many of a thread's messages it is. */
export type Said = { match: string; weight: number; in: ReadonlyMap<string, number> }

export const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const wordsOf = (text: string) => plain(text).split(' ').filter(Boolean)

// What is said around a name and is hardly ever the name.
const AROUND = new Set('the a an that this my our your thread threads chat session agent agents guy one who which did does do was is has have made make built owner owners lead manager of on in at to for with from about and please go look talk ask read tell him her it der die das den dem im am vom zum zur mit von und mein meine'.split(' '))
// Said for who works there, and in some names: they count where the name has them.
const ROLES = new Set('owner owners lead manager'.split(' '))
// What a name is called by, behind it.
const CALLED = new Set('thread threads chat session agent agents guy one owner lead manager'.split(' '))
// The least a found one has, and how near the best another must be to be meant as well.
const ENOUGH = 0.62
const NEAR = 0.12
// From here a name is said as it stands.
const WRITTEN = 1.05
// Otherwise name and work count the same, beside them that it is the asking chat's own project and was worked in lately.
// Measured on 267 real requests, each against the threads there were then; small changes to these make little difference.
const NAME = 0.6
const WORK = 0.6
const HOME = 0.3
const LATELY = 0.35
const DAY_MS = 86_400_000
const LATELY_DAYS = 2
const NEAR_IN_ALL = 0.35
// Said often enough that it was worked on there, not only mentioned.
const WORKED = 4

/** A name written out in a text. One word alone is no name there: "login is broken" points at nothing. */
export function namedIn(text: string, name: string) {
  const wanted = plain(name)
  return wanted.includes(' ') && wanted.length >= 6 && ` ${plain(text)} `.includes(` ${wanted} `)
}

function distance(a: string, b: string, most: number) {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return row[b.length]!
}

function alike(said: string, word: string) {
  if (said === word) return 1
  const [short, long] = said.length < word.length ? [said, word] : [word, said]
  if (short.length >= 4 && long.startsWith(short)) return 0.9
  const most = short.length >= 8 ? 2 : short.length >= 4 ? 1 : 0
  return most && distance(said, word, most) <= most ? 0.8 : 0
}

const UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const numberOf = (word: string) => (word === 'oh' ? 0 : UNITS.includes(word) ? UNITS.indexOf(word) : TENS.includes(word) ? 20 + 10 * TENS.indexOf(word) : word === 'hundred' ? 100 : null)

// Digits as somebody says them: "three hundred and two" and "three oh two" are 302, "twenty twenty six" is 2026.
function digits(run: string[]) {
  const parts: number[] = []
  for (const word of run) {
    const n = numberOf(word), last = parts.at(-1)
    if (n === null) continue
    if (last === undefined) parts.push(n)
    else if (n === 100 && last > 0 && last < 100) parts[parts.length - 1] = last * 100
    else if (n > 0 && ((last >= 100 && last % 100 === 0 && n < 100) || (last >= 20 && last % 10 === 0 && n < 10))) parts[parts.length - 1] = last + n
    else parts.push(n)
  }
  return parts.join('')
}

// A voice note writes numbers out. They are digits where the name has these digits, so "two factor" stays what it is.
function withDigits(all: string[], name: string[]) {
  const said: string[] = []
  for (let i = 0; i < all.length;) {
    let end = i
    while (end < all.length && (numberOf(all[end]!) !== null || (end > i && all[end] === 'and' && end + 1 < all.length && numberOf(all[end + 1]!) !== null))) end++
    const number = digits(all.slice(i, end))
    if (number && name.some((word) => word.endsWith(number))) { said.push(number); i = end }
    // "Six point three", for "6.3".
    else if (all[i] === 'point' && /^\d+$/.test(said.at(-1) ?? '') && i + 1 < all.length && numberOf(all[i + 1]!) !== null) i++
    else said.push(all[i++]!)
  }
  return said
}

// The words that count for one name. Two that make one of its words are one, "log in" for "login", before those said around
// a name go; when only such words were said, they are all there is.
function meant(spoken: string[], name: string[]) {
  const all = withDigits(spoken, name)
  const said: string[] = []
  for (let i = 0; i < all.length; i++) {
    const pair = i + 1 < all.length ? all[i]! + all[i + 1]! : ''
    if (pair.length >= 4 && !name.includes(all[i]!) && name.includes(pair)) said.push(all[++i - 1]! + all[i]!)
    else said.push(all[i]!)
  }
  const kept = said.filter((w) => !AROUND.has(w) || (ROLES.has(w) && name.includes(w)))
  return kept.length ? kept : said
}

// How well the words fit one name: each word said must be found, and a name with fewer others beside them fits better.
function fits(all: string[], name: string, beside: string[]) {
  const words = wordsOf(name), said = meant(all, words)
  if (!words.length || !said.length) return 0
  if (said.join('') === words.join('')) return 1
  const used = new Set<string>()
  let sum = 0
  for (const one of said) {
    let score = 0, found = ''
    for (const word of words) if (alike(one, word) > score) [score, found] = [alike(one, word), word]
    if (score) used.add(found)
    sum += score || Math.max(0, ...beside.map((w) => (alike(one, w) >= 0.9 ? 0.85 : 0)))
  }
  return used.size ? 0.85 * (sum / said.length) + 0.15 * (used.size / new Set(words).size) : 0
}

// Said as it stands: the whole name and nothing else is that one, however well a longer name fits, and a part of it goes
// before names that only have these words somewhere. What is said around a name may be in it too: "the chat and touch thread".
function asWritten(spoken: string[], name: string) {
  const words = wordsOf(name), whole = words.join(' '), all = withDigits(spoken, words)
  let best = 0
  for (let from = 0; from < all.length && (from === 0 || AROUND.has(all[from - 1]!)); from++) {
    for (let to = all.length; to > from && (to === all.length || CALLED.has(all[to]!)); to--) {
      const said = all.slice(from, to)
      if (said.join(' ') === whole) return 1.3
      if (said.length > 1 && said.some((w) => !AROUND.has(w)) && ` ${whole} `.includes(` ${said.join(' ')} `)) best = 1.05
    }
  }
  return best
}

// A thread still called what it was begun with, "ask the bench thread how long it is", is not the one asked for.
const ERRAND = /^(?:(?:hey|hi|so|now|um|uh|please|go|can|could|you|and) )*(?:ask|talk to|speak to|speak with|check with|find out from) /

const errand = (c: Candidate) => c.errand || [c.name, ...c.before].some((name) => ERRAND.test(plain(name)))
type Scored = { id: string; score: number }
const bestFirst = (a: Scored, b: Scored) => b.score - a.score || (BigInt(b.id) > BigInt(a.id) ? 1 : -1)

function byName(all: string[], candidates: Candidate[]): Scored[] {
  return candidates.map((c) => {
    const beside = c.beside.flatMap(wordsOf)
    const fit = fits(all, c.name, beside)
    const score = Math.max(asWritten(all, c.name), fit === 1 ? 1.15 : fit, ...c.before.map((name) => 0.9 * fits(all, name, beside)))
    return { id: c.id, score: score - (c.archived ? 0.1 : 0) - (score < WRITTEN && errand(c) ? NEAR * 2 : 0) }
  }).filter((c) => c.score >= ENOUGH).sort(bestFirst)
}

/** What to look for in the messages, for the index (search.ts): each word in any of its forms, and all of them close together. */
export function searched(text: string): Array<{ match: string; weight: number }> {
  const said = [...new Set(wordsOf(text).filter((w) => !AROUND.has(w) && w.length > 1))].slice(0, 8)
  const one = (word: string) => {
    const stem = word.replace(/(?:ing|ed|s)$/, ''), short = stem.length >= 4 ? stem : word
    return `"${short}"${short.length > 3 ? '*' : ''}`
  }
  return [...said.map((word) => ({ match: one(word), weight: 1 })), ...(said.length > 1 ? [{ match: `NEAR(${said.map((word) => `"${word}"`).join(' ')}, 6)`, weight: 2 }] : [])]
}

// How much of a thread is about these words: a rare word says more, and in a long thread a few of them say less.
function byWork(said: Said[], sizes: ReadonlyMap<string, number>, candidates: Candidate[]) {
  const words = said.filter((one) => one.weight === 1), work = new Map<string, { score: number; all: boolean }>()
  for (const { id } of candidates) {
    let score = 0
    for (const one of said) {
      const n = one.in.get(id)
      if (n) score += (one.weight * Math.log(1 + candidates.length / (1 + one.in.size)) * n) / (n + 4 + (sizes.get(id) ?? 0) / 100)
    }
    if (score) work.set(id, { score, all: words.every((one) => (one.in.get(id) ?? 0) >= WORKED) })
  }
  return work
}

/** The best few, the best first. `sure`: it fits about as well as the best; two of them, and only he can say which. */
export function bestMatches(text: string, candidates: Candidate[], { said = [], sizes = new Map(), now = Date.now(), most = 5 }: { said?: Said[]; sizes?: ReadonlyMap<string, number>; now?: number; most?: number } = {}): Array<{ id: string; sure: boolean }> {
  const all = wordsOf(text), named = byName(all, candidates), best = named[0]?.score ?? 0
  const work = byWork(said, sizes, candidates), top = Math.max(0, ...[...work.values()].map((w) => w.score))
  if (!top || (best >= WRITTEN - 0.1 && searched(text).length > 1)) return named.slice(0, most).map((c) => ({ id: c.id, sure: c.score >= best - NEAR }))
  const names = new Map(named.map((c) => [c.id, c.score]))
  const scored = candidates.filter((c) => names.has(c.id) || work.has(c.id)).map((c) => ({
    id: c.id,
    score: NAME * (names.get(c.id) ?? 0) + (WORK * (work.get(c.id)?.score ?? 0)) / top + (c.home && !errand(c) ? HOME : 0) + LATELY * Math.exp(-Math.max(0, now - (c.last ?? 0)) / DAY_MS / LATELY_DAYS) - (c.archived ? 0.1 : 0),
  })).sort(bestFirst)
  const enough = (id: string) => names.has(id) || work.get(id)!.all
  return scored.slice(0, most).map((c) => ({ id: c.id, sure: enough(scored[0]!.id) && enough(c.id) && c.score >= scored[0]!.score - NEAR_IN_ALL }))
}
