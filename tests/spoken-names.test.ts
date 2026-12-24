// A screen reader says a field's name: from a label around it, a label that points at it, or its own `aria-label`.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.join(import.meta.dirname, '../web/src')

test('every field has a name', () => {
  const nameless: string[] = []
  for (const file of fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))) {
    const code = fs.readFileSync(path.join(src, file), 'utf8')
    for (const field of code.matchAll(/<(input|textarea|select)\b/g)) {
      const before = code.slice(0, field.index), rest = code.slice(field.index)
      // The tag's own words: to the first `>` that no brace holds and no arrow ends in.
      let depth = 0, end = 0
      for (; end < rest.length; end++) {
        if (rest[end] === '{') depth++
        else if (rest[end] === '}') depth--
        else if (rest[end] === '>' && !depth) break
      }
      const tag = rest.slice(0, end), id = /\bid=(?:"([^"]+)"|\{([^}]+)\})/.exec(tag)
      // One that takes its properties from elsewhere is named there.
      if (/\baria-label|\baria-hidden|\btitle=|\{\.\.\.|type="(file|hidden)"/.test(tag)) continue
      if (before.split('<label').length > before.split('</label>').length) continue
      if (id && code.includes(id[1] ? `htmlFor="${id[1]}"` : `htmlFor={${id[2]}`)) continue
      nameless.push(`${file}:${before.split('\n').length}`)
    }
  }
  expect(nameless).toEqual([])
})
