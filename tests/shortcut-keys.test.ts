// A shortcut is the same key on every keyboard (web/src/shortcut-keys.ts): the letter as typed, or the Latin one of its place.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { digitOf, keyOf, writes } from '../web/src/shortcut-keys.ts'

const web = path.resolve(import.meta.dirname, '../web/src')
const key = (key: string, code: string) => ({ key, code })

test('a key of another script counts by the Latin letter beside its own', () => {
  const same: Array<[string, string, string]> = [
    ['л', 'KeyK', 'k'], ['Л', 'KeyK', 'k'], ['и', 'KeyB', 'b'], ['б', 'Comma', ','], ['х', 'BracketLeft', '['], // Russian
    ['κ', 'KeyK', 'k'], ['ש', 'KeyA', 'a'], ['ب', 'KeyF', 'f'], ['لا', 'KeyB', 'b'], ['ظ', 'Slash', '/'], // Greek, Hebrew, Arabic
    ['า', 'KeyK', 'k'], ['क', 'KeyK', 'k'], ['ㅏ', 'KeyK', 'k'], ['٣', 'Digit3', '3'], // Thai, Hindi, Korean, Arabic digits
    ['ı', 'KeyI', 'i'], ['∫', 'KeyB', 'b'], // Turkish, Option+B on a Mac
  ]
  expect(same.map(([typed, code]) => keyOf(key(typed, code)))).toEqual(same.map(([, , letter]) => letter))
})

test('a Latin letter, a mark and a named key count as they are', () => {
  // On a French keyboard A stands where Q does, on a German one Z where Y does.
  expect(keyOf(key('a', 'KeyQ'))).toBe('a')
  expect(keyOf(key('Z', 'KeyY'))).toBe('z')
  expect(keyOf(key('=', 'Digit0'))).toBe('=')
  expect(['Enter', 'ArrowUp', 'Process', 'Dead', 'F6'].map((name) => keyOf(key(name, 'KeyK')))).toEqual(['Enter', 'ArrowUp', 'Process', 'Dead', 'F6'])
  // A letter of a Latin keyboard that English has not is itself.
  expect([key('ö', 'Semicolon'), key('ü', 'BracketLeft'), key('ß', 'Minus')].map(keyOf)).toEqual(['ö', 'ü', 'ß'])
})

test('the row of digits counts as digits on a French keyboard too', () => {
  expect([key('1', 'Digit1'), key('&', 'Digit1'), key('é', 'Digit2'), key('٣', 'Digit3'), key('4', 'Numpad4')].map(digitOf)).toEqual(['1', '1', '2', '3', '4'])
  expect([key('0', 'Digit0'), key('à', 'Digit0'), key('q', 'KeyQ'), key('Enter', 'Enter')].map(digitOf)).toEqual([undefined, undefined, undefined, undefined])
})

test('a key writes when it types something, also two letters at once', () => {
  expect(['a', 'л', 'لا', ' ', '中'].every((typed) => writes({ key: typed }))).toBe(true)
  expect(['Enter', 'Shift', 'ArrowUp', 'Process'].some((name) => writes({ key: name }))).toBe(false)
})

test('no place reads the letter of a key by itself', () => {
  const files = (fs.readdirSync(web, { recursive: true }) as string[]).filter((name) => /\.tsx?$/.test(name) && path.basename(name) !== 'shortcut-keys.ts')
  const own = /\be\.key\.(?:toLowerCase|length)|\be\.key [!=]==? '[^A-Z ]{1,2}'|test\(e\.key\)|\be\.code [!=]== '(?:Key|Digit)/
  const found = files.flatMap((name) => fs.readFileSync(path.join(web, name), 'utf8').split('\n').filter((line) => own.test(line)).map((line) => `${name}: ${line.trim()}`))
  // While an input method is open the key has no letter at all, only its place. The viewer of the pages' kit has + - 0 alone and is a file by itself.
  expect(found.filter((line) => !line.includes("e.key === 'Enter' || e.key === 'Escape' || e.code === 'KeyB'") && !line.startsWith('kit-viewer.ts: '))).toEqual([])
})
