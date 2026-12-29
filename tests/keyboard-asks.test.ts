// What a field asks of a phone's keyboard (web/src/keyboard-asks.ts). A field of one line that says nothing gets sentences: a
// capital at the start and words "corrected", in the name of a channel, a path or what he looks for too. So each says what it takes.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../web/src')
// Titles and remarks: these are sentences.
const SENTENCES = /aria-label="(Post title|Session name|Tag Name|New tag name|Add an optional message|Rename)"|placeholder="(New Thread|Add a description|Support has arrived!)"|id="new-tag"|\{`Message |<span className="field-label">Thread Name/

const fields = (fs.readdirSync(src, { recursive: true }) as string[]).filter((name) => name.endsWith('.tsx')).flatMap((name) => {
  const text = fs.readFileSync(path.join(src, name), 'utf8')
  return [...text.matchAll(/<input\b/g)].map(({ index: at }) => {
    let end = at, deep = 0
    for (; text[end] !== '>' || deep || text[end - 1] === '='; end++) deep += '{('.includes(text[end]!) ? 1 : '})'.includes(text[end]!) ? -1 : 0
    return { where: `${name}:${text.slice(0, at).split('\n').length}`, tag: text.slice(at, end), before: text.slice(Math.max(0, at - 120), at) }
  })
}).filter(({ tag }) => !/type="(checkbox|radio|range|file|color|hidden|date|time|month|datetime-local|number|password)"|inputMode="(numeric|decimal)"/.test(tag))

test('every field of one line says what it takes, or takes a sentence', () => {
  expect(fields.length).toBeGreaterThan(40)
  const silent = fields.filter(({ tag, before }) => !/\{\.\.\.(asks|AS_TYPED|FINDS|NAME|\(category \? NAME : AS_TYPED\))\}/.test(tag) && !SENTENCES.test(before + tag))
  expect(silent.map(({ where, tag }) => `${where} ${tag.replace(/\s+/g, ' ').slice(0, 160)}`)).toEqual([])
})

test('a field that finds has Search on the Return key', () => {
  const finds = fields.filter(({ tag }) => /type="search"|(aria-label|placeholder)="(Search|Find|Filter)\b/.test(tag))
  expect(finds.length).toBeGreaterThan(12)
  expect(finds.filter(({ tag }) => !tag.includes('{...FINDS}')).map(({ where }) => where)).toEqual([])
})
