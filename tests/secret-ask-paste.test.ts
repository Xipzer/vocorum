// What a paste into the card on which an agent asks for keys makes of its rows (web/src/secret-ask.ts).
import { expect, test } from 'vitest'
import { askedAgain, askForms, broughtOver, freshForm, linesIn, nameOf, pasted, type AskRow } from '../web/src/secret-ask.ts'

const rows = (...values: string[]): AskRow[] => ['API_KEY', 'SERVICE_ID'].map((name, i) => ({ asked: name, name, value: values[i] ?? '' }))
const values = (list: AskRow[] | null) => list && Object.fromEntries(list.map((r) => [r.name, r.value]))

test('one line is this row’s key, without the name before it', () => {
  // As it is: the field takes it itself.
  for (const text of ['rnd_123', 'a=b', 'QUJDREVGRw==', 'JBSWY3DPEHPK3PXP=', 'https://x.test/?a=b', '', '  \n ']) expect(pasted(rows(), 0, text), text).toBeNull()
  expect(values(pasted(rows(), 0, 'API_KEY=rnd_123\n'))).toEqual({ API_KEY: 'rnd_123', SERVICE_ID: '' })
  // The site calls it something else: the name asked for stays.
  expect(values(pasted(rows(), 0, 'export RENDER_KEY="rnd 123"'))).toEqual({ API_KEY: 'rnd 123', SERVICE_ID: '' })
  // The other row's own name wins over where he stands.
  expect(values(pasted(rows(), 0, "service_id='srv-1'"))).toEqual({ API_KEY: '', SERVICE_ID: 'srv-1' })
})

test('several names go to their rows, also to one he renamed; others get their own', () => {
  const renamed = rows().map((r) => (r.asked === 'API_KEY' ? { ...r, name: 'MY_KEY' } : r))
  expect(values(pasted(renamed, 1, 'API_KEY=a=b\r\n\r\n# the rest\r\nSERVICE_ID=`s`\r\nREGION=eu'))).toEqual({ MY_KEY: 'a=b', SERVICE_ID: 's', REGION: 'eu' })
  expect(pasted(rows(), 0, Array.from({ length: 40 }, (_, i) => `K_${i}=v`).join('\n'))).toHaveLength(24)
})

test('a key of several lines stays whole, with its last line’s end', () => {
  const key = ['-----BEGIN CERTIFICATE-----', 'QUJD=', 'Zm9v', '-----END CERTIFICATE-----'].join('\n')
  const out = pasted(rows(), 1, `\n${key.replace(/\n/g, '\r\n')}\r\n\r\n`)
  expect(values(out)).toEqual({ API_KEY: '', SERVICE_ID: `${key}\n` })
  expect(linesIn(out![1]!.value)).toBe(4)
})

test('a name as it is typed', () => {
  expect(['render key', 'a-b.c', 'x'.repeat(80)].map(nameOf)).toEqual(['RENDER_KEY', 'A_B_C', 'X'.repeat(64)])
})

test('asked again while he was at it, what he had put in goes to the same names, once, and nowhere else', () => {
  const ask = (id: string, names: string[], machine = 'Desk') => ({ id, machine, names, why: null, user_id: null, state: 'open' as const })
  const old = ask('one', ['FIRST_KEY', 'SECOND_KEY']), next = ask('two', ['SECOND_KEY', 'FIRST_KEY', 'THIRD_KEY'], 'desk')
  askForms.set('one', { machines: ['desk'], rows: [{ asked: 'FIRST_KEY', name: 'OWN_NAME', value: 'made-up' }, { asked: 'SECOND_KEY', name: 'SECOND_KEY', value: '' }] }, 'thread')
  askedAgain('thread', old)
  const fresh = freshForm(next)
  expect(broughtOver('other', next, fresh)).toBe(fresh)
  expect(broughtOver('thread', ask('three', ['FIRST_KEY'], 'attic'), fresh)).toBe(fresh)
  const typed = { ...fresh, rows: fresh.rows.map((r) => (r.asked === 'THIRD_KEY' ? { ...r, value: 'new' } : r)) }
  expect(broughtOver('thread', next, typed).rows.map((r) => [r.asked, r.name, r.value])).toEqual([['SECOND_KEY', 'SECOND_KEY', ''], ['FIRST_KEY', 'OWN_NAME', 'made-up'], ['THIRD_KEY', 'THIRD_KEY', 'new']])
  expect(broughtOver('thread', next, fresh)).toBe(fresh)
})
