// A rule whose last part names several (`:is(.a, .b)`) is built as one for each (web/keyed-css.ts), for a browser looks rules
// up by a name in their last part and holds those without one against every part of the page. Nothing else may change: the
// same parts at the same weight, in the same order.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { preprocessCSS, resolveConfig } from 'vite'
import { keyed, keyedRules, weight } from '../web/keyed-css.ts'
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

test('what is nested right on several comes behind them, in its order', async () => {
  expect(await built(':is(.a, .b) { top: 0; & .c { top: 1px } &:not(.d, .e) { top: 2px } &::before { top: 3px } }'))
    .toBe('.a, .b { top: 0; & .c { top: 1px } } .a:not(.d, .e), .b:not(.d, .e) { top: 2px } .a::before, .b::before { top: 3px }')
  // Something after it would be said before it.
  for (const css of ['.a, .b { &::before { top: 0 } top: 1px }', '.a { &::before { top: 0 } }', '.a, .b { &::before { top: 0 } & .c { top: 1px } }']) expect(await built(css)).toBe(css)
})

test('every rule of the app keeps its weight, and hardly one is held against every part of the page', async () => {
  const dir = path.resolve(import.meta.dirname, '../web/src'), app = await resolveConfig({ configFile: false, css: { postcss: { plugins: [lastInput()] } } }, 'build')
  let split = 0
  const several: string[] = []
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))) {
    const css = await built(fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), app)
    for (const [, list] of css.matchAll(/(?<=^|[{};])\s*([^{};@]+)\{/g)) {
      // Each of a list, told apart by a comma outside all brackets.
      for (const one of list!.split(/,(?![^(]*\))(?![^([]*\]|[^(]*\([^)]*\)[^(]*\))/).map((s) => s.trim())) {
        const out = keyed(one)
        if (out.length > 1) split++
        for (const each of out) expect(weight(each), `${file}: ${one} -> ${each}`).toEqual(weight(one))
        if (out.length === 1 && /(^|[\s>+~]):(is|where)\([^()]*,[^()]*\)$/.test(one) && !/:(is|where)\((?=[^)]*(^|[,(]\s*)[:*])/.test(one)) several.push(`${file}: ${one}`)
      }
    }
  }
  expect(split).toBeGreaterThan(100)
  expect(several.join('\n')).toBe('')
})
