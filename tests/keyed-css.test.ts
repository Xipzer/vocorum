// A rule whose last part names several (`:is(.a, .b)`) is built as one for each (web/keyed-css.ts), for a browser looks rules
// up by a name in their last part and holds those without one against every part of the page. Nothing else may change: the
// same parts at the same weight, in the same order.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { preprocessCSS, resolveConfig } from 'vite'
import { keyed, keyedRules, stated, weight } from '../web/keyed-css.ts'
import { lastInput } from '../web/last-input-css.ts'

const config = await resolveConfig({ configFile: false, css: { postcss: { plugins: [keyedRules()] } } }, 'build')
const built = async (css: string, of = config) => (await preprocessCSS(css, 'x.css', of)).code.replace(/\s+/g, ' ').trim()

test.each([
  [':is(.a, .b)::before', ['.a::before', '.b::before']],
  ['.x > :hover:is(button.a, .b.c)', ['.x > :where(button.a):is(button.a, .b.c):hover', '.x > .b.c:hover']],
  [':where(b, strong)', [':where(b)', ':where(strong)']],
  // One that is lighter than the list keeps the weight of the list.
  ['html :is(.chat, .chat > .head)', ['html :where(.chat):is(.chat, .chat > .head)', 'html :is(.chat > .head)']],
  [':where([data-press] :is(.a, .b), input)', [':where([data-press] .a)', ':where([data-press] .b)', ':where(input)']],
  ['[title="a, (b"] :is(.a, .b\\:c)', ['[title="a, (b"] .a', '[title="a, (b"] .b\\:c']],
  ['& :is(.a, .b)', ['& .a', '& .b']],
  // Several of several: by the first of them alone.
  [':is(.a, .b):is(:hover, :has(> .c))', ['.a:is(:hover, :has(> .c))', '.b:is(:hover, :has(> .c))']],
])('%s', (one, several) => expect(keyed(one)).toEqual(several))

test.each(['.a:is(.b, .c)', '.a > *', '.a > :first-child', ':is(:first-child, .a)', '.x :not(.a, .b)', ':is(.a, .b) .c', '&:is(.a, .b)', ':is(.a)'])('%s stays as it is written', (one) => expect(keyed(one)).toEqual([one]))

// Cut where `at` says so outside all brackets, what stands between kept.
const cut = (s: string, at: RegExp) => {
  const out = ['']
  let deep = 0
  for (const c of s) {
    if (/[([]/.test(c)) deep++
    if (/[)\]]/.test(c)) deep--
    if (!deep && at.test(c)) out.push(c, '')
    else out[out.length - 1] += c
  }
  return out
}
const listed = (list: string) => cut(list, /,/).filter((_, i) => i % 2 === 0).map((one) => one.trim())
// The states of a selector that stand in a compound without a name, with more than a step from there to its end.
const deepStates = (selector: string, below = '', found: string[] = []): string[] => {
  const steps = cut(selector.replace(/\s*([>+~])\s*/g, '$1').trim(), /[\s>+~]/)
  for (let i = 0; i < steps.length; i += 2) {
    const after = steps.slice(i + 1).filter((_, n) => n % 2 === 0).join('') + below, own: string[] = []
    const plain = steps[i]!.replace(/:(is|not|where|has)(\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))/g, (_, kind: string, list: string) => { if (kind !== 'has') own.push(list.slice(1, -1)); return '' })
    if (/:(hover|active|focus-within)\b/.test(plain) && !/^[a-z&]|[.#[]/i.test(plain) && /\s|.[>+~]/.test(after)) found.push(steps[i]!)
    for (const list of own) for (const one of listed(list)) deepStates(one, after, found)
  }
  return found
}

// WebKit finds what a change of state touches by the name beside the state, and goes through the page where there is none.
test.each([
  ['.row:not(:hover) .x', ':where(.row):not(.row:hover) .x'],
  ['.list[data-a] > .row.on:is(:focus-within, .a, .b :hover) .x > .y', '.list[data-a] > :where(.row).on:is(.row:focus-within, .row.a, .b .row:hover) .x > .y'],
  ['button:not(:active, [data-a]) svg', ':where(button):not(button:active, button[data-a]) svg'],
  ['.row:where(:hover) .x', '.row:where(.row:hover) .x'],
  ['.row:is(:hover:where([data-hover="all"] *), .a) .x', ':where(.row):is(.row:hover:where([data-hover="all"] *), .row.a) .x'],
])('%s', (one, other) => { expect(stated(one)).toBe(other); expect(weight(other)).toEqual(weight(one)) })

test('a state without a name is found wherever it stands', () => {
  for (const one of ['.a:not(:hover) .x', ':hover .x', '.a:is(.b, :focus-within) > .x > .y', '.a:is(.b:not(:active)) .x', '.a:not(:hover) + .b .x']) expect(deepStates(one), one).not.toEqual([])
  for (const one of ['.a:hover .x', '.a:not(.a:hover) .x', '.a:not(:hover) > .x', '.x .a:not(:hover)', '.a:has(:hover) .x', 'button:active .x']) expect(deepStates(one), one).toEqual([])
})

test.each(['.row:hover .x', '.x .row:not(:hover)', '.row:not(.row:hover) .x', '.row:not(:disabled) .x', ':not(:hover) .x', '.row:not(.a:hover, .b) .x', '.row:not(:hover) > .x', '.row:has(> .a):not(:hover) .x', '.row:focus:not(:hover) .x'])('%s stays as it is written', (one) => expect(stated(one)).toBe(one))

test('what is nested right on several comes behind them, in its order', async () => {
  expect(await built(':is(.a, .b) { top: 0; & .c { top: 1px } &:not(.d, .e) { top: 2px } &::before { top: 3px } }'))
    .toBe('.a, .b { top: 0; & .c { top: 1px } } .a:not(.d, .e), .b:not(.d, .e) { top: 2px } .a::before, .b::before { top: 3px }')
  // Something after it would be said before it.
  for (const css of ['.a, .b { &::before { top: 0 } top: 1px }', '.a { &::before { top: 0 } }', '.a, .b { &::before { top: 0 } & .c { top: 1px } }']) expect(await built(css)).toBe(css)
})

test('every rule of the app keeps its weight, and hardly one is held against every part of the page', async () => {
  const dir = path.resolve(import.meta.dirname, '../web/src'), app = await resolveConfig({ configFile: false, css: { postcss: { plugins: [lastInput()] } } }, 'build')
  let split = 0
  const several: string[] = [], deep: string[] = []
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))) {
    const css = await built(fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), app)
    for (const [, list] of css.matchAll(/(?<=^|[{};])\s*([^{};@]+)\{/g)) {
      for (const one of listed(list!)) {
        const out = keyed(one)
        for (const each of out.map(stated)) {
          expect(weight(each), `${file}: ${one} -> ${each}`).toEqual(weight(one))
          if (deepStates(each).length) deep.push(`${file}: ${each}`)
        }
        if (out.length > 1) split++
        for (const each of out) expect(weight(each), `${file}: ${one} -> ${each}`).toEqual(weight(one))
        if (out.length === 1 && /(^|[\s>+~]):(is|where)\([^()]*,[^()]*\)$/.test(one) && !/:(is|where)\((?=[^)]*(^|[,(]\s*)[:*])/.test(one)) several.push(`${file}: ${one}`)
      }
    }
  }
  expect(split).toBeGreaterThan(100)
  expect(deep.join('\n'), 'a state with no name beside it, and what hangs on it any way below').toBe('')
  expect(several.join('\n')).toBe('')
})
