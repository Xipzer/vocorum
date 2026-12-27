// The text of a picked command in the box (web/src/command-text.ts): its options, the room round their chips, and where
// words typed on go. "|" is the caret, "_" the room round a chip and before its value, "." the room between two.
import { expect, test } from 'vitest'
import { AFTER, fromSlash, hasName, intoOptions, isRoom, looseWords, plainText, segmentsOf, spaced, withChip, withTyped, withoutChip, withValue } from '../web/src/command-text.ts'
import type { CommandOption } from '../web/src/api.ts'

const option = (name: string, type = 3, more: Partial<CommandOption> = {}): CommandOption => ({ name, type, description: '', ...more })
const LEFT = '\u2009\u00a0\u00a0', LEAD = '\u00a0\u00a0\u00a0'
const read = (marked: string) => {
  const text = marked.replaceAll(':|_', `:|${LEAD}`).replaceAll(':_', `:${LEAD}`).replaceAll('.', `${AFTER}${LEFT}`).replace(/^(\/\w+)(\|?)_/, `$1$2 ${LEFT}`).replaceAll('_', AFTER)
  return { text: text.replace('|', ''), at: text.includes('|') ? text.indexOf('|') : text.length }
}
const show = ({ text, at }: { text: string; at: number }) => `${text.slice(0, at)}|${text.slice(at)}`.replaceAll(`${AFTER}${LEFT}`, '.').replaceAll(` ${LEFT}`, '_').replaceAll(AFTER, '_').replaceAll(`:${LEAD}`, ':_')
const HEAD = '/check'
/** `keys` typed one after the other at the caret of `was`. */
const type = (was: string, keys: string, options: CommandOption[]) => {
  let now = read(was)
  for (const key of keys) now = withTyped(now.text, { text: now.text.slice(0, now.at) + key + now.text.slice(now.at), at: now.at + 1 }, HEAD, options)
  return show(now)
}
const paste = (was: string, words: string, options: CommandOption[]) => {
  const { text, at } = read(was)
  return show(withTyped(text, { text: text.slice(0, at) + words + text.slice(at), at: at + words.length }, HEAD, options))
}

const ONE = [option('arguments')]
const TWO = [option('model'), option('scope')]
const KINDS = [option('note'), option('title', 3, { required: true }), option('file', 11, { required: true }), option('days', 4), option('quiet', 5)]

test('the first letter after the name is in the option, with the caret behind it', () => {
  expect(type('/check |', 'r', ONE)).toBe('/check_arguments:_r|')
  expect(type('/check |', 'roses and tulips', ONE)).toBe('/check_arguments:_roses and tulips|')
  expect(paste('/check |', 'roses and tulips', ONE)).toBe('/check_arguments:_roses and tulips|')
  expect(type('/check|', 'r', ONE), 'right behind the name too').toBe('/check_arguments:_r|')
})

test('the name has to be there whole', () => {
  const all = (was: string, text: string) => show(withTyped(read(was).text, { text, at: text.length }, HEAD, ONE))
  expect(all('/check |', '/checkout water'), 'another command put over it').toBe('/checkout water|')
  expect(all('/check |', '/check water')).toBe('/check_arguments:_water|')
  expect(show(withTyped('/check ', { text: '/checkout water', at: 15 }, HEAD, ONE, false)), 'also while it runs').toBe('/checkout water|')
  expect(segmentsOf('/checkout arguments: water', HEAD, ONE)).toEqual([])
  expect([hasName('/check', HEAD), hasName('/check x', HEAD), hasName('/checks', HEAD), hasName('/che', HEAD)]).toEqual([true, true, false, false])
})

test('spaces and line ends before the "/" mean nothing', () => {
  expect(['/check', ' /check x', '\n \n/check', 'a /check', '  ', ''].map(fromSlash)).toEqual(['/check', '/check x', '/check', undefined, undefined, undefined])
  const typed = (text: string, at: number) => show(withTyped('/check ', { text, at }, HEAD, ONE))
  expect(typed('\n /check water', 14)).toBe('/check_arguments:_water|')
  expect(typed(' /check ', 1), 'nor does one typed before a picked command').toBe('|/check ')
})

test('the required option is first, then the command’s order, never a file', () => {
  expect(type('/check |', 'x', KINDS)).toBe('/check_title:_x|')
  expect(type('/check_title:_x_|', 'y', KINDS)).toBe('/check_title:_x.note:_y|')
  expect(type('/check_title:_x.note:_y_|', '7', KINDS)).toBe('/check_title:_x.note:_y.days:_7|')
  expect(type('/check |', 'x', [option('file', 11, { required: true })]), 'only a file is left').toBe('/check x|')
})

test('a name typed by hand still works, and does not double', () => {
  expect(type('/check |', 'sc', TWO), 'the beginning of a name waits').toBe('/check sc|')
  expect(type('/check |', 'sca', TWO), 'it is no name').toBe('/check_model:_sca|')
  expect(type('/check |', 'scope ', TWO), 'nor is it with a space').toBe('/check_model:_scope |')
  expect(type('/check |', 'scope: all', TWO)).toBe('/check_scope:_all|')
  expect(type('/check |', 'arguments: roses', ONE)).toBe('/check_arguments:_roses|')
  expect(paste('/check |', 'arguments: roses', ONE)).toBe('/check_arguments:_roses|')
  expect(paste('/check |', 'scope: all model: one', TWO)).toBe('/check_scope:_all.model:_one|')
  expect(type('/check |', 'fi', [option('note'), option('file', 11)]), 'a file’s name is one too').toBe('/check fi|')
})

test('a number and yes or no end with their word', () => {
  const options = [option('days', 4), option('quiet', 5), option('note')]
  expect(type('/check_days:_|', '7 yes water the roses', options)).toBe('/check_days:_7.quiet:_yes.note:_water the roses|')
  expect(type('/check_days:_|', '7 more', [option('days', 4)]), 'with no option left the words stand after it').toBe('/check_days:_7_more|')
  expect(type('/check_days:_|', 'seven more', [option('days', 4)]), 'no number: it is said when it runs').toBe('/check_days:_seven more|')
  expect(type('/check_days:_|', '7 more', [option('days', 4, { choices: [{ name: '7 days', value: 7 }] })]), 'a choice can have more words').toBe('/check_days:_7 more|')
})

test('words with no option to go to stay, and are told apart from the options’', () => {
  expect(type('/check |', 'water the roses', [])).toBe('/check water the roses|')
  const one = type('/check_arguments:_roses_|', 'and more', ONE)
  expect(one).toBe('/check_arguments:_roses_and more|')
  const { text } = read(one)
  expect(segmentsOf(text, HEAD, ONE).map((s) => s.value)).toEqual(['roses'])
  expect(looseWords(text, HEAD, ONE)).toBe('and more')
  expect(looseWords(read('/check a_model:_b_c').text, HEAD, TWO)).toBe('a c')
  const { text: was } = read('/check_arguments:_roses_'), at = was.length - 1
  expect(show(withTyped(was, { text: `${was.slice(0, at)}x${was.slice(at)}`, at: at + 1 }, HEAD, ONE)), 'typed in the room after a chip').toBe('/check_arguments:_roses_x|')
  expect(looseWords('/check water ', HEAD, []), 'he is still typing').toBe('water ')
  expect(looseWords('/check ', HEAD, [])).toBe('')
})

test('what is typed while it runs is in no option', () => {
  expect(show(withTyped('/check ', { text: '/check x', at: 8 }, HEAD, ONE, false))).toBe('/check x|')
  expect(show(withTyped('/check', { text: '/checkx', at: 7 }, HEAD, ONE, false)), 'nor in the name').toBe('/check x|')
})

test('as it runs, what waited for a name goes into its option', () => {
  expect(show(intoOptions(read('/check sc|'), HEAD, TWO, false))).toBe('/check_model:_sc|')
  expect(show(intoOptions(read('/check a_model:_b_|'), HEAD, TWO, false))).toBe('/check_scope:_a.model:_b_|')
})

test('a chip’s name is not edited: typed there it is its value, before it before the chip', () => {
  expect(type('/check_argu|ments:_roses', 'x', ONE)).toBe('/check_arguments:_x|roses')
  expect(type('/check_arguments:|_roses', 'x', ONE)).toBe('/check_arguments:_x|roses')
  expect(type('/check_|arguments:_roses', 'x', ONE)).toBe('/check x|_arguments:_roses')
  expect(type('/check_|model:_one', 'x', TWO)).toBe('/check_scope:_x|.model:_one')
  expect(type('/check_|model:_one', 'sc', [...TWO, option('title')]), 'the beginning of a name waits there too').toBe('/check sc|_model:_one')
})

test('each chip has its room, however it came there, and the caret stays at its letter', () => {
  expect(show(spaced(read('/check model: one scope: a|ll'), HEAD, TWO))).toBe('/check_model:_one.scope:_a|ll')
  expect(show(spaced(read('/check model: scope: |'), HEAD, TWO))).toBe('/check_model:_.scope:_|')
  for (const same of ['/check |', '/check_model:_one.scope:_a|ll', '/check a_model:_o|ne_b c', '/check_model:_.scope:_|']) expect(show(spaced(read(same), HEAD, TWO)), same).toBe(same)
  const chip = (marked: string, i: number) => { const text = withChip(read(marked).text, TWO[i]!, HEAD, TWO); return show({ text, at: text.length }) }
  expect(chip('/check ', 0)).toBe('/check_model:_|')
  expect(chip('/check_model:_one_', 1)).toBe('/check_model:_one.scope:_|')
  expect(chip('/check_model:_', 1)).toBe('/check_model:_.scope:_|')
  expect(chip('/check sc', 1), 'what was typed of its name is that name').toBe('/check_scope:_|')
  const value = (marked: string, i: number) => { const { text } = read(marked), next = withValue(text, segmentsOf(text, HEAD, TWO)[i]!, 'one'); return show({ text: next, at: next.length }) }
  expect(value('/check_model:_', 0), 'what is picked is whole: its chip ends').toBe('/check_model:_one_|')
  expect(value('/check_model:_on_', 0)).toBe('/check_model:_one_|')
  expect(value('/check_model:_.scope:_all', 0)).toBe('/check_model:_one.scope:_all|')
  expect(plainText(read('/check_model:_one.scope:_all').text)).toBe('/check model: one scope: all')
  expect(plainText('/check a:   b'), 'spaces he typed are his').toBe('/check a:   b')
  expect(['/check_|model:_', '/check_model:_one_|', '/check_model:_one.|scope:_', '/check_model:_one_ |', '/check a|'].map((marked) => {
    const { text, at } = read(marked), chip = segmentsOf(text, HEAD, TWO).filter((s) => s.after <= at).at(-1)
    return isRoom(text.slice(chip ? chip.end : HEAD.length, at))
  }), 'a space he typed after the room is his').toEqual([true, true, true, false, false])
})

test('a chip taken away leaves the caret in no option', () => {
  const without = (marked: string, i: number) => { const { text } = read(marked); return show(withoutChip(text, segmentsOf(text, HEAD, TWO)[i]!, HEAD, TWO)) }
  expect(without('/check_model:_', 0)).toBe('/check |')
  expect(without('/check_model:_one.scope:_', 1)).toBe('/check_model:_one_|')
  expect(without('/check_model:_.scope:_all', 0)).toBe('/check_|scope:_all')
  expect(without('/check_model:_one.scope:__and more', 1)).toBe('/check_model:_one_|and more')
})
