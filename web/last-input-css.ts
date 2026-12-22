// What a stylesheet's `@media (hover: hover)` and `:focus-visible` mean in this app: what he last used
// (web/src/last-input.ts), not what the device or the browser supposes. Stylesheets are written as ever, and
// the build puts the marks of <html> in. `:where` adds no weight to a rule.
//
// `@media (hover: hover)`: the pointer in use can hover, not the device's first one. The browser answers for
// the first, once: an iPad says no though its trackpad hovers, and a computer with a touch screen says yes to
// a finger, whose last tap stays under :hover until the next. So a rule for :hover inside that query is built
// as one for :hover while html[data-hover] is on. Anything else in such a query (a thin scrollbar, a control
// hidden until its row is hovered) is about the device, and stays as written.
//
// On an iPad the trackpad only lights: what a rule paints follows the pointer there, what it brings up, takes
// away or moves (a row's gear, its age giving way to buttons, a picture's menu) does not, and in a message
// nothing does. For that the mark must say `all` (last-input.ts).
//
// `:focus-visible`: what has the focus, while html[data-keys] is on; a field he can type in, always.
//
// Inside a :has() the mark stands after its bracket. In it, the `*` would mean any element, and the browser
// asks the :has() again for every element that comes or goes: an older page of a long chat took WebKit a
// quarter of a second more (tests/row-restyle.browser.test.ts).

import type { CSSOptions } from 'vite'

type Plugin = Extract<NonNullable<Exclude<NonNullable<CSSOptions['postcss']>, string>['plugins']>[number], { postcssPlugin: string; OnceExit?: unknown }>

const QUERY = /\(hover: hover\)/
const ON = ':where([data-hover=all] *, [data-hover] :not(.message, .message *))'
const OWN = ':where([data-hover=all] *)'
/** What only paints: a light under the pointer. Every other property brings something up, or moves it. */
const PAINT = /^(color|background(-color|-image)?|border-color|box-shadow|text-decoration|fill|stroke|filter|cursor)$/
const RING = ':focus:where([data-keys] *, :read-write)'
/** The selector with `one` changed outside every :has(), and each :has() that holds it by `within`. */
const each = (selector: string, find: RegExp, one: string, within: (has: string) => string) => {
  let out = '', from = 0
  for (let at = selector.indexOf(':has('); at >= 0; at = selector.indexOf(':has(', from)) {
    let end = at + 5
    for (let deep = 1; deep && end < selector.length; end++) deep += selector[end] === '(' ? 1 : selector[end] === ')' ? -1 : 0
    const has = selector.slice(at, end)
    out += selector.slice(from, at).replace(find, one) + (has.search(find) >= 0 ? within(has) : has)
    from = end
  }
  return out + selector.slice(from).replace(find, one)
}
const ringed = (selector: string) => each(selector, /:focus-visible/g, RING, (has) =>
  `:is(${has.replaceAll(':focus-visible', ':focus')}:where([data-keys] *), ${has.replaceAll(':focus-visible', ':focus:where(:read-write)')})`)
const lit = (selector: string, on: string) => each(selector, /:hover\b/g, `:hover${on}`, (has) => has + on)
/** A selector the pointer lights: its :hover is not in a :not(), and not on a drawn part (a scrollbar's thumb). */
const lights = (selector: string) => /:hover\b/.test(selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')) && !/::[\w-]+:hover/.test(selector)
/** The query without its pointer: `(hover: hover)`, and the `(pointer: fine)` said right after it. */
const others = (params: string) => params.split(',').map((part) =>
  part.replace(/\(hover: hover\)( and \(pointer: fine\))?/, '').replace(/ and\s+and /, ' and ').replace(/^\s*and | and\s*$/g, '').trim() || 'all').join(', ')

export const lastInput = (): Plugin => ({
  postcssPlugin: 'last-input',
  OnceExit(root) {
    root.walkRules(/:focus-visible/, (rule) => { rule.selector = ringed(rule.selector) })
    root.walkAtRules('media', (at) => {
      if (!QUERY.test(at.params)) return
      // In the order written: what is lit and what stays, each in its own query.
      for (const node of [...(at.nodes ?? [])]) {
        if (node.type === 'comment') continue
        const shown = node.type === 'rule' ? node.selectors.filter(lights) : []
        const rest = node.type === 'rule' ? node.selectors.filter((s) => !lights(s)) : []
        if (node.type !== 'rule' || rest.length) {
          const own = at.clone({ nodes: [] })
          own.append(node.type === 'rule' ? node.clone({ selectors: rest }) : node.clone())
          at.before(own)
        }
        if (node.type === 'rule' && shown.length) {
          const own = at.clone({ params: others(at.params), nodes: [] })
          const moves = node.nodes.some((d) => d.type === 'decl' && !d.variable && !PAINT.test(d.prop))
          for (const [on, paints] of moves ? [[ON, true], [OWN, false]] as const : [[ON, true]] as const) {
            const part = node.clone({ selectors: shown.map((s) => lit(s, on)) })
            if (moves) part.each((d) => { if (d.type !== 'decl' || PAINT.test(d.prop) !== paints) d.remove() })
            if (part.nodes.length) own.append(part)
          }
          at.before(own)
        }
      }
      at.remove()
    })
  },
})
