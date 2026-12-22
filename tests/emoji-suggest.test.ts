// The order of what ":wo" offers in the message box.
import { expect, test } from 'vitest'
import { suggestEmoji } from '../web/src/emoji-suggest.ts'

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
