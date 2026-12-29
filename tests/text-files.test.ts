import { expect, test } from 'vitest'
import { isText, languageOf, wordsOf } from '../web/src/text-files.ts'

const utf16 = (text: string) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))

test('a file is read as text by its name or by the type it was sent with, up to a size', () => {
  expect(['boats.ts', 'sea.log', 'notes.TXT', 'a.diff', 'Dockerfile'].map((filename) => isText({ filename }))).toEqual([true, true, true, true, false])
  expect(isText({ filename: 'Dockerfile', content_type: 'text/plain; charset=utf-8' })).toBe(true)
  expect(isText({ filename: 'sheet.xlsx', content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })).toBe(false)
  expect(isText({ filename: 'sea.log', size: 9_000_000 })).toBe(false)
  expect(['boats.tsx', 'boats.patch', 'boats.txt'].map(languageOf)).toEqual(['tsx', 'diff', ''])
})

test('its words are read as they were written, also in two bytes a letter, and what is no text is none', () => {
  expect(wordsOf([new TextEncoder().encode('one\r\ntwo\n')])).toBe('one\ntwo\n')
  // A letter of three bytes cut in the middle by the parts it came in.
  const boat = new TextEncoder().encode('一班船')
  expect(wordsOf([boat.slice(0, 4), boat.slice(4)])).toBe('一班船')
  expect(wordsOf([utf16('Pier 4\r\nleft')])).toBe('Pier 4\nleft')
  expect(wordsOf([new Uint8Array([0x50, 0x4b, 0, 3, 255, 0])])).toBe(null)
})
