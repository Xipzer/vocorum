// A thread by its name as somebody says it, "the login page thread", also from a voice note: words in any order, small
// mistakes, "log in" for "login". Pure, no hub in it (docs/thread-reading.md).

export type Candidate = { id: string; name: string; before: string[]; beside: string[]; archived: boolean }

export const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const wordsOf = (text: string) => plain(text).split(' ').filter(Boolean)

// What is said around a name and is hardly ever the name.
const AROUND = new Set('the a an that this my our your thread threads chat session agent agents guy one of on in at to for with from about and please go look talk ask read tell him her it der die das den dem im am vom zum zur mit von und mein meine'.split(' '))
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

// The words that count for one name. Two that make one of its words are one, "log in" for "login", before those said around
// a name go; when only such words were said, they are all there is.
function meant(all: string[], name: string[]) {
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

/** The best few, the best first. `sure`: it fits about as well as the best; two of them, and only he can say which. */
export function bestMatches(text: string, candidates: Candidate[], most = 5): Array<{ id: string; sure: boolean }> {
  const all = wordsOf(text)
  const scored = candidates.map((c) => {
    const beside = c.beside.flatMap(wordsOf)
    // The whole name as it stands, also with the small words in it.
    const whole = plain(c.name) !== '' && plain(c.name) === plain(text) ? 1.1 : 0
    const score = Math.max(whole, fits(all, c.name, beside), ...c.before.map((name) => 0.9 * fits(all, name, beside)))
    return { id: c.id, score: score - (c.archived ? 0.1 : 0) }
  }).filter((c) => c.score >= ENOUGH).sort((a, b) => b.score - a.score || (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
  return scored.slice(0, most).map((c) => ({ id: c.id, sure: c.score >= scored[0]!.score - NEAR }))
}
