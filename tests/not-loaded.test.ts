// What could not be loaded is drawn by one part (web/src/NotLoaded.tsx): the quiet middle of an empty place, or one
// quiet line among other things. The red note (ErrorNote.tsx) is for what he did that failed, or may lose.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/src')
const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx$/.test(f)).map((f) => ({ f, text: fs.readFileSync(path.join(root, f), 'utf8') }))
// "Couldn't load the messages.", "Could not be shown": what a read says when nothing comes of it.
const UNREAD = /(?:[Cc]ould(?:n(?:['’]|&apos;)t| not)) (?:be )?(?:load|read|show)(?:ed|n)?\b|\b(?:was|were) not (?:read|loaded)\b/

test('nothing that could not be loaded is a red note', () => {
  const red = files.flatMap(({ f, text }) => [...text.matchAll(/<(ErrorNote|FormError)\b[\s\S]*?<\/\1>/g)].filter((m) => UNREAD.test(m[0])).map((m) => `${f}: ${m[0].slice(0, 120)}`))
  expect(red).toEqual([])
})

test('a file that says what could not be loaded draws it with the shared part', () => {
  // These pass the words on to something else that draws them, or say them of one thing he has pressed.
  const elsewhere = new Set(['App.tsx', 'SettingsHealth.tsx', 'image-menu.tsx', 'media-export.tsx', 'NotLoaded.tsx'])
  const own = files.filter(({ f, text }) => !elsewhere.has(f) && text.split('\n').some((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l) && UNREAD.test(l.replace(/\/\*.*?\*\/|\/\/ .*$/g, '')))
    && !/<(NotLoaded|InboxRead|TextWait|RosterNote)\b/.test(text) && !/failed: true/.test(text)).map(({ f }) => f)
  expect(own).toEqual([])
})
