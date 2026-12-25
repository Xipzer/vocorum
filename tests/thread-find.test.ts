import { expect, test } from 'vitest'
import { bestMatches, namedIn, searched, type Candidate } from '../src/thread-find.ts'

const threads = (...names: Array<string | [string, Partial<Candidate>]>): Candidate[] =>
  names.map((n, i) => ({ id: String(i + 1), before: [], beside: [], archived: false, ...(typeof n === 'string' ? { name: n } : { name: n[0], ...n[1] }) }))
const found = (text: string, list: Candidate[]) => bestMatches(text, list).filter((m) => m.sure).map((m) => list.find((c) => c.id === m.id)!.name)

test('a thread is found as somebody says it', () => {
  const list = threads('Shop Login Page', 'Shop Graphics Orders', 'Billing Backend Manager', 'WebSocket Reviewer', 'Café Menü')
  expect(found('the login page thread', list)).toEqual(['Shop Login Page'])
  expect(found('go talk to the log in page guy', list)).toEqual(['Shop Login Page'])
  expect(found('billing backned manager', list)).toEqual(['Billing Backend Manager'])
  expect(found('web socket reviewer', list)).toEqual(['WebSocket Reviewer'])
  expect(found('cafe menu', list)).toEqual(['Café Menü'])
  expect(found('the holiday planner', list)).toEqual([])
  expect(found('', list)).toEqual([])
  expect(found('the thread', list)).toEqual([])
})

test('two that fit as well are both meant, unless he said which', () => {
  const list = threads(['Login Page', { beside: ['shop', 'laptop'] }], ['Login Page', { beside: ['docs', 'desk'] }], 'Login Reviewer')
  expect(bestMatches('login page', list).filter((m) => m.sure).map((m) => m.id).sort()).toEqual(['1', '2'])
  expect(bestMatches('login page on the laptop', list).filter((m) => m.sure).map((m) => m.id)).toEqual(['1'])
  // A project's name alone names no thread of it.
  expect(found('shop', list)).toEqual([])
})

test('a voice note writes numbers out', () => {
  const list = threads('Shop UI Feedback302', 'Second Reviewer (Astra 6.3)', 'Holiday plans for 2026', 'Two Factor Login', 'Phase 2', 'Phase 3')
  for (const said of ['the shop UI feedback three hundred and two thread', 'feedback three oh two', 'shop ui feedback 302']) expect(found(said, list)).toEqual(['Shop UI Feedback302'])
  expect(found('the second reviewer, astra six point three', list)).toEqual(['Second Reviewer (Astra 6.3)'])
  expect(found('holiday plans for twenty twenty six', list)).toEqual(['Holiday plans for 2026'])
  expect(found('two factor login', list)).toEqual(['Two Factor Login'])
  expect(found('phase two', list)).toEqual(['Phase 2'])
})

test('the whole name is that one, and not the longer one beside it', () => {
  const list = threads('Shop Reviewer', 'Shop Second Reviewer', 'Shop Chat Touch', 'Shop chat and touch')
  expect(found('the shop reviewer thread', list)).toEqual(['Shop Reviewer'])
  expect(found('the shop chat touch thread', list)).toEqual(['Shop Chat Touch'])
  expect(found('the shop chat and touch thread', list)).toEqual(['Shop chat and touch'])
  expect(found('the reviewer', list).length).toBe(2)
  expect(found('chat touch', list)).toEqual(['Shop Chat Touch'])
  expect(found('the pages and look thread', threads('Shop pages and look', 'Shop Feature Pages', 'Garden Page Lead'))).toEqual(['Shop pages and look'])
})

test('a name it had is found too, and an open thread before a closed one', () => {
  expect(found('fix the deploy', threads(['Deploy Fixer', { before: ['fix the deploy script'] }], 'Something Else'))).toEqual(['Deploy Fixer'])
  expect(bestMatches('login page', threads(['Login Page', { archived: true }], 'Login Page'))[0]!.id).toBe('2')
})

test('a name in a text is the whole name, and more than one word', () => {
  expect(namedIn('go and talk to Shop: Login-Page, please', 'Shop Login Page')).toBe(true)
  expect(namedIn('the login page is broken', 'Shop Login Page')).toBe(false)
  expect(namedIn('login is broken', 'Login')).toBe(false)
  expect(namedIn('a bc d', 'a b')).toBe(false)
  expect(namedIn('anything', '')).toBe(false)
})

test('without a name in it: by the work, with more for the own project and for what is alive', () => {
  const now = Date.now(), week = now - 7 * 86_400_000
  const list = threads(['Blue Monday', { last: now }], ['Green Friday', { last: now }], ['Page Turner', { last: week }])
  const matches = (text: string, counts: Array<Record<string, number>>, among = list) =>
    bestMatches(text, among, { said: searched(text).map((one, i) => ({ ...one, in: new Map(Object.entries(counts[i] ?? {})) })), sizes: new Map([['1', 50], ['2', 50], ['3', 50]]), now }).filter((m) => m.sure).map((m) => among.find((c) => c.id === m.id)!.name)
  expect(searched('the one who did the login pages').map((one) => one.match)).toEqual(['"login"*', '"page"*', 'NEAR("login" "pages", 6)'])
  expect(matches('who did the login page', [{ 1: 20, 2: 1 }, { 1: 20, 2: 1 }, { 1: 12 }])).toEqual(['Blue Monday'])
  expect(matches('who did the login page', [{ 1: 1 }, { 1: 1 }, { 1: 1 }])).toEqual([])
  // As much in both: he says which.
  expect(matches('who did the login page', [{ 1: 20, 2: 20 }, { 1: 20, 2: 20 }, {}])).toEqual(['Green Friday', 'Blue Monday'])
  // A whole name stays the name, whoever else speaks of it.
  expect(matches('the green friday thread', [{ 1: 40 }, { 1: 40 }, { 1: 40 }])).toEqual(['Green Friday'])
})

test('a thread that only asked another one is not that other one', () => {
  const list = threads(['ask the bench thread which colour the bench has', { home: true, last: Date.now() }], ['um go ask whoever does the bench how long it is', { home: true, last: Date.now() }], ['You look after the garden bench', { last: Date.now() }])
  const said = [{ match: 'bench', weight: 1, in: new Map([['1', 5], ['2', 5], ['3', 6]]) }]
  expect(bestMatches('bench guy', list, { said }).filter((m) => m.sure).map((m) => m.id)[0]).toBe('3')
  // Nor when its agent has given it a name since.
  const named = list.map((c) => (c.id === '1' ? { ...c, name: 'Bench Colour', before: [c.name] } : c))
  expect(bestMatches('bench guy', named, { said }).filter((m) => m.sure).map((m) => m.id)[0]).toBe('3')
  expect(found('ask the bench thread which colour the bench has', list)).toEqual(['ask the bench thread which colour the bench has'])
})
