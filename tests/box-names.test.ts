// The names in a message box (web/src/box-names.ts): a name never comes to mean somebody else, and what cannot go out
// as it came in stays an id. The real functions; the people, roles and channels are made up.
import { beforeEach, expect, test, vi } from 'vitest'
import type { HubState } from '../web/src/api.ts'
import { boxWords, editNames, sentWords, tidyNames } from '../web/src/box-names.ts'
import { bindInput, draftOf } from '../web/src/input-owner.ts'
import { store } from '../web/src/store.ts'

const A = '12', B = '13'
const show = (users: Record<string, string>, roles: Record<string, string> = {}) => {
  const state = { input_guild_id: A, bot: { id: '20' }, me: { id: '31', username: 'reader' }, guild: { id: A }, guilds: [{ id: A }, { id: B }], threads: [],
    users: Object.entries(users).map(([id, global_name]) => ({ id, username: `user${id}`, global_name })),
    channels: [{ id: '71', guild_id: A, type: 0, name: 'general' }, { id: '72', guild_id: B, type: 0, name: 'general' }],
    roles: { [A]: Object.entries(roles).map(([id, name]) => ({ id, name, color: 0 })) } } as unknown as HubState
  bindInput(state)
  store.data.state = state as typeof store.data.state
}
beforeEach(() => {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  vi.stubGlobal('localStorage', new StorageCopy())
  show({ 1: 'Sam', 2: 'Sam', 3: 'Alex' })
})
const others = (from: number) => {
  show({ 1: 'Sam', 2: 'Sam', ...Object.fromEntries(Array.from({ length: 220 }, (_, i) => [String(from + i), `Other ${from + i}`])) })
  for (let i = 0; i < 220; i++) boxWords(`<@${from + i}>`, A)
}

test('a name in a draft means who was picked, whoever is picked after it; a name nothing waits with is let go of', () => {
  localStorage.setItem(draftOf('71'), `${boxWords('<@1>', A)} hello`)
  others(1000)
  expect(boxWords('<@2>', A)).toBe('@Sam (2)')
  expect(sentWords('@Sam hello', A)).toBe('<@1> hello')
  // A message on its way holds it too.
  localStorage.removeItem(draftOf('71'))
  localStorage.setItem('outbox:send:5', JSON.stringify({ content: '<@1> hello', typed: '@Sam hello' }))
  others(2000)
  expect(sentWords('@Sam hello', A)).toBe('<@1> hello')
  localStorage.removeItem('outbox:send:5')
  others(3000)
  expect(sentWords('@Sam hello', A)).toBe('@Sam hello')
  expect(boxWords('<@2>', A)).toBe('@Sam')
})

test('one that is picked again and again stays', () => {
  boxWords('<@1>', A)
  for (let i = 0; i < 3; i++) { others(1000 * (i + 1)); boxWords('<@1>', A) }
  others(9000)
  boxWords('<@1>', A)
  expect(sentWords('ask @Sam', A)).toBe('ask <@1>')
})

test('each server has its own names', () => {
  expect(boxWords('<#71>', A)).toBe('#general')
  expect(sentWords('see #general', B)).toBe('see #general')
  expect(boxWords('<#72>', B)).toBe('#general')
  expect([sentWords('see #general', A), sentWords('see #general', B)]).toEqual(['see <#71>', 'see <#72>'])
})

test('a name its owner has no more is nobody\'s, unless a draft waits with it', () => {
  boxWords('<@1>', A)
  localStorage.setItem(draftOf('71'), '@Sam hello')
  show({ 1: 'Alex', 2: 'Sam' })
  tidyNames(A)
  expect(sentWords('@Sam hello', A)).toBe('<@1> hello')
  expect(boxWords('<@2>', A)).toBe('@Sam (2)')
  localStorage.removeItem(draftOf('71'))
  tidyNames(A)
  expect(sentWords('@Sam hello', A)).toBe('@Sam hello')
  expect(boxWords('<@2>', A)).toBe('@Sam')
})

test.each(['<@1>s', '<@1>你好', '<@1><@1>', 'x<@1>', '_<@1>_', '<#71>-x', '<@1> (2)', '<@1> and <@2>s', '`<@1>` <@1>', '\\<@1> <@1>', '```\n<@1>\n``` <@&9>', '<@1>, <@3>: <#71>.', '<@99> <@1>'])('%s goes out as it came in', (text) => {
  boxWords('<@1> <@2>', A)
  expect(sentWords(boxWords(text, A), A)).toBe(text)
  const { shown, ids } = editNames(text)
  expect(ids(shown)).toBe(text)
})
test('and is by name wherever that can be', () => {
  expect(boxWords('<@1><@3>, <@3>s and <@3>', A)).toBe('@Sam<@3>, <@3>s and @Alex')
  // Between the letters that stand in the box already.
  expect([boxWords('<@1> ', A, 'o', 'n'), boxWords('<@1>', A, ' ', 'n'), boxWords('<@1>', A, '`', '`'), boxWords('<@1>', A, ' ', ',')]).toEqual(['<@1> ', '<@1>', '<@1>', '@Sam'])
})

test('where a script puts no space between words a name may touch them', () => {
  show({ 1: 'Sam', 2: '小明', 3: '小明天', 4: 'สมชาย', 5: 'राम', 6: '민수', 7: 'أحمد', 8: 'דני' })
  for (const [text, shown] of [['<@1>你好', '@Sam你好'], ['看<#71>的报告', '看#general的报告'], ['问<@2>，还有<@2>吗', '问@小明，还有@小明吗'], ['ถาม<@4>หน่อย', 'ถาม@สมชายหน่อย'], ['<@5>ी', '<@5>ी'],
    // A Korean ending stands at the name, and an Arabic or Hebrew "and" or "to" before it.
    ['<@6>님, <@1>이', '@민수님, @Sam이'], ['شكرا و<@7>', 'شكرا و@أحمد'], ['ל<@8>', 'ל@דני'], ['и<@1>', 'и@Sam'], ['<@7>ي', '<@7>ي'], ['é<@1>', 'é<@1>'], ['<@1>é', '<@1>é']] as const) {
    expect(boxWords(text, A)).toBe(shown)
    expect(sentWords(shown, A)).toBe(text)
  }
  // Two names that would read as one stay who they are.
  boxWords('<@3>', A)
  expect(sentWords(boxWords('<@2>天', A), A)).toBe('<@2>天')
})

test('nobody\'s name takes the place of @everyone, @here or @silent', () => {
  show({ 1: 'everyone', 2: 'Silent', 3: 'here' }, { 4: 'Here', 5: 'Crew' })
  expect(boxWords('<@1> <@2> <@3> <@&4> <@&5>', A)).toBe('<@1> <@2> <@3> <@&4> @Crew')
  expect(sentWords('@silent hi @everyone and @Crew', A)).toBe('@silent hi @everyone and <@&5>')
})
