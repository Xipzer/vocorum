import { expect, test } from 'vitest'
import { keepSame } from '../web/src/keep-same.ts'

const rows = () => [{ id: '1', name: 'one', thread_metadata: { archived: false } }, { id: '2', name: 'two', thread_metadata: { archived: true } }, { id: '3', name: 'three', tags: ['a', 'b'] }]
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(freeze)
  return value
}

test('an answer that says the same gives back what is held, whole or in part', () => {
  const held = freeze(rows())
  expect(keepSame(held, freeze(rows()))).toBe(held)

  const read = rows()
  read[1]!.thread_metadata = { archived: false }
  const next = keepSame(held, freeze(read))
  expect(next).toEqual(read)
  expect(next[0]).toBe(held[0])
  expect(next[1]).not.toBe(held[1])
  expect(next[2]).toBe(held[2])
})

test('rows keep their object in another order, and one gone or new takes no other\'s place', () => {
  const held = freeze(rows())
  const read = freeze([{ id: '4', name: 'four' }, rows()[2]!, rows()[0]!])
  const next = keepSame<unknown[]>(held, read)
  expect(next).toEqual(read)
  expect(next[1]).toBe(held[2])
  expect(next[2]).toBe(held[0])
  expect(keepSame(held, freeze([...rows()].reverse())).map((row) => row.id)).toEqual(['3', '2', '1'])
  expect(keepSame(held, freeze(rows().slice(0, 2)))).toHaveLength(2)
})

test('what is read always wins: a field gone, one more, null, another kind', () => {
  const pairs: Array<[unknown, unknown]> = [
    [{ a: 1, b: 2 }, { a: 1 }], [{ a: 1 }, { a: 1, b: 2 }], [{ a: undefined }, { b: undefined }], [{ a: { x: 1 } }, { a: null }], [null, { a: 1 }],
    [[], {}], [{}, []], [[1, 2], [2, 1]], [['a'], ['a', 'a']], [{ a: '1' }, { a: 1 }], [undefined, []], [[{ id: '1' }], [{ id: '1' }, { id: '1' }]],
  ]
  for (const [held, read] of pairs) expect(keepSame(freeze(held), freeze(read))).toStrictEqual(read)
})
