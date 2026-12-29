// Each search finds what people type: other words, half words, typed wrong, the words the other way round (finds-it.ts).
import fs from 'node:fs'
import { expect, test } from 'vitest'
import { found, look, narrowed, sieve } from '../src/finder.ts'
import { searchTopics } from '../src/help/topics.ts'
import { matchCommands } from '../web/src/command-match.ts'
import { emojiCalled, suggestEmoji } from '../web/src/emoji-suggest.ts'
import type { EmojiData } from '../web/src/emoji-data.ts'
import { modelCalled } from '../web/src/models.ts'
import { APP_SECTIONS, pageCalled, rowCalled, SERVER_SECTIONS, USER_SECTIONS } from '../web/src/settings-words.ts'
import { BOT, CALLED, COMMANDS, EMOJI, HELP, MODEL, MODELS, NAMES, NOT_THERE, SERVER_SETTINGS, SETTINGS } from './finds-it.ts'

const bare = (emoji: string) => emoji.replaceAll('\uFE0F', '')
/** What is typed and not among the first three. */
const lost = (list: Record<string, string>, find: (typed: string) => string[]) =>
  Object.entries(list).filter(([typed, want]) => !find(typed).slice(0, 3).map(bare).includes(bare(want))).map(([typed]) => `${typed}: ${find(typed).slice(0, 3).join(', ') || 'nothing'}`)
const pages = (list: Record<string, [string, string?]>) => Object.fromEntries(Object.entries(list).map(([typed, [page]]) => [typed, page]))
const { groups, short } = JSON.parse(fs.readFileSync(new URL('../web/src/emoji.json', import.meta.url), 'utf8')) as EmojiData
const emoji = groups.flatMap((g) => g.emoji.map(([one, name]) => [one, name, short[one]] as const))
const own = [...fs.readFileSync(new URL('../web/src/vocorum-commands.tsx', import.meta.url), 'utf8').matchAll(/define\(\{\s*name: '([\w-]+)',[^}]*?description: '([^']*)'/g)].map((m) => ({ name: m[1]!, description: m[2]! }))

const owners = USER_SECTIONS.map((s) => (s.id === 'privacy' ? { ...s, keywords: `${s.keywords} link previews how you use the app` } : s))
const mine = [...owners, ...APP_SECTIONS, { id: 'help', label: 'Help' }, { id: 'signout', label: 'Log Out', keywords: 'sign out' }]
const settings = (typed: string) => found(mine, typed, pageCalled).map((s) => s.label)

test('Settings: the page, and the setting on it', () => {
  expect(lost(pages(SETTINGS), settings)).toEqual([])
  expect(lost(pages(SERVER_SETTINGS), (typed) => found(SERVER_SECTIONS, typed, pageCalled).map((s) => s.label))).toEqual([])
  const every = [...mine, ...SERVER_SECTIONS]
  const missed = Object.entries({ ...SETTINGS, ...SERVER_SETTINGS }).filter(([typed, [page, row]]) => row && !found([row], typed, (one) => rowCalled(every.find((s) => s.label === page)!.id, one)).length)
  expect(missed.map(([typed]) => typed)).toEqual([])
})
test('Help', () => {
  expect(lost(HELP, (typed) => (searchTopics(typed).length ? searchTopics(typed) : searchTopics(typed, undefined, true)).map((t) => t.id))).toEqual([])
})
test('commands', () => {
  expect(lost(COMMANDS, (typed) => matchCommands([...own, ...BOT], typed).map((c) => c.name))).toEqual([])
})
test('emoji, in the picker and as it is typed', () => {
  expect(lost(EMOJI, (typed) => found(emoji, typed, ([one, name, others]) => emojiCalled(name, others, one)).map(([one]) => one))).toEqual([])
  const typed = Object.fromEntries(Object.entries(EMOJI).filter(([word]) => /^[\w+-]{2,}$/.test(word)))
  expect(lost(typed, (word) => suggestEmoji(word, [], emoji, [], (one) => one).map((e) => e.emoji))).toEqual([])
})
test('names of chats, people and folders', () => {
  const called = (name: string) => ({ names: [name] })
  expect(lost(CALLED, (typed) => found(NAMES, typed, called))).toEqual([])
  expect(lost(CALLED, (typed) => narrowed(NAMES, typed, called))).toEqual([])
})
test('models', () => {
  const makers: Record<string, string> = { openai: 'OpenAI', xai: 'xAI', deepseek: 'DeepSeek', google: 'Google', anthropic: 'Anthropic' }
  const list = MODELS.map((value) => { const [provider, id] = value.split('/') as [string, string]; return { value, provider, id, maker: makers[provider]!, name: id.replace(/-(\d)-(\d)/, ' $1.$2').replace(/-/g, ' ') } })
  expect(lost(MODEL, (typed) => found(list, typed, modelCalled).map((m) => m.value))).toEqual([])
})

test('nothing is found where there is no such thing, and a guess only where nothing fits', () => {
  for (const typed of NOT_THERE) {
    expect(settings(typed), typed).toEqual([])
    expect(found(NAMES, typed, (name) => ({ names: [name] })), typed).toEqual([])
  }
  const names = (one: string) => ({ names: [one] })
  expect(look(['Harbour', 'Harbor'], 'harbour', names)).toEqual({ hits: ['Harbour'], guess: false })
  expect(look(['Harbour', 'Lamps'], 'habrour', names)).toEqual({ hits: ['Harbour'], guess: true })
  // Too short to be typed wrong, and a word more that is nowhere.
  expect(found(['Lamp'], 'lap', names)).toEqual([])
  expect(found(['Harbour plan'], 'harbour tomatoes', names)).toEqual([])
})
test('the best first: called so, begins so, a word of it, inside, and only then another word for it', () => {
  const list = ['Old release', 'Prereleases', 'Release notes', 'Release'].map((name) => ({ names: [name] }))
  expect(found([{ names: ['Ship it'], also: 'release' }, ...list], 'release', (one) => one).map((one) => one.names[0])).toEqual(['Release', 'Release notes', 'Old release', 'Prereleases', 'Ship it'])
  expect(found([{ names: ['Ship it'], also: 'release' }], 'release', (one) => one)).toHaveLength(1)
})
test('a number is that number, and a place counts with a word of the name', () => {
  const names = (one: string) => ({ names: [one] })
  expect(found(['1250', '12.5', '112.5'], '12.5', names)).toEqual(['12.5', '112.5'])
  expect(found(['API v2.1'], 'v21', names)).toEqual(['API v2.1'])
  const places = [{ names: ['general'], beside: 'Harbour' }, { names: ['lamps'], beside: 'Harbour' }]
  expect(found(places, 'general harbour', (one) => one)).toEqual([places[0]])
  expect(found(places, 'harbour', (one) => one)).toEqual([])
})
test('several lists under one field: one that fits in any of them, and nobody is guessed in the others', () => {
  const fits = sieve('harbour', [{ names: ['Harbour'] }, { names: ['Harbuor'] }])
  expect([fits({ names: ['Harbour'] }), fits({ names: ['Harbuor'] })]).toEqual([true, false])
})
test('a long list is looked through between two letters', () => {
  const list = Array.from({ length: 5000 }, (_, i) => `Harbour ${['plan', 'lamps', 'crane', 'budget'][i % 4]} ${i} for the pier`), names = (one: string) => ({ names: [one] })
  found(list, 'warm', names)
  const from = performance.now()
  for (const typed of ['harbour lamps', 'lamsp', 'pier crane', 'qwertz']) found(list, typed, names)
  expect((performance.now() - from) / 4).toBeLessThan(150)
})
