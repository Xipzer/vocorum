// A table's text as rows, and what typed words leave of them.

import { narrowed } from '../../src/finder.ts'
import { asTyped } from '../../src/letters.ts'

/** A comma or tab separated text. `most`: so many characters are read, to the end of a row; `more`: there is more. */
export function readRows(text: string, sep: string, most = Infinity): { rows: string[][]; more: boolean } {
  const rows: string[][] = [], mark = sep.charCodeAt(0), n = text.length
  let row: string[] = [], i = 0
  const lineEnd = (at: number) => { for (; at < n; at++) { const c = text.charCodeAt(at); if (c === mark || c === 10) break } return at }
  while (i < n) {
    let cell = '', end: number
    if (text[i] === '"') {
      for (i++; ;) {
        const quote = text.indexOf('"', i)
        cell += text.slice(i, quote < 0 ? n : quote)
        if (quote < 0) { i = n; break }
        i = quote + 1
        if (text[i] !== '"') break
        cell += '"'
        i++
      }
    }
    end = lineEnd(i)
    cell += text.slice(i, end > i && text.charCodeAt(end - 1) === 13 ? end - 1 : end)
    row.push(cell)
    i = end + 1
    if (end < n && text.charCodeAt(end) === mark) { if (i === n) row.push(''); else continue }
    rows.push(row)
    row = []
    if (i >= most) break
  }
  if (row.length) rows.push(row)
  return { rows, more: i < n }
}

// Reading each cell for words that nearly fit takes a second for so many.
const CLOSELY = 5_000
/** Those with the typed words in them. A long table has to say them as typed; a short number inside another one is not that number. */
export function rowsWith(rows: string[][], typed: string): string[][] {
  if (!typed.trim()) return rows
  if (rows.length <= CLOSELY) return narrowed(rows, typed, (row) => ({ names: row, also: row.join(' ') }))
  const words = asTyped(typed).split(/\s+/).filter(Boolean).map((word) => (/^\d{1,2}$/.test(word) ? new RegExp(`(?<!\\d)${word}`) : word))
  return rows.filter((row) => { const all = asTyped(row.join(' ')); return words.every((word) => (typeof word === 'string' ? all.includes(word) : word.test(all))) })
}
