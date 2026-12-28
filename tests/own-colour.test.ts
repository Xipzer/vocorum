// The colour of whoever has no picture: Discord's own reckoning, so that a person brought over has the colour their friends know.
import { expect, test } from 'vitest'
import { ownColour } from '../src/own-colour.ts'

const id = (n: number) => String((BigInt(n) << 22n) + 5n)

test('six colours, by the id as Discord counts it, and none of them grey', () => {
  const six = [0, 1, 2, 3, 4, 5].map((n) => ownColour(id(260_000_000_000 + n)))
  expect(new Set(six).size).toBe(6)
  // The next six are the same again, and what an id ends in changes nothing.
  expect([6, 7, 8, 9, 10, 11].map((n) => ownColour(id(260_000_000_000 + n)))).toEqual(six)
  expect(ownColour(String(BigInt(id(260_000_000_003)) + 4_000_000n))).toBe(six[3])
  for (const c of six) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
    expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), c).toBeGreaterThan(80)
  }
})

test('a computer has one by its name, however it is written, and several computers do not all have the same', () => {
  expect(ownColour('Workstation')).toBe(ownColour('workstation'))
  expect(new Set(['workstation', 'laptop', 'tablet', 'studio', 'kitchen', 'office'].map(ownColour)).size).toBeGreaterThan(2)
})
