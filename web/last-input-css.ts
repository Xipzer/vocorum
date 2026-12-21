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
// `:focus-visible`: what has the focus, while html[data-keys] is on; a field he can type in, always.

import type { CSSOptions } from 'vite'

type Plugin = Extract<NonNullable<Exclude<NonNullable<CSSOptions['postcss']>, string>['plugins']>[number], { postcssPlugin: string; OnceExit?: unknown }>

const QUERY = /\(hover: hover\)/
const ON = ':where([data-hover] *)'
const RING = ':focus:where([data-keys] *, :read-write)'
/** A selector the pointer lights: its :hover is not in a :not(), and not on a drawn part (a scrollbar's thumb). */
const lights = (selector: string) => /:hover\b/.test(selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')) && !/::[\w-]+:hover/.test(selector)
/** The query without its pointer: `(hover: hover)`, and the `(pointer: fine)` said right after it. */
const others = (params: string) => params.split(',').map((part) =>
  part.replace(/\(hover: hover\)( and \(pointer: fine\))?/, '').replace(/ and\s+and /, ' and ').replace(/^\s*and | and\s*$/g, '').trim() || 'all').join(', ')

export const lastInput = (): Plugin => ({
  postcssPlugin: 'last-input',
  OnceExit(root) {
    root.walkRules(/:focus-visible/, (rule) => { rule.selector = rule.selector.replaceAll(':focus-visible', RING) })
    root.walkAtRules('media', (at) => {
      if (!QUERY.test(at.params)) return
      // In the order written: what is lit and what stays, each in its own query.
      for (const node of [...(at.nodes ?? [])]) {
        if (node.type === 'comment') continue
        const lit = node.type === 'rule' ? node.selectors.filter(lights) : []
        const rest = node.type === 'rule' ? node.selectors.filter((s) => !lights(s)) : []
        if (node.type !== 'rule' || rest.length) {
          const own = at.clone({ nodes: [] })
          own.append(node.type === 'rule' ? node.clone({ selectors: rest }) : node.clone())
          at.before(own)
        }
        if (node.type === 'rule' && lit.length) {
          const own = at.clone({ params: others(at.params), nodes: [] })
          own.append(node.clone({ selectors: lit.map((s) => s.replace(/:hover\b/g, `:hover${ON}`)) }))
          at.before(own)
        }
      }
      at.remove()
    })
  },
})
