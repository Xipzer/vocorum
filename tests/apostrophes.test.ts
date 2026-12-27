// A backtick written for an apostrophe is one again wherever a message is read, and code stays code.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { apostrophes } from '../src/apostrophes.ts'
import { DOTS } from '../src/hidden-words.ts'
import { Markdown } from '../web/src/markdown.tsx'
import { plain } from '../web/src/text.ts'

const draw = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, ctx: { userName: () => null, channelName: () => null } }))

test('the words after it are no code, and what is code stays it', () => {
  expect(apostrophes('Wait for the bakery`s word. Look at `165b2433e`; if it`s off, sign `7dd4e6bec` again.')).toBe("Wait for the bakery's word. Look at `165b2433e`; if it's off, sign `7dd4e6bec` again.")
  expect(apostrophes('We don`t, they`re, I`ll, you`ve, he`d, I`m. **Bakery`s**')).toBe("We don't, they're, I'll, you've, he'd, I'm. **Bakery's**")
  expect(apostrophes('the shops` pages and `code`, the shops`\nlast')).toBe("the shops' pages and `code`, the shops'\nlast")
  expect(apostrophes('R12`s rule and `code`')).toBe("R12's rule and `code`")
  for (const same of ['`a` `b`s', 'use `git add`s way', 'x`y`z', 'the ``shop`s`` page', '```\nshop`s\n```', '> ```\n> shop`s\n> ```', 'plain words'])
    expect(apostrophes(same), same).toBe(same)
  expect(apostrophes('```\nshop`s\n```\nthe shop`s')).toBe("```\nshop`s\n```\nthe shop's")
  expect(apostrophes('an open `one\n\nthe shop`s `x`')).toBe("an open `one\n\nthe shop's `x`")
})

test('in the chat, on one line and in a list it reads as an apostrophe', () => {
  const said = 'The page is the garden`s own; nine are ours (`pages/a`), and the shop`s come next.'
  expect(draw(said)).toContain('garden&#x27;s own; nine are ours (<code>pages/<wbr/>a</code>), and the shop&#x27;s come next.')
  expect(draw(`-# » **CLI:** ${said}`).match(/<code/g)).toHaveLength(1)
  expect(draw(`- ${said}\n\n| Page | Whose |\n|---|---|\n| one | the shop\`s |`)).not.toContain('`')
  expect(plain(said)).toBe("The page is the garden's own; nine are ours (pages/a), and the shop's come next.")
})

test('a secret is covered by what was written, before a mark is read as an apostrophe', () => {
  for (const read of [draw, plain]) {
    const text = read('password: \'it`s hunter2-Kx91mQpz')
    expect(text).toContain(DOTS)
    expect(text).not.toContain('hunter2')
  }
})

test('two hundred thousand letters cost next to nothing', () => {
  const long = 'the shop`s page and `code` '.repeat(8000), begun = performance.now()
  expect(apostrophes(long)).not.toContain('shop`')
  apostrophes('`'.repeat(100_000)); apostrophes('a`'.repeat(50_000)); apostrophes('s` ``'.repeat(30_000))
  expect(performance.now() - begun).toBeLessThan(1500)
})
