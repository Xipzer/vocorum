// A browser finds the rules an element may take by what their last part names: a class, an id, an attribute, a tag. A rule
// whose last part names several at once, `:is(.member-avatar, .dm-avatar)`, stands under none of them, so every part of the
// page is held against it each time it is styled. The app had 180 such rules, and a press on a chat tried each of them some
// two thousand times. They are written as ever, and the build says them one by one: the same parts, at the same weight.

import type { CSSOptions } from 'vite'

type Plugin = Extract<NonNullable<Exclude<NonNullable<CSSOptions['postcss']>, string>['plugins']>[number], { postcssPlugin: string; OnceExit?: unknown }>
type Weight = [ids: number, classes: number, tags: number]

/** Where the bracket opened at `at` closes. */
const closes = (s: string, at: number) => {
  for (let deep = 0, i = at, quote = ''; i < s.length; i++) {
    const c = s[i]!
    if (c === '\\') i++
    else if (quote) quote = c === quote ? '' : quote
    else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') deep++
    else if ((c === ')' || c === ']') && !--deep) return i
  }
  return s.length - 1
}
/** The selector in its simple parts and what stands between its compounds, brackets kept whole. */
const parts = (s: string) => {
  const out: string[] = []
  for (let i = 0; i < s.length;) {
    let end = i + 1
    if (/[\s>+~,]/.test(s[i]!)) while (/[\s>+~,]/.test(s[end] ?? '')) end++
    else {
      if (s.startsWith('::', i)) end++
      if (s[i] === '[') end = closes(s, i) + 1
      else {
        while (end < s.length && !/[\s>+~,.#:[(*&]/.test(s[end]!)) end += s[end] === '\\' ? 2 : 1
        if (s[end] === '(') end = closes(s, end) + 1
      }
    }
    out.push(s.slice(i, end))
    i = end
  }
  return out
}
const between = (part: string) => /^[\s>+~,]/.test(part)
/** The selectors of a list. */
const listed = (s: string) => parts(s).reduce<string[]>((all, part) => {
  if (between(part) && part.includes(',')) all.push('')
  else all[all.length - 1] += part
  return all
}, ['']).map((one) => one.trim())
const inside = (part: string) => part.slice(part.indexOf('(') + 1, -1)

const heavier = (a: Weight, b: Weight) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0 ? a : b
const heaviest = (list: string) => listed(list).map(weight).reduce(heavier)
export function weight(selector: string): Weight {
  const all: Weight = [0, 0, 0]
  for (const part of parts(selector)) {
    if (between(part) || part === '*' || part.startsWith(':where(')) continue
    if (/^:(is|not|has)\(/.test(part)) heaviest(inside(part)).forEach((n, i) => { all[i]! += n })
    else all[part[0] === '#' ? 0 : /^(::|[^.:[])/.test(part) ? 2 : 1]!++
  }
  return all
}

const named = (part: string) => /^[.#[]/.test(part) || /^[a-z]/i.test(part)
const last = (all: string[]) => all.findLastIndex(between) + 1
const isKeyed = (selector: string) => { const all = parts(selector); return all.slice(last(all)).some(named) }

/** The selector as several, each with a name of its own in its last part. As it is where it has one, or cannot have. */
export function keyed(selector: string): string[] {
  const all = parts(selector), from = last(all), end = all.slice(from)
  if (end.includes('&') || end.some(named)) return [selector]
  for (const [i, part] of end.entries()) {
    if (!/^:(is|where)\(/.test(part)) continue
    const each = listed(inside(part)).flatMap(keyed)
    if (each.length < 2 || !each.every(isKeyed)) continue
    const before = all.slice(0, from).join(''), rest = [...end.slice(0, i), ...end.slice(i + 1)].join('')
    if (part.startsWith(':where(')) return each.map((one) => `${before}:where(${one})${rest}`)
    // A list weighs as much as the heaviest in it. One that is lighter is only named beside the whole list.
    const most = String(heaviest(inside(part)))
    return each.map((one) => `${before}${String(weight(one)) !== most ? `:where(${one})${part}` : parts(one).some(between) || /:[:-]/.test(one) ? `:is(${one})` : one}${rest}`)
  }
  return [selector]
}

// What a change of state touches is found by a name as well, the one beside the state: `.row:hover .x` is asked of rows alone.
// A state in a list has none there (`.row:not(:hover) .x`), and WebKit then goes through all the page below whatever changed,
// before the change and after it. With the focus it does so once more for each thing around the one that has it: six such
// rules, and a press on the message box waited 8 ms longer for its keyboard. So the build says the name in the list too.
const STATE = /^:(hover|active|focus-within)$/
const nameless = (one: string) => { const all = parts(one), end = all.slice(last(all)); return end.some((part) => STATE.test(part)) && !end.some(named) }
const withName = (name: string, one: string) => { const all = parts(one), from = last(all); return [...all.slice(0, from), name, ...all.slice(from)].join('') }

/** The selector with a name beside each state that what follows hangs on: the same parts, at the same weight. */
export function stated(selector: string): string {
  const all = parts(selector), out: string[] = []
  for (let from = 0; from < all.length;) {
    let to = all.findIndex((part, i) => i >= from && between(part))
    if (to < 0) to = all.length
    const compound = all.slice(from, to), name = compound.find((part) => /^[.#[]/.test(part)) ?? compound.find((part) => /^[a-z]/i.test(part))
    // One step below, or beside, is not all the page below.
    const near = to === all.length || (!all.slice(to + 1).some(between) && all[to]!.trim() !== '')
    // In a :where() a name weighs nothing. In another list it weighs, so there it moves in. Only one can take it, and none where
    // it is the only name of another state or of a :has() beside it.
    const needed = compound.filter(named).length === 1 && compound.some((part) => /^:(?!is\(|not\(|where\(|:)/.test(part))
    let moved = false
    const said = name === undefined || near ? compound : compound.map((part) => {
      const kind = /^:(is|not|where)\(/.exec(part)?.[1], list = kind ? listed(inside(part)) : []
      if (!list.some(nameless) || (kind !== 'where' && (moved || needed))) return part
      if (kind !== 'where') moved = true
      return `:${kind}(${list.map((one) => withName(name, one)).join(', ')})`
    })
    out.push(...(moved ? said.map((part, i) => (part === name && i === compound.indexOf(name!) ? `:where(${name})` : part)) : said), ...all.slice(to, to + 1))
    from = to + 1
  }
  return out.join('')
}

/** `&::before`, `&:not(.a)`: right on what it is nested in, and not on something in there. */
const rightOn = (selector: string) => /^&[^\s&]+$/.test(selector.replace(/\([^&]*\)/g, '()'))

export const keyedRules = (): Plugin => ({
  postcssPlugin: 'keyed-rules',
  OnceExit(root) {
    root.walkRules(/:(is|where)\(/, (rule) => { rule.selectors = rule.selectors.flatMap(keyed) })
    // What is nested right on several, `.a, .b { &::before { … } }`, says them all in its last part as well. Where only such
    // stand at the end of the rule, each is a rule of its own behind it.
    root.walkRules((rule) => {
      if (rule.parent?.type === 'rule' || rule.selectors.length < 2) return
      for (let own = rule.last; own?.type === 'rule' && own.selectors.every(rightOn); own = rule.last) {
        rule.after(own.clone({ selectors: own.selectors.flatMap((s) => keyed(`:is(${rule.selectors.join(', ')})${s.slice(1)}`)) }))
        own.remove()
      }
    })
    root.walkRules(/:(is|not|where)\([^{]*:(hover|active|focus-within)/, (rule) => { rule.selectors = rule.selectors.map(stated) })
  },
})
