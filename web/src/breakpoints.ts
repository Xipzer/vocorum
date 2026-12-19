// The app's two layouts, defined once for the stylesheets and the code. A phone is a narrow window, or
// a touch screen whose short side is a phone's: an iPhone on its side (844x390) keeps the phone layout,
// as Discord's iOS app does, while an iPad either way up (its short side 744 or more) and a short
// desktop window with a mouse keep the wide one. Wide is everything else.
//
// The code names them, `media('(--phone)')`, and `media()` below expands the name into plain queries.
// Stylesheets hold those plain queries themselves, so any bundler reads them (Vite, and the tests'
// esbuild fixtures, where an unexpanded name is a broken rule): tests/breakpoints.test.ts checks
// that each stylesheet's phone and wide queries are these, all of them, never a bare width.
export const CUSTOM_MEDIA: Record<string, readonly string[]> = {
  phone: ['(max-width: 767px)', '(pointer: coarse) and (max-height: 599px)'],
  wide: ['(min-width: 768px) and (min-height: 600px)', '(min-width: 768px) and (pointer: fine)', '(min-width: 768px) and (pointer: none)'],
}

// Splits at the commas between queries, not those inside brackets.
const queries = (list: string) => {
  const out: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ',' && depth === 0) { out.push(list.slice(from, i).trim()); from = i + 1 }
  }
  out.push(list.slice(from).trim())
  return out
}

/** A media query list with each `(--name)` replaced by its queries: a query naming one is repeated,
 *  once for each of them (each is a plain `and` of features, so it joins the rest of that query). */
export function media(list: string): string {
  const out: string[] = []
  for (const query of queries(list)) {
    const m = /\(--([a-z-]+)\)/.exec(query)
    if (!m) { out.push(query); continue }
    const alternatives = CUSTOM_MEDIA[m[1]!]
    if (!alternatives) throw new Error(`unknown custom media (--${m[1]})`)
    // `not` would apply to one of the queries only, not to the rule.
    if (/^\s*not\b/.test(query)) throw new Error(`custom media under not: ${query}`)
    for (const a of alternatives) out.push(...queries(media(query.slice(0, m.index) + a + query.slice(m.index + m[0].length))))
  }
  return out.join(', ')
}

/** A stylesheet with every @media naming custom media expanded (how the stylesheets were written). */
export const expandMedia = (css: string) => css.replace(/@media([^{;]*\(--[a-z-]+\)[^{;]*)\{/g, (_, list: string) => `@media ${media(list.trim())} {`)
