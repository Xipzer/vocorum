import { expect, test } from 'vitest'
import { bestMatches, namedIn, type Candidate } from '../src/thread-find.ts'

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
