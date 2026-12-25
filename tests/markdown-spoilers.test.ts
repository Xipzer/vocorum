// Where a spoiler begins and ends in the chat is Discord's rule (web client 698700): it opens at || where the text
// is being read and closes at the nearest ||, in code or after a backslash too; what it holds is then read as
// markdown of its own. The chat used to cut a message into blocks, cells, items and limits first, so a spoiler
// over any of them showed its words while the notification for the same message said "Spoiler".
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { previewText, PREVIEW_MAX } from '../src/preview-text.ts'
import { plainText } from '../src/sessions.ts'
import { cutText, cutWords, hideSpoilers } from '../src/spoiler-text.ts'
import { Markdown } from '../web/src/markdown.tsx'
import { plain } from '../web/src/text.ts'

const html = (text: string, limit?: number) => renderToStaticMarkup(createElement(Markdown, { text, ctx: {} as never, limit }))
// What can be read without revealing anything: the markup with each hidden element taken out.
function shown(markup: string) {
  let out = markup
  for (let at = out.search(/<(div|span) style="visibility:hidden">/); at >= 0; at = out.search(/<(div|span) style="visibility:hidden">/)) {
    const tag = out.startsWith('<div', at) ? 'div' : 'span'
    let depth = 0, end = at
    for (const m of out.slice(at).matchAll(new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g'))) {
      depth += m[1] ? -1 : 1
      if (!depth) { end = at + m.index + m[0].length; break }
    }
    out = `${out.slice(0, at)}#${out.slice(end)}`
  }
  return out.replace(/<button.*?<\/button>/g, '').replace(/<[^>]*>/g, '~').replace(/~+/g, '~')
}

test.each([
  ['a fence', 'before\n||\n```ts\nsecret\n```\n||\nafter'],
  ['a fence on the marks’ own lines', 'before ||```\nsecret\n```|| after'],
  ['a list', 'before ||secret\n- secret\n- secret|| after'],
  ['a heading', 'before\n||secret\n# secret\nsecret||\nafter'],
  ['a quote', 'before\n||secret\n> secret\nsecret||\nafter'],
  ['small text', 'before\n||secret\n-# secret||\nafter'],
  ['labels and values', 'before\n||**secret** secret\n**secret** secret||\nafter'],
  ['labels and values, opened after a label', '**before** ||secret\n**secret** secret|| after'],
  ['plain lines', 'before ||secret\n\nsecret|| after'],
  ['the lines under a list item', '- before ||secret\n  secret|| after\n- after'],
  ['the items nested in a list item', '- before ||secret\n  - secret\n  - secret||\n- after'],
  ['two of an item’s own lines', '- before ||secret\n  secret|| and ||secret\n  secret||\n- after'],
  ['the lines after a status line', '⚠️ before ||secret\nsecret|| after'],
  ['the lines after a step line', '┣ before ||secret\nsecret|| after'],
  ['two table cells', '| before | b | c |\n|---|---|---|\n| after | ||secret | secret|| |'],
  ['two table headings', '| before | ||secret | secret|| |\n|---|---|---|\n| after | b | c |'],
  ['a table row and the lines after it', '| before | b |\n|---|---|\n| after | ||secret |\nsecret||'],
  ['a table cell', '| before | b |\n|---|---|\n| after | ||secret|| |'],
  ['items of one line', '*before ⋅ ||secret ⋅ secret|| ⋅ after*'],
  ['two in a row', 'before ||\n- secret\n|| and ||secret\n# secret|| after'],
])('a spoiler hides %s, and only that', (_name, text) => {
  const seen = shown(html(text))
  expect(seen).not.toContain('secret')
  expect(seen).not.toContain('||')
  expect(seen).toMatch(/before[\s\S]*#[\s\S]*after|before[\s\S]*after[\s\S]*#/)
  expect(html(text)).toContain('secret')
})

test('what a spoiler holds is drawn as its own markdown', () => {
  expect(html('||\n```ts\nsecret\n```\n||')).toMatch(/class="spoiler spoiler-block"[\s\S]*class="codeblock"/)
  expect(html('||a\n- b\n- c||')).toMatch(/spoiler-block[\s\S]*<ul>/)
  // Words stay in their line: no block of their own.
  expect(html('a ||b\nc|| d')).not.toContain('spoiler-block')
})

test('as Discord: the nearest mark closes a spoiler, in code or after a backslash; code or an escape first wins', () => {
  expect(shown(html('||alpha `||` bravo||'))).toBe('~#~` bravo||~')
  expect(shown(html('||alpha \\|| bravo||'))).toBe('~#~ bravo||~')
  expect(shown(html('||alpha\n```\n||\n```\nbravo||'))).not.toContain('alpha')
  expect(shown(html('||alpha\n```\n||\n```\nbravo||'))).toContain('bravo||')
  expect(shown(html('`||x||` and \\||y||'))).toBe('~||x||~ and ||y||~')
  expect(shown(html('```\n||x||\n```'))).toBe('~||x||~')
  // An item or a heading that starts first is read first: its spoiler does not run into the next one.
  expect(shown(html('- ||one\n- two||'))).toBe('~||one~two||~')
})

// Discord's list ends at a line that neither begins with a space nor with a mark of its own; a heading, a small line
// and a quote end with their lines, and bold with its marks. An open || in one is as written, and takes nothing with it.
test.each([
  ['a list item, then a paragraph', '- use a || b\n\nIt is ||secret||'],
  ['a list item, then a line right under it', '- use a || b\nIt is ||secret||'],
  ['a list item, then the next', '- use a || b\n- it is ||secret||'],
  ['a nested item, then the outer list', '- a\n  - use a || b\n- it is ||secret||'],
  ['a line under an item, then the next item', '- a\n  use a || b\n- it is ||secret||'],
  ['a list item, then a heading', '1. use a || b\n# ||secret||'],
  ['a list item, then a quote', '- use a || b\n> it is ||secret||'],
  ['a heading, then a paragraph', '# a || b\nIt is ||secret||'],
  ['small text, then a paragraph', '-# a || b\nIt is ||secret||'],
  ['a quote, then a paragraph', '> a || b\nIt is ||secret||'],
  ['an item in a quote, then the next', '> - a || b\n> - it is ||secret||'],
  ['bold, then a list', '**a || b**\n- it is ||secret||'],
  ['an address, then a list', 'https://example.com/a||b\n- it is ||secret||'],
  ['empty cells in two rows, then a paragraph', '| a | b | c |\n|---|---|---|\n| 1 || 3 |\n| 5 | 6 | 7 |\n\nIt is ||secret||'],
])('an open mark in %s: the real spoiler still hides, in the chat and on one line', (name, text) => {
  expect(shown(html(text))).not.toContain('secret')
  // A table's empty cells are drawn as cells; on one line they are marks, as in Discord.
  if (name.startsWith('empty cells')) return
  expect(shown(html(text))).toContain('||')
  expect(hideSpoilers(text)).not.toContain('secret')
})

test('a hidden table heading stays hidden where a phone repeats it beside each cell', () => {
  const card = html('| Film | ||secret|| | Year |\n|---|---|---|\n| Clue | Bob | 1985 |')
  expect(card).toContain('data-label="Year"')
  expect(card).toContain('data-label="Spoiler"')
  expect(card).not.toContain('data-label="secret"')
})

test('empty table cells are still cells', () => {
  // A row's first cell is its heading.
  const CELL = /<td|<th scope="row"/g
  expect(html('| a | b | c | d |\n|---|---|---|---|\n| 1 || 3 | 4 |').match(CELL)).toHaveLength(4)
  expect(html('| a | b | c |\n|---|---|---|\n|1||3|').match(CELL)).toHaveLength(3)
  expect(html('| a | b | c |\n|---|---|---|\n| 1 || 3 |\n| 5 || 7 |').match(CELL)).toHaveLength(6)
})

test('a text cut inside a spoiler still hides it', () => {
  expect(cutText('ab ||secret words|| c', 9, '…')).toBe('ab ||secr…||')
  expect(cutText('ab ||secret words|| c', 4, '…')).toBe('ab ||s…||')
  expect(cutText('ab ||s|| c', 7, '…')).toBe('ab ||s…||')
  expect(cutText('ab ||s|| cd', 9)).toBe('ab ||s|| ')
  for (let at = 1; at < 22; at++) expect(hideSpoilers(cutText('ab ||secret words|| c', at)), String(at)).not.toContain('s')
  // A pinned message's 600.
  expect(shown(html(`${'word '.repeat(110)}||${'secret '.repeat(40)}||`, 600))).not.toContain('secret')
  // A list line's 200, cut in code inside the spoiler.
  const line = previewText(`||${'secret '.repeat(10)}\`${'secret '.repeat(40)}\` secret||`)
  expect([...line].length).toBeLessThanOrEqual(PREVIEW_MAX + 2)
  expect(hideSpoilers(line)).toBe('Spoiler')
  // The most a plain line reads.
  const long = `${'word '.repeat(3190)}||${'secret '.repeat(40)}||`
  expect(plain(long)).not.toContain('secret')
  expect(plainText(long)).not.toContain('secret')
})

test('long runs of marks stay cheap to draw', () => {
  for (const unit of ['||a\n', 'a ||\n', '||a\n- b\n', '- ||a\n', '`||\n', '|| b\n# c||\n']) {
    const started = performance.now()
    html(unit.repeat(Math.ceil(40_000 / unit.length)))
    expect(performance.now() - started, unit).toBeLessThan(3000)
  }
  // One table row of many marks, and the one-line form of any run: linear, 400 000 characters.
  for (const unit of ['|', '||a|| | ', '> ||a\n', '- ||a\n', '  - ||a\n', '*a ||b ', '**a ||', '_a||', '`a||', '||a\n', 'http']) {
    const long = unit.repeat(Math.ceil(400_000 / unit.length))
    const started = performance.now()
    hideSpoilers(`||${long}`)
    if (unit.startsWith('|')) html(`| a | b |\n|---|---|\n| ${unit.includes('\n') ? '' : long} |`)
    expect(performance.now() - started, unit).toBeLessThan(3000)
  }
})

test('words that are drawn end with a whole word, and close what they opened', () => {
  expect(cutWords('Short.', 20)).toBe('Short.')
  expect(cutWords('The ferry leaves at noon', 13)).toBe('The ferry…')
  expect(cutWords('The ferry leaves at noon', 16)).toBe('The ferry leaves…')
  expect(cutWords('Now:\n- **Lamps:** lit\n- **Several** more', 25)).toBe('Now:\n- **Lamps:** lit…')
  expect(cutWords('Now:\n- **Several pictures in a card** are large', 22)).toBe('Now:\n- **Several…**')
  expect(cutWords('Run:\n```sh\npnpm install\npnpm build\n```', 26)).toBe('Run:\n```sh\npnpm install…\n```')
  expect(cutWords('a'.repeat(40), 20)).toBe(`${'a'.repeat(20)}…`)
  expect(cutWords('The end is ||a secret thing|| here', 20)).toBe(cutText('The end is ||a secret thing|| here', 20, '…'))
})
