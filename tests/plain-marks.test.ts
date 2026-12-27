// A line that cannot draw markdown reads as the chat draws it, and a name keeps its own _, *, ~ and `.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { plainText } from '../src/sessions.ts'
import { Markdown } from '../web/src/markdown.tsx'
import { stepText } from '../web/src/steps.ts'
import { plain } from '../web/src/text.ts'

const none = { userName: () => null, channelName: () => null }
const drawn = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, ctx: none })).replace(/<[^>]+>/g, '').replace(/&gt;/g, '>')

// As Kimaki writes a name (every sign escaped), as people do, and within marks.
const NAMES = ['test_laps_v2.json', '__init__.py', '_private', 'a*b*c', 'x~~y~~z', '~/notes_old_2', 'it`s `here`', '2 * 3 * 4']
const escaped = (name: string) => name.replace(/[_*~`]/g, '\\$&')

test('an escaped name is itself, bare and in italics, in the line of the steps, on the hub and in the chat', () => {
  for (const name of NAMES) {
    for (const read of [plain, plainText, drawn]) {
      expect(read(escaped(name)), name).toBe(name)
      expect(read(`shell _Run ${escaped(name)}_`), name).toBe(`shell Run ${name}`)
    }
    expect(stepText(`-# ┣ shell _Run ${escaped(name)}_`)).toBe(`shell Run ${name}`)
    expect(plain(`\`${name.replace(/`/g, '')}\``)).toBe(name.replace(/`/g, ''))
  }
})
test('a name that was not escaped loses only what the chat draws as marks', () => {
  for (const text of ['Run test_laps_v2.json now', 'a_b_ c', 'src/**/*.ts', '2 * 3 * 4', 'a ~b~ c', '_a_b_c_', '**bold _and slanted_ words**', '***both***', '*a*b', '~~gone~~ `kept_as_it_is`', '__init__.py']) {
    expect(plain(text), text).toBe(drawn(text))
    expect(plainText(text), text).toBe(drawn(text))
  }
  // A line cut in the middle of its marks shows none of them.
  expect(plain('**A headline that was cu')).toBe('A headline that was cu')
  expect(plain('Run `pnpm te')).toBe('Run pnpm te')
})
test('a long run of marks is read at once', () => {
  const at = performance.now()
  for (const long of ['*a'.repeat(8000), '_a'.repeat(8000), '*'.repeat(16_000), '_'.repeat(16_000), '`'.repeat(16_000), '\\_'.repeat(8000), '~~a'.repeat(5000)]) { plain(long); plainText(long) }
  expect(performance.now() - at).toBeLessThan(4000)
})

test('a star that stands for any name is no italic, in the chat and on one line', () => {
  for (const text of ['look at *.png and page-*', 'three files, side-*.json, all of them (*.md, *.txt)', 'src/**/*.ts and lib/*/x.ts']) {
    expect(drawn(text), text).toBe(text)
    expect(plain(text), text).toBe(text)
  }
  for (const read of [drawn, plain]) {
    expect(read('*slanted*, as *here*.')).toBe('slanted, as here.')
    // As Kimaki writes the file of a step, one whose name begins with a full stop too.
    expect(read('write *.env.example* (4 lines), *.nvmrc*')).toBe('write .env.example (4 lines), .nvmrc')
    expect(read('the list */etc/hosts* is read, *...and so on*')).toBe('the list /etc/hosts is read, ...and so on')
  }
})
