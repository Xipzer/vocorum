// Words of the messages near to one that was typed and is in none of them: a letter wrong, one or several, two words
// written as one. Not the middle of a word: that reads every word there is, half a second for each miss. The index holds
// the words of every chat, also of those he may not open, so each one is tried on the messages he may read (`held`), and
// one that is in none of these is dropped without a word.
import { closeWritten } from './letters.ts'
import { mostOff, off } from './finder.ts'

/** The index's own words that match a condition, the ones in most messages first. */
export type Vocabulary = (where: string, args: Array<string | number>, most: number) => Promise<string[]>

// Tried at most, for one word typed: the misses cost most, and with who types on every letter is a search. Only who may
// read few of the chats comes near to it, and with less the words of the others would use up his.
const TRIED = 60
const TAKEN = 3
const ENDINGS = ['t', 's', 'd', 'm', 'll', 're', 've']
const next = (text: string) => text.slice(0, -1) + String.fromCodePoint(text.codePointAt(text.length - 1)! + 1)

/** `word` as the index has it. Its ways, the nearest first; none for a number, an address or a word of three letters. */
export async function nearWords(word: string, vocabulary: Vocabulary, held: (way: string) => Promise<boolean>): Promise<string[]> {
  if (!/^\p{L}{4,40}$/u.test(word) || closeWritten(word)) return []
  const kept = async (ways: string[]) => {
    const out: string[] = []
    for (const way of ways.slice(0, TRIED)) if (out.length < TAKEN && await held(way)) out.push(way)
    return out
  }
  const single = word.replace(/s$/, ''), most = mostOff(word)
  const one = single !== word && single.length > 2 ? await kept([single]) : []
  if (one.length) return one
  // Two words written as one: "dont", "releasenotes".
  const cuts = Array.from({ length: word.length - 1 }, (_, i) => [word.slice(0, i + 1), word.slice(i + 1)] as const).filter(([a, b]) => (a.length > 2 && b.length > 2) || (a.length > 1 && ENDINGS.includes(b)))
  const known = new Set(await vocabulary(`term IN (${cuts.flatMap(() => ['?', '?']).join(',') || "''"})`, cuts.flat(), 100))
  const two = await kept(cuts.filter(([a, b]) => known.has(a) && known.has(b)).map(([a, b]) => `${a} ${b}`))
  if (two.length) return two
  // The first letter is hardly ever the wrong one, but it is swapped with the second.
  const heads = [...new Set([word[0]!, word[1]!])]
  const terms = await vocabulary(`(${heads.map(() => '(term >= ? AND term < ?)').join(' OR ')}) AND length(term) BETWEEN ? AND ?`, [...heads.flatMap((h) => [h, next(h)]), word.length - most, word.length + most], 50_000)
  const near = terms.flatMap((term) => { const n = off(term, word, most); return n <= most ? [{ term, n }] : [] }).sort((a, b) => a.n - b.n)
  return kept(near.map(({ term }) => term))
}
