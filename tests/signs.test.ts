// A letter with its marks and an emoji made of several are one sign, longer than one character. A name cut inside one ends in
// another letter, another emoji or a box: every place that cuts a name to a length cuts between two signs.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { cutTo, firstSign, signsOf } from '../src/signs.ts'

test('a cut never falls inside a sign', () => {
  expect(cutTo('Harbour plan', 7)).toBe('Harbour')
  expect(cutTo('Harbour', 40)).toBe('Harbour')
  // The family is eleven characters: in the first eight there is room for none of it.
  expect(cutTo('Boat 👨‍👩‍👧‍👦', 8)).toBe('Boat ')
  expect(cutTo('Boat 👨‍👩‍👧‍👦!', 16)).toBe('Boat 👨‍👩‍👧‍👦')
  expect(cutTo('🇯🇵🇫🇷', 6)).toBe('🇯🇵')
  // ที่ is one letter with two marks over it.
  expect(cutTo('เรือที่', 6)).toBe('เรือ')
  for (const name of ['ท่าเรือญี่ปุ่นผู้ใหญ่', 'مُهِمّ جِسْرٌ', '👍🏽🧑🏿‍🚀1️⃣🏴󠁧󠁢󠁥󠁮󠁧󠁿⛵', 'Ẩn sỹ Ờ'.normalize('NFD')]) for (let n = 1; n <= name.length; n++) {
    const cut = cutTo(name, n)
    expect(cut.length).toBeLessThanOrEqual(n)
    expect(signsOf(name).join('').startsWith(cut) && signsOf(cut).every((one, i) => one === signsOf(name)[i]), `${name} at ${n}`).toBe(true)
  }
})

test('a name that is one letter under a hundred marks is not cut to nothing', () => {
  expect(cutTo(`a${'\u0301'.repeat(150)}`, 100)).toHaveLength(100)
})

test('a circle holds the whole first sign', () => {
  expect(firstSign('  ada')).toBe('A')
  expect(firstSign('👨‍👩‍👧‍👦 family')).toBe('👨‍👩‍👧‍👦')
  expect(firstSign('ที่นี่')).toBe('ที่')
  expect(firstSign('')).toBe('')
})
