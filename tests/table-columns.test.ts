// Which markdown table columns hold numbers: those sit on the right in even figures.

import { expect, test } from 'vitest'
import { cellText, isNumericCell, isNumericColumn } from '../web/src/table-columns.ts'

test('numbers, percentages, units, currencies and ranges are numbers', () => {
  for (const cell of ['2.5%', '**2.5%**', '35%', '12.5 s', '1,240', '99.98%', '80 / 40 bags (peak 120)', '**80 / 40 bags** (peak 120)', '20 / 15', '£150–£250', '$0.12', '3–10 s', '-3.2', '~5', '<1%', '1.2 GB', '12 ms', '70 minutes', '2m', '0.09%', '20 °C', '12k', '1.5x', '+12%', '1m 20s', '2 h 30 min'])
    expect(isNumericCell(cell), cell).toBe(true)
})

test('words, labels, sentences and dates are not numbers', () => {
  for (const cell of ['Week one', '6 minutes, over 30 small trays', 'none', 'eu-west-2', 'team-gateway', 'Half a day', 'Low: easy to undo', 'AB120', 'v2.1.0', '2026-12-01', '03 Feb 07:30', '18:00', 'passed', '#1001', '2 or more', 'Put the AB120 in the second drawer'])
    expect(isNumericCell(cell), cell).toBe(false)
})

test('a column is numeric when most of its filled cells are numbers', () => {
  expect(isNumericColumn(['**6 minutes**, over 30 small trays', '70 minutes', '50 minutes'])).toBe(true)
  expect(isNumericColumn(['**80 / 40 bags** (peak 120)', '20 / 15', '30 / 10'])).toBe(true)
  expect(isNumericColumn(['15%', '—', '', 'n/a'])).toBe(true)
  expect(isNumericColumn(['15%', 'about half', 'most'])).toBe(false)
  expect(isNumericColumn(['15%', 'about half'])).toBe(false)
  expect(isNumericColumn(['—', ''])).toBe(false)
  expect(isNumericColumn(['Low', 'Medium'])).toBe(false)
})

test('cell text drops markdown marks', () => {
  expect(cellText('**2.5%**')).toBe('2.5%')
  expect(cellText('`12 ms`')).toBe('12 ms')
  expect(cellText('[docs](https://example.com)')).toBe('docs')
  expect(cellText('_about_ 12')).toBe('about 12')
  expect(cellText('snake_case_name')).toBe('snake_case_name')
})

// Which way a table of records reads: Discord's cards (a card per record) or the grid (a row per record).
import { columnKinds, gridWidth, mayBreak, stacks, tableShape } from '../web/src/table-columns.ts'

const records = (n: number, fields: string[], cell = (i: number, j: number) => `${i}${j}`) => Array.from({ length: n }, (_, i) => fields.map((_, j) => cell(i, j)))

test('a handful of records with several fields stay as cards; a list to run the eye down is the grid', () => {
  // Three shops, three fields.
  const shops = ['Shop', 'Loaves baked', 'Loaves the van took']
  expect(tableShape(shops, [['Riverside', '40', '30'], ['Market', '4', '4'], ['Corner', '8', '8']])).toBe('cards')
  expect(tableShape(shops, records(4, shops))).toBe('cards')
  expect(tableShape(shops, records(5, shops))).toBe('grid')
  // Ten years of figures: the grid, however many fields.
  const years = ['Year', 'Rye', 'Oat', 'Barley', 'Spelt', 'Wheat']
  expect(tableShape(years, records(10, years, (i, j) => (j ? '+2.50%' : String(2017 + i))))).toBe('grid')
})

test('two fields are a list of pairs: always the grid, from two records up; one record is a card', () => {
  const pairs = ['Per loaf', 'Value']
  expect(tableShape(pairs, [['Slices', '14'], ['Length', '22.5cm (long)']])).toBe('grid')
  expect(tableShape(pairs, records(12, pairs))).toBe('grid')
  expect(tableShape(pairs, [['Slices', '14']])).toBe('cards')
  expect(tableShape(['Shop', 'Baked', 'Taken'], [['Riverside', '40', '30']])).toBe('cards')
})

test('five to eight records whose grid would be too wide for the chat stay as cards; more than eight are the grid', () => {
  const fields = ['Setup', 'What you get', 'Verdict', 'Next step']
  const long = (i: number, j: number) => (j ? 'A sentence long enough to wrap in its column, about sixty characters' : `Setup number ${i}`)
  expect(gridWidth(fields, records(6, fields, long))).toBeGreaterThan(110)
  expect(tableShape(fields, records(6, fields, long))).toBe('cards')
  expect(tableShape(fields, records(8, fields, long))).toBe('cards')
  expect(tableShape(fields, records(9, fields, long))).toBe('grid')
  // The same six records with short cells fit: the grid.
  expect(tableShape(fields, records(6, fields))).toBe('grid')
  // Marks do not count towards the width: "**2.5%**" is four characters.
  expect(gridWidth(['A', 'B'], [['**2.5%**', '`x`']])).toBe(4 + 3 + 1 + 3)
})

test('on a phone nothing breaks in a table of up to four rows, only the headers in one of up to eight', () => {
  expect([1, 4, 5, 8, 9, 40].map(mayBreak)).toEqual(['nothing', 'nothing', 'headers', 'headers', 'words', 'words'])
})

test('of two columns a short table is stacked too, but not a long one, nor one whose values are sentences', () => {
  const may = (rows: string[][]) => stacks(columnKinds(['Lender', 'Boats it paid for in our data'], rows), rows.length)
  const pairs = (n: number, value: string) => Array.from({ length: n }, (_, i) => [`Quayside bridge ${i}`, value])
  expect([1, 4, 8, 9].map((n) => may(pairs(n, '114')))).toEqual([true, true, true, false])
  expect(may(pairs(3, 'Waits until the work now going on is done, then sends it'))).toBe(false)
  expect(stacks(['prose', 'num'], 3)).toBe(true)
  expect([1, 9, 40].map((n) => stacks(['short', 'prose', 'num'], n))).toEqual([true, true, true])
})
