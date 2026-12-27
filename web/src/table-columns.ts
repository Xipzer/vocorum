// What each column of a markdown table holds, so the table can lay it out: numbers line up on
// the right in even figures, short values and headers stay on one line, long text wraps.

// A cell's text without its markdown marks: "**4.2%**" reads as "4.2%".
export function cellText(cell: string): string {
  return cell
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*|__|~~|\|\||`/g, '')
    .replace(/(^|\s)[*_]|[*_](?=\s|$)/g, '$1')
    .trim()
}

// A number with an optional sign, currency and unit ("1m 13s" counts as one), or two of them as a
// range or pair ("80 / 40 bags", "£150–£250", "3–10 s"), optionally with a short note in brackets
// ("(peak 120)"). Dates and times are not numbers here: they read left to right.
const NUMBER = String.raw`[~≈<>≤≥±+\-−]?\s?[$£€¥]?(?:\d{1,3}(?:[,\u202f]\d{3})+|\d+)(?:[.,]\d+)?`
const UNIT = String.raw`(?:\s?(?:%|‰|×|°[CF]?|[A-Za-zµμ]{1,9}(?:\/[A-Za-z]{1,4})?))?`
const VALUE = String.raw`${NUMBER}${UNIT}(?:\s\d+(?:[.,]\d+)?\s?[A-Za-zµμ]{1,4}){0,2}`
const NUMERIC = new RegExp(String.raw`^${VALUE}(?:\s?(?:[-–—/]|to|of|vs)\s?${VALUE})?(?:\s\([^()]{1,24}\))?$`, 'i')
// Cells that say "nothing here" do not count either way.
const BLANK = /^(?:|[-–—?]|n\/?a|none|tbd)$/i

export function isNumericCell(cell: string): boolean {
  return NUMERIC.test(cellText(cell))
}

// Most of the column's filled cells are numbers.
export function isNumericColumn(cells: string[]): boolean {
  const filled = cells.map(cellText).filter((c) => !BLANK.test(c))
  const numbers = filled.filter((c) => NUMERIC.test(c)).length
  return numbers > 0 && numbers * 2 > filled.length
}

// Headers up to this long stay on one line; longer ones wrap, balanced.
export const SHORT_HEADER = 28

export const SHORT_CELL = 20
export const PROSE_CELL = 32

export type ColumnKind = 'num' | 'short' | 'prose' | 'text'

// Numbers, short values (none longer than 20 characters), prose (a cell longer than 32) or text
// between. The first column holds the row labels, so it is never treated as numbers.
export function columnKinds(head: string[], rows: string[][]): ColumnKind[] {
  return head.map((_, j) => {
    const cells = rows.map((r) => r[j] ?? '')
    const longest = Math.max(0, ...cells.map((c) => cellText(c).length))
    if (j > 0 && isNumericColumn(cells)) return 'num'
    if (longest > PROSE_CELL) return 'prose'
    if (longest <= SHORT_CELL) return 'short'
    return 'text'
  })
}

// Which way a table of records reads best. Kimaki sends a table as one group per record, a
// "**Field** value" line per field, which is how Discord shows it: a card per record, one under
// the other. That suits a handful of things each read on its own (three machines); a list to run
// the eye down (ten years of figures, a list of pairs) wants the grid, a record per row.
//   - Two fields: a list of pairs, always the grid.
//   - Up to FEW records: cards.
//   - More: the grid, unless it is too wide for the chat and still short enough to read as cards.
// A record is never turned into a column.
export const FEW_RECORDS = 4
export const WIDE_GRID = 110
export const CARDS_AT_MOST = 8

// About how many characters across the grid would be: each column as wide as its header or its
// longest cell, a sentence counted as the 40 it wraps at, with the gaps between columns.
export function gridWidth(fields: string[], records: string[][]): number {
  return fields.reduce((sum, field, j) => sum + Math.max(cellText(field).length, ...records.map((r) => Math.min(cellText(r[j] ?? '').length, 40))) + 3, 0)
}

export function tableShape(fields: string[], records: string[][]): 'grid' | 'cards' {
  if (records.length < 2) return 'cards'
  if (fields.length <= 2) return 'grid'
  if (records.length <= FEW_RECORDS) return 'cards'
  return records.length <= CARDS_AT_MOST && gridWidth(fields, records) > WIDE_GRID ? 'cards' : 'grid'
}

// Whether a table may be stacked on a phone, a card per row. Of two columns only a short one whose values are no sentences: a
// long list of pairs is to run the eye down, and a sentence wraps beside its label as it would under it.
export const stacks = (kinds: ColumnKind[], rows: number) => kinds.length > 2 || (kinds.length === 2 && rows <= CARDS_AT_MOST && kinds[1] !== 'prose')

// What may break over two lines there before it is:
// nothing in a small one, the headers in one of middling length. A long one is stacked only where it does not fit at
// all: a column to run the eye down is worth a broken word.
export type MayBreak = 'nothing' | 'headers' | 'words'
export const mayBreak = (rows: number): MayBreak => (rows <= FEW_RECORDS ? 'nothing' : rows <= CARDS_AT_MOST ? 'headers' : 'words')
