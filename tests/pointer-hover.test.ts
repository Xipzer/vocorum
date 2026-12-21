// A stylesheet's `@media (hover: hover)` is about the pointer in use (web/pointer-hover.ts): a rule for
// :hover in it is built for html[data-hover], at the weight it was written with, and nothing else moves.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { preprocessCSS, resolveConfig } from 'vite'
import { pointerHover } from '../web/pointer-hover.ts'

const config = await resolveConfig({ configFile: false, css: { postcss: { plugins: [pointerHover()] } } }, 'build')
const built = async (css: string) => (await preprocessCSS(css, 'x.css', config)).code.replace(/\s+/g, ' ').trim()
const ON = ':where([data-hover] *)'

test('a rule for :hover follows the pointer in use', async () => {
  expect(await built('@media (hover: hover) { .a:hover { top: 0 } }')).toBe(`@media all { .a:hover${ON} { top: 0 } }`)
  expect(await built('@media (hover: hover) and (pointer: fine) { .a:is(:hover, :focus-within) .b { top: 0 } }')).toBe(`@media all { .a:is(:hover${ON}, :focus-within) .b { top: 0 } }`)
  expect(await built('@media (hover: hover) and (prefers-reduced-motion: no-preference) { .a:hover::before { top: 0 } }')).toBe(`@media (prefers-reduced-motion: no-preference) { .a:hover${ON}::before { top: 0 } }`)
  // The size a layout begins at is not the pointer's: only the hover goes.
  expect(await built('@media (min-width: 768px) and (hover: hover), (min-width: 768px) and (pointer: fine) and (hover: hover) { .a:hover { top: 0 } }')).toBe(`@media (min-width: 768px), (min-width: 768px) and (pointer: fine) { .a:hover${ON} { top: 0 } }`)
})

test('what is about the device stays as written, in its place', async () => {
  for (const css of [
    '@media (hover: hover) { .row:not(:hover, :focus-within) .act { opacity: 0 } }',
    '@media (hover: hover) and (pointer: fine) { ::-webkit-scrollbar-thumb:hover { top: 0 } }',
    '@media (hover: none) { .a { top: 0 } }',
    '.a:hover { top: 0 }',
  ]) expect(await built(css)).toBe(css)
  expect(await built('@media (hover: hover) { .act { opacity: 0 } .on .act, .row:hover .act { opacity: 1 } }'))
    .toBe(`@media (hover: hover) { .act { opacity: 0 } } @media (hover: hover) { .on .act { opacity: 1 } } @media all { .row:hover${ON} .act { opacity: 1 } }`)
})

test("no rule the app ships for :hover is left to the device's first pointer", async () => {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const left: string[] = []
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))) {
    const css = await built(fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
    for (const [, inside] of css.matchAll(/@media [^{]*\(hover: hover\)[^{]*\{((?:[^{}]|\{[^{}]*\})*)\}/g))
      for (const [, selector] of inside!.matchAll(/([^{}]+)\{[^{}]*\}/g))
        if (/:hover/.test(selector!.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '').replace(/::[\w-]+:hover/g, ''))) left.push(`${file}: ${selector!.trim()}`)
  }
  expect(left).toEqual([])
})
