// What a stylesheet says of hover and of the focus ring is built for what he last used (web/last-input-css.ts),
// at the weight it was written with, and nothing else moves: `@media (hover: hover)` is about the pointer in
// use (html[data-hover]), and :focus-visible is the ring of a keyboard in use (html[data-keys]).
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { preprocessCSS, resolveConfig } from 'vite'
import { lastInput } from '../web/last-input-css.ts'

const config = await resolveConfig({ configFile: false, css: { postcss: { plugins: [lastInput()] } } }, 'build')
const built = async (css: string) => (await preprocessCSS(css, 'x.css', config)).code.replace(/\s+/g, ' ').trim()
const ON = ':where([data-hover=all] *, [data-hover] :not(.message, .message *))'
const OWN = ':where([data-hover=all] *)'

test('a rule for :hover follows the pointer in use', async () => {
  expect(await built('@media (hover: hover) { .a:hover { color: red } }')).toBe(`@media all { .a:hover${ON} { color: red } }`)
  expect(await built('@media (hover: hover) and (pointer: fine) { .a:is(:hover, :focus-within) .b { color: red } }')).toBe(`@media all { .a:is(:hover${ON}, :focus-within) .b { color: red } }`)
  expect(await built('@media (hover: hover) and (prefers-reduced-motion: no-preference) { .a:hover::before { color: red } }')).toBe(`@media (prefers-reduced-motion: no-preference) { .a:hover${ON}::before { color: red } }`)
  // The size a layout begins at is not the pointer's: only the hover goes.
  expect(await built('@media (min-width: 768px) and (hover: hover), (min-width: 768px) and (pointer: fine) and (hover: hover) { .a:hover { color: red } }')).toBe(`@media (min-width: 768px), (min-width: 768px) and (pointer: fine) { .a:hover${ON} { color: red } }`)
})

// On an iPad the trackpad lights a row and brings nothing up in it: no gear, no buttons in the place of its age.
test("what a rule paints follows the pointer in use, what it brings up or moves is a computer's", async () => {
  expect(await built('@media (hover: hover) { .a:hover .b { display: grid; color: red } }')).toBe(`@media all { .a:hover${ON} .b { color: red } .a:hover${OWN} .b { display: grid } }`)
  expect(await built('@media (hover: hover) { .a:hover .b { --size: 2; opacity: 1 } }')).toBe(`@media all { .a:hover${OWN} .b { --size: 2; opacity: 1 } }`)
  expect(await built('@media (hover: hover) { .a:hover { --fill: red; background: red } }')).toBe(`@media all { .a:hover${ON} { --fill: red; background: red } }`)
})

// In the :has() the mark's * would be any element, asked again for every row a chat adds.
test('a :has() is marked after its bracket, never inside it', async () => {
  expect(await built('@media (hover: hover) { .a:has(> .b:not(:disabled):hover) .c:hover { color: red } }')).toBe(`@media all { .a:has(> .b:not(:disabled):hover)${ON} .c:hover${ON} { color: red } }`)
  const dir = path.resolve(import.meta.dirname, '../web/src')
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')))
    expect((await built(fs.readFileSync(path.join(dir, file), 'utf8'))).match(/:has\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\[data-(?:keys|hover)[^{]*/g), file).toBeNull()
})

test('what is about the device stays as written, in its place', async () => {
  for (const css of [
    '@media (hover: hover) { .row:not(:hover, :focus-within) .act { opacity: 0 } }',
    '@media (hover: hover) and (pointer: fine) { ::-webkit-scrollbar-thumb:hover { top: 0 } }',
    '@media (hover: none) { .a { top: 0 } }',
    '.a:hover { top: 0 }',
  ]) expect(await built(css)).toBe(css)
  expect(await built('@media (hover: hover) { .act { opacity: 0 } .on .act, .row:hover .act { opacity: 1 } }'))
    .toBe(`@media (hover: hover) { .act { opacity: 0 } } @media (hover: hover) { .on .act { opacity: 1 } } @media all { .row:hover${OWN} .act { opacity: 1 } }`)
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

// A finger leaves what it tapped under :hover until it taps elsewhere: a heading of Settings, the topic, a player's speed
// stayed bright, as if it were the one chosen. Outside a query for a pointer a rule only takes a look away, keeps the one
// at rest, or is about what a computer alone has.
test('no rule lights what a finger has tapped', async () => {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const lit: string[] = []
  let file = ''
  const reads = (): ReturnType<typeof lastInput> => ({ postcssPlugin: 'reads', OnceExit(root) { root.walkRules(/:hover/, (rule) => {
    for (let at = rule.parent; at; at = at.parent as typeof at) if ('params' in at && String(at.params).split(',').every((q) => /\(hover: hover\)|\(pointer: fine\)/.test(q))) return
    if (rule.nodes.every((d) => d.type !== 'decl' || /^(none|transparent)$/.test(d.value))) return
    lit.push(...rule.selectors.filter((s) => /:hover/.test(s) && !/data-desktop|titlebar/.test(s) && !rule.selectors.includes(s.replace(/:hover/g, ''))).map((s) => `${file}: ${s}`))
  }) } })
  const source = await resolveConfig({ configFile: false, css: { postcss: { plugins: [reads()] } } }, 'build')
  for (file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))) await preprocessCSS(fs.readFileSync(path.join(dir, file), 'utf8'), 'x.css', source)
  expect(lit).toEqual([])
})

const RING = ':focus:where([data-keys] *, :read-write)'
test('a focus ring is drawn while he moves with the keyboard, and in a field he can type in', async () => {
  expect(await built('.a:focus-visible { top: 0 }')).toBe(`.a${RING} { top: 0 }`)
  expect(await built('.a:not(:hover, :focus-visible) > i, .b:has(input:focus-visible) { top: 0 }')).toBe(`.a:not(:hover, ${RING}) > i, .b:is(:has(input:focus):where([data-keys] *), :has(input:focus:where(:read-write))) { top: 0 }`)
  expect(await built('.a:focus-within { top: 0 }')).toBe('.a:focus-within { top: 0 }')
})

// A rule on plain :focus would draw its ring after a tap too: the chat had one of its own.
test('no stylesheet draws a ring on plain :focus, but on a field', async () => {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const drawn: string[] = []
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')))
    for (const [, selectors, body] of fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      if (!/(^|[;\s])(outline|outline-color|box-shadow|border|border-color):(?!\s*(none|0)\b)/.test(body!)) continue
      for (const s of selectors!.split(',')) if (/:focus(?![\w-])/.test(s) && !/\b(input|textarea|select)\b|-(input|search|note)\b/.test(s)) drawn.push(`${file}: ${s.trim()}`)
    }
  expect(drawn).toEqual([])
})
