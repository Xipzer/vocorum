// A message of two characters (a > with no space) sent the drawing into an endless loop and froze the whole app,
// at the first tap on its thread. Every short message made of marks is drawn, and comes to an end.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Markdown } from '../web/src/markdown.tsx'
import { plain } from '../web/src/text.ts'

const MARKS = ['>', '-', '#', '*', '_', '~', '|', '`', '<', '[', '(', '\\', '1.', ' ', '\n', 'a', '┣', '⬥']
const draw = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, ctx: { userName: () => null, channelName: () => null } }))

test('every message of one to three marks is drawn', () => {
  let drawn = 0
  for (const a of MARKS) for (const b of ['', ...MARKS]) for (const c of b ? ['', ...MARKS] : ['']) {
    const text = a + b + c
    expect(typeof draw(text), JSON.stringify(text)).toBe('string')
    plain(text)
    drawn++
  }
  expect(drawn).toBeGreaterThan(6000)
  expect(draw('>a')).toContain('&gt;a')
}, 60_000)

test('a mark alone at a line start, inside other text and at its end', () => {
  for (const m of MARKS) for (const text of [`before\n${m}`, `${m}x\nafter`, `- item\n${m}x`, `> quoted\n${m}`, '```\n' + m, `| a | b |\n|---|---|\n${m}x`]) expect(typeof draw(text), JSON.stringify(text)).toBe('string')
})

test('words that go on inside a list item start on their own edge, not two spaces in', () => {
  const after = (text: string) => [...draw(text).matchAll(/class="paragraph">([^<]*)/g)].map((m) => m[1])
  expect(after('- one\n  - under it\n\n  goes on\n  and on\n- two')).toEqual(['goes on\nand on'])
  expect(after('1. one\n\n   goes on\n     deeper\n\nout again')).toEqual(['goes on\n  deeper\n\nout again'])
  // Spaces that belong to no list are his own.
  expect(after('  set in')).toEqual(['  set in'])
  expect(after('- one\n\nwords\n  set in')).toEqual(['words\n  set in'])
})

test('a notice is a box also when its words stand on the lines of its marks, or its end was cut off', () => {
  for (const text of ['<callout accent="#f59e0b">\nTwo are left.\n</callout>', '<callout>Two are left.</callout>', '<callout>Two are\nleft.</callout>', '<callout accent="#f59e0b">\nTwo are left.', 'Before\n<callout>\nTwo are left.</callout>\nafter']) {
    const drawn = draw(text)
    expect(drawn, text).toMatch(/class="container/)
    expect(drawn, text).not.toContain('&lt;')
    expect(plain(text), text).not.toContain('<')
  }
  // Words about the mark are words.
  expect(plain('<callout> is the mark of a notice')).toContain('<callout>')
  expect(draw('<callout> is the mark of a notice')).toContain('&lt;callout&gt; is the mark')
  // Thousands of open marks are no box in a box in a box.
  expect(draw('<callout>\n'.repeat(4000)).split('class="container').length - 1).toBeLessThan(2)
})

test('a bold or a code whose end was cut off with the message leaves no mark standing', () => {
  for (const [text, words] of [['Done.\n**Still wa…', 'Still wa…'], ['- **Core own …', 'Core own …'], ['-# 5. **…', '5. …'], ['see `pages/a…', 'see pages/a…']] as const) {
    expect(draw(text), text).toContain(words)
    expect(draw(text), text).not.toMatch(/\*|`/)
  }
  expect(draw('**Two** are left…')).toContain('<strong>Two</strong> are left…')
  expect(draw('It is 2 ** 3 …')).toContain('2 ** 3 …')
})
