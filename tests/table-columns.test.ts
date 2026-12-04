// Which markdown table columns hold numbers: those sit on the right in even figures.

import { expect, test } from 'vitest'
import { cellText, isNumericCell, isNumericColumn } from '../web/src/table-columns.ts'

test('numbers, percentages, units, currencies and ranges are numbers', () => {
  for (const cell of ['4.2%', '**4.2%**', '41%', '3.9 ms', '1,240', '99.98%', '93 / 62 Mbps (peak 135)', '**93 / 62 Mbps** (peak 135)', '16 / 10', '£180–£420', '$0.12', '3–10 s', '-3.2', '~5', '<1%', '1.2 GB', '12 ms', '88 minutes', '2m', '0.09%', '20 °C', '12k', '1.5x', '+12%', '1m 13s', '2 h 30 min'])
    expect(isNumericCell(cell), cell).toBe(true)
})

test('words, labels, sentences and dates are not numbers', () => {
  for (const cell of ['Last 5 h', '9 minutes, over 44 short drops', 'none', 'eu-west-2', 'team-gateway', 'Half a day', 'Low: easy to undo', 'RE650', 'v2.1.0', '2026-12-01', '01 Nov 08:00', '19:00', 'passed', '#1001', '2 or more', 'Raise the RE650 in the annex kitchen'])
    expect(isNumericCell(cell), cell).toBe(false)
})

test('a column is numeric when most of its filled cells are numbers', () => {
  expect(isNumericColumn(['**9 minutes**, over 44 short drops', '88 minutes', '63 minutes'])).toBe(true)
  expect(isNumericColumn(['**93 / 62 Mbps** (peak 135)', '16 / 10', '25 / 17'])).toBe(true)
  expect(isNumericColumn(['12%', '—', '', 'n/a'])).toBe(true)
  expect(isNumericColumn(['12%', 'about half', 'most'])).toBe(false)
  expect(isNumericColumn(['12%', 'about half'])).toBe(false)
  expect(isNumericColumn(['—', ''])).toBe(false)
  expect(isNumericColumn(['Low', 'Medium'])).toBe(false)
})

test('cell text drops markdown marks', () => {
  expect(cellText('**4.2%**')).toBe('4.2%')
  expect(cellText('`12 ms`')).toBe('12 ms')
  expect(cellText('[docs](https://example.com)')).toBe('docs')
  expect(cellText('_about_ 12')).toBe('about 12')
  expect(cellText('snake_case_name')).toBe('snake_case_name')
})
