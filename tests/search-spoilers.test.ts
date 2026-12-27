// A search result's snippet never shows a spoiler's words: each spoiler reads "Spoiler", by the one
// rule for every place that cannot draw one (src/spoiler-text.ts). A message found by a word that is
// only inside a spoiler still lists, as in Discord's search, with that word neither shown nor marked.
import { expect, test } from 'vitest'
import { parseQuery, snippet } from '../src/search.ts'
import { SPOILER_WORD } from '../src/spoiler-text.ts'

test('a spoiler beside a hit reads Spoiler, and the hit is marked as before', () => {
  expect(snippet('the gate code is ||hunter2|| for tonight', parseQuery('gate'))).toBe('the **gate** code is Spoiler for tonight')
  expect(snippet('||one|| gate ||two\nlines||', parseQuery('gate'))).toBe('Spoiler **gate** Spoiler')
})

test('a word only inside a spoiler: the snippet has the message without it, nothing marked', () => {
  const cut = snippet('the gate code is ||hunter2|| for tonight', parseQuery('hunter2'))!
  expect(cut).toBe('the gate code is Spoiler for tonight')
  expect(cut).not.toContain('**')
  // A message that is all spoiler says so: no snippet would make the app fall back to its text.
  expect(snippet('||hunter2||', parseQuery('hunter2'))).toBe(SPOILER_WORD)
})

test('what stands for a spoiler is never a hit, and code and escaped marks stay as written', () => {
  expect(snippet('||hunter2|| is no spoiler alert', parseQuery('spoil'))).toBe('Spoiler is no **spoiler** alert')
  expect(snippet('`||shown||` gate', parseQuery('shown'))).toBe('||**shown**|| gate')
  expect(snippet('\\|\\|shown\\|\\| gate', parseQuery('shown'))).toBe('\\|\\|**shown**\\|\\| gate')
  expect(snippet('||never closed gate', parseQuery('gate'))).toBe('||never closed **gate**')
})

test('parts are hidden one by one: an open mark in the words closes on nothing in a file name', () => {
  // Joined, "||" in the words and "||" in the name would hide what lies between and show the rest.
  const cut = snippet(['open || gate', 'notes||draft.txt'], parseQuery('gate'))!
  expect(cut).toBe('open || **gate**\nnotes||draft.txt')
  expect(snippet(['the gate', '||embed secret||'], parseQuery('gate'))).toBe('the **gate**\nSpoiler')
})

test('a spoilered file is hidden whole, name and all', () => {
  expect(snippet(['the gate plan', null], parseQuery('gate'))).toBe('the **gate** plan\nSpoiler')
  expect(snippet([null], parseQuery('plan'))).toBe(SPOILER_WORD)
})

test('a result says the words: no sign of small text, a quote, a notice or a table, and an apostrophe typed as a backtick', () => {
  const read = (text: string) => snippet(text, parseQuery('gate'))
  expect(read('-# **Fern:** the gate is open\n> # Beds')).toBe('Fern: the **gate** is open\nBeds')
  expect(read('<callout accent="#f59e0b">\nThe shop`s gate is open.\n</callout>')).toBe("The shop's **gate** is open.")
  expect(read('| Place | Open |\n|---|---|\n| gate | yes |')).toBe('Place | Open · **gate** | yes')
  // In a block of code the same signs are its own.
  expect(read('```sh\n# the gate\n> x\n```')).toBe('sh\n# the **gate**\n> x\n')
})

test('an apostrophe typed as a backtick uncovers no spoiler after it, as in the chat', () => {
  const read = (text: string | string[]) => snippet(text, parseQuery('gate'))
  expect(read('The shop`s gate ||is red|| and `fern`')).toBe("The shop's **gate** Spoiler and fern")
  expect(read('The gate`s ||word\nmore|| `x`')).toBe("The **gate**'s Spoiler x")
  // Real code keeps its bars, and a name at the end of one part still covers the next.
  expect(read('gate `a ||b|| c`')).toBe('**gate** a ||b|| c')
  expect(read(['the gate`s password:', 'fernivy27moss'])).not.toContain('fernivy27moss')
})
