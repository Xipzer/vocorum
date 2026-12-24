// A thread by its name as somebody says it, "the login page thread", also from a voice note: words in any order, small
// mistakes, "log in" for "login". Pure, no hub in it (docs/thread-reading.md).

export type Candidate = { id: string; name: string; before: string[]; beside: string[]; archived: boolean }

export const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const wordsOf = (text: string) => plain(text).split(' ').filter(Boolean)

// What is said around a name and is hardly ever the name.
const AROUND = new Set('the a an that this my our your thread threads chat session agent agents guy one of on in at to for with from about and please go look talk ask read tell him her it der die das den dem im am vom zum zur mit von und mein meine'.split(' '))
// What a name is called by, behind it.
const CALLED = new Set('thread threads chat session agent agents guy one'.split(' '))
// The least a found one has, and how near the best another must be to be meant as well.
const ENOUGH = 0.62
const NEAR = 0.12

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
  const kept = said.filter((w) => !AROUND.has(w))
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

/** The best few, the best first. `sure`: it fits about as well as the best; two of them, and only he can say which. */
export function bestMatches(text: string, candidates: Candidate[], most = 5): Array<{ id: string; sure: boolean }> {
  const all = wordsOf(text)
  const scored = candidates.map((c) => {
    const beside = c.beside.flatMap(wordsOf)
    const fit = fits(all, c.name, beside)
    const score = Math.max(asWritten(all, c.name), fit === 1 ? 1.15 : fit, ...c.before.map((name) => 0.9 * fits(all, name, beside)))
    return { id: c.id, score: score - (c.archived ? 0.1 : 0) }
  }).filter((c) => c.score >= ENOUGH).sort((a, b) => b.score - a.score || (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
  return scored.slice(0, most).map((c) => ({ id: c.id, sure: c.score >= scored[0]!.score - NEAR }))
}
