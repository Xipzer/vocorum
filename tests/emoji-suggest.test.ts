// The order of what ":wo" offers in the message box.
import { expect, test } from 'vitest'
import fs from 'node:fs'
import type { EmojiData } from '../web/src/emoji-data.ts'
import { closedEmoji, suggestEmoji } from '../web/src/emoji-suggest.ts'

const { groups: EMOJI_GROUPS, short: SHORT_NAMES } = JSON.parse(fs.readFileSync(new URL('../web/src/emoji.json', import.meta.url), 'utf8')) as EmojiData
const server = [{ emoji: '<:wow:9001>', name: 'wow' }, { emoji: '<a:bow_wow:9002>', name: 'bow_wow' }]
const standard = [['🐺', 'wolf'], ['🌍', 'globe showing world'], ['👩', 'woman'], ['❤️', 'red heart'], ['🪵', 'wood']] as const
const ask = (q: string, used: string[] = [], toned = (e: string) => e) => suggestEmoji(q, server, standard, used, toned).map((e) => e.name)

test('the server\'s own first, then names that begin with it, then names that hold it', () => {
  expect(ask('wo')).toEqual(['wow', 'bow_wow', 'wolf', 'woman', 'wood', 'globe_showing_world'])
})
test('the ones used before lead, newest first, whatever tone or form they were used in', () => {
  expect(ask('wo', ['👩🏽', '🔥', '🌍', '<a:bow_wow:9002>'])).toEqual(['woman', 'globe_showing_world', 'bow_wow', 'wow', 'wolf', 'wood'])
  expect(ask('red', ['❤'])).toEqual(['red_heart'])
})
test('a person takes the chosen tone', () => {
  expect(suggestEmoji('woman', server, standard, [], (e) => (e === '👩' ? '👩🏽' : e))[0]).toMatchObject({ emoji: '👩🏽', name: 'woman' })
})

const named = EMOJI_GROUPS.flatMap((g) => g.emoji.map(([emoji, name]) => [emoji, name, SHORT_NAMES[emoji]] as const))
const first = (q: string) => suggestEmoji(q, [], named, [], (e) => e)[0]
test('the names typed from Discord find their emoji, and are the names shown', () => {
  for (const [q, emoji] of Object.entries({ tada: '🎉', joy: '😂', heart: '❤️', thumbsup: '👍', '+1': '👍', '-1': '👎', fire: '🔥', rofl: '🤣', sob: '😭', pray: '🙏', dog: '🐶', white_check: '✅', shrug: '🤷', '100': '💯' })) expect(first(q)?.emoji, q).toBe(emoji)
  expect(first('tad')).toMatchObject({ emoji: '🎉', name: 'tada' })
  expect(first('hea')?.name).toMatch(/^heart/)
})
test('every short name is one the pictures hold, and no two emoji share one', () => {
  const all = Object.entries(SHORT_NAMES), known = new Set(named.map(([e]) => e))
  expect(all.filter(([e]) => !known.has(e))).toEqual([])
  const names = all.flatMap(([, n]) => n.split(' '))
  expect(names.filter((n, i) => names.indexOf(n) !== i || !/^[\w+-]+$/.test(n))).toEqual([])
})
test('a name closed with its colon is the emoji, but not in code, not in a time, and not the server\'s own', () => {
  const closed = (text: string, server: string[] = []) => closedEmoji(text, text.length, server.map((name) => ({ name })), named)
  expect(closed('Done :tada:')).toEqual({ emoji: '🎉', start: 5 })
  expect(closed(':x:')).toEqual({ emoji: '❌', start: 0 })
  // No space before it where the script has none.
  expect(closed('好的:tada:')).toEqual({ emoji: '🎉', start: 2 })
  expect(closed('at 12:30:')).toBeNull()
  expect(closed('no :such_thing:')).toBeNull()
  expect(closed('run `a :key:')).toBeNull()
  expect(closed('```\nname :key:')).toBeNull()
  expect(closed('```\ncode\n```\nthe :key:')).toMatchObject({ emoji: '🔑' })
  expect(closed('Done :tada:', ['tada'])).toBeNull()
})
