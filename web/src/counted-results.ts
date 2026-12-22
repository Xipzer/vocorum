// Counted results in an agent's words: "63 passed", "12 of 24 always failed", "3 of the 6 new tests fail".
// Only a count that is said to have passed or failed is one. A count of nothing, a condition, a question,
// a quote, or a number that names something ("step 3 failed") is not.

const COUNT = '\\d{1,3}(?:,\\d{3})+|\\d{1,7}'
const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const THINGS = '(?:tests?|checks?|cases?|specs?|suites?|assertions?|comparisons?|scenarios?|runs?|builds?|jobs?|(?:test|spec) files?)'
// Up to two words between the count and the thing: "new", "hub", "of my". Not one that starts another thought.
const BETWEEN = '(?!(?:say|said|that|which|whose|who|if|whether|when|while|where|after|before|until|and|or|but|because|than|to|in|on|at|with|without|from|for|is|are|was|were|has|have|had|not|no)\\b)[a-z][\\w-]*[\\w](?<!s)'
const RESULT = new RegExp(
  `(?<![\\w.,:/#$€£%+\\-"'“‘«])(?:(${COUNT})(?:(?: of (?:(?:the|all|its|my|our|these|those) )?| ?/ ?)(${COUNT}))?|(${WORDS.join('|')}))(?![\\w%])` +
  `((?: of (?:the|my|our|its|these|those))?(?: ${BETWEEN}){0,2} ${THINGS})?` +
  `(?: (?:have|has|had|are|is|were|was|now|still|all|both|also|always|again)){0,2}` +
  ` (?:(pass(?:ed|es|ing)?|green)|(fail(?:ed|s|ing)?|red)|(failures?))(?![\\w-])`, 'gi')
const MAYBE = /\b(?:pass|fail|green\b|red\b)/i

// The word before the count that makes it a name: "step 3", "attempt 2 of 3".
const NAMES = /\b(?:step|stage|part|attempt|try|retry|round|phase|batch|chunk|page|run|test|task|job|build|version|shard|case|item|group|wave|section|file|line|row|number|no\.?|nr\.?) $/i
// What makes the clause no statement of fact.
const UNSURE = /\b(?:if|unless|until|whether|when|whenever|once|would|could|should|may|might|must|will|can|expect|expects|expected|want|wants|needs?|no|not|never|none|neither|nor|without|suppose|imagine|cannot|which of)\b|n['’]t\b|^\s*(?:did|do|does|have|has|are|were|is|was|which|how)\b/i
// Where a count that says no thing may stand, and what may come after its result.
const OPENS = /(?:^|[\n:;,(|·—–•→=✓✔✗✘×⬥✅❌]|\s-|\b(?:tests|checks|files|results?|and|but|plus|with|all|only|now|still|just|exactly|another|other))\s*$/i
const LISTED = /\d,?(?: and| or|,)? *$/
const CLOSES = /^(?:\s*(?:$|[^\s\w.]|\.(?!\d))|\s*\n|\s+(?:in|on|at|with|without|and|but|or|after|before|twice|again|for|because|as|so|plus|when|while|since|both|each|per|overall|total|today|yesterday|then|everywhere|here|there|out of)\b)/i
const JOINS = /^[\s.,;|()·]*(?:(?:and|but|plus|with|\d[\d,]* skipped,?(?: and)?)\s+)?$/i

export type CountedResult = { from: number; to: number; passed: boolean }

/** The counted results in `text`; `before` and `after` are the words around it in the same paragraph. */
export function countedResults(text: string, before = '', after = ''): CountedResult[] {
  if (!MAYBE.test(text)) return []
  const out: CountedResult[] = []
  before = before.replace(/[*_~]/g, '')
  after = after.replace(/[*_~]/g, '')
  for (const m of text.matchAll(RESULT)) {
    const [all, count, whole, word, thing, passed, , failures] = m
    const from = m.index, to = from + all.length
    const lead = (before + text.slice(Math.max(0, from - 160), from)).slice(-160)
    const last = out.at(-1)
    const joined = Boolean(last && JOINS.test(text.slice(last.to, from)))
    const n = Number(count?.replaceAll(',', ''))
    if (n === 0 || (whole && n > Number(whole.replaceAll(',', '')))) continue
    // "one failed" and "2 failures" are results only beside another one.
    if ((word || failures) && !joined && !(failures && /\d\D*\bpass\w* with $/i.test(lead))) continue
    // One test, more tests: "UI 180 test passed" is no count.
    if (thing && !whole && !/ of /.test(thing) && /s$/i.test(thing) === (word ? word.toLowerCase() === 'one' : n === 1)) continue
    if (NAMES.test(lead) || UNSURE.test(/[^.!?;:,\n|(]*$/.exec(lead)![0])) continue
    const rest = (text.slice(to, to + 40) + after).slice(0, 40)
    if (/^\s*\?/.test(rest)) continue
    if (!thing && !joined) {
      if (!whole && (!OPENS.test(lead) || LISTED.test(lead))) continue
    }
    // A colour by itself is a colour: "3 red, 2 blue".
    if (!thing && (!CLOSES.test(rest) || (!whole && /(?:green|red)$/i.test(all)))) continue
    out.push({ from, to, passed: Boolean(passed) })
  }
  return out
}
