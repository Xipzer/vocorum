// The app goes to a page of its own through layers.ts (goTo for a route, writeEntry for an address
// with a state of its own, the Workspace's item), which waits for a step the Back stack has on its way
// through history. An address written anywhere else is pushed on the entry such a step is leaving and
// goes with it: the row tapped in a drawer closed the drawer and went nowhere. So no other source file
// writes location.hash, or a new address through pushState or replaceState, but for the writes named
// here, each for its reason; and the links in the page are the ones named.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)
const files = () => readdirSync(src).filter((name) => /\.tsx?$/.test(name) && name !== 'layers.ts')
const lines = (name: string) => readFileSync(new URL(name, src), 'utf8').split('\n')

test('only layers.ts goTo writes location.hash', () => {
  const found: string[] = []
  for (const name of files()) lines(name).forEach((line, i) => {
    if (/\blocation\.hash\s*=(?!=)/.test(line)) found.push(`${name}:${i + 1}`)
  })
  expect(found).toEqual([])
  expect(readFileSync(new URL('layers.ts', src), 'utf8').match(/\blocation\.hash\s*=(?!=)/g)).toHaveLength(1)
})

// Each rewrites the address of the entry it is on, as it arrives or as it is taken away: no page is
// asked for, and nothing waits.
const IN_PLACE: Array<[string, string, string]> = [
  ['App.tsx', 'location.pathname + location.search)', 'a pairing or share address, read and dropped'],
  ['App.tsx', "'#/channels')", 'another person signed in: the app starts again at the list'],
  ['App.tsx', "'', opened.current)", 'the hub is another one than what the device kept: the address the page was opened with, whole again'],
  ['App.tsx', "'', back)", "an Inbox link's address made the page's under the Inbox"],
  ['App.tsx', "'', `#/c/${m[1]}`)", "a message link's address made its chat's"],
  ['App.tsx', "'', `#/c/${to}`)", 'a chat taken away: its entry becomes the chat it went to'],
  ['App.tsx', "'', id ? `#/c/${id}` : '#/')", "the old Dashboard page's address made his last chat's"],
  ['App.tsx', '`${location.hash}?w=${form.id}`)', "the app's alert of a form names its chat alone: the entry becomes the form's"],
  ['notify.ts', 'location.pathname + location.hash)', "a start's notification query, read and dropped"],
]
test('only layers.ts writes a new address into history, but for the rewrites in place named here', () => {
  const found: string[] = []
  for (const name of files()) lines(name).forEach((line) => {
    if (!/\b(?:push|replace)State\(.*,\s*(?:''|"")\s*,\s*[^)\s]/.test(line)) return
    const named = IN_PLACE.find(([file, part]) => file === name && line.includes(part))
    found.push(named ? `${name}: ${named[2]}` : `${name}: ${line.trim()}`)
  })
  expect(found.sort()).toEqual(IN_PLACE.map(([file, , why]) => `${file}: ${why}`).concat(['App.tsx: a pairing or share address, read and dropped']).sort())
})

// A link in the page is followed as the address bar's is: an address from outside, which wins over a
// step on its way once (layers.ts). These are the app's own.
const LINKS: Array<[string, string]> = [
  ['App.tsx', 'rail-item unread'],
  ['Chat.tsx', 'mention writer-thread'],
  ['Chat.tsx', 'href={`#/c/${id}`}'],
  ['Chat.tsx', 'crumb-parent'],
  ['Chat.tsx', 'Open in full view'],
  ['markdown.tsx', 'href={`#/c/${id}${message'],
]
test('the links in the page to its own places are the ones named', () => {
  const found: string[] = []
  for (const name of files()) lines(name).forEach((line) => {
    if (!/href=\{?["'`]#\//.test(line)) return
    const named = LINKS.find(([file, part]) => file === name && line.includes(part))
    found.push(named ? `${name}: ${named[1]}` : `${name}: ${line.trim()}`)
  })
  expect(found.sort()).toEqual(LINKS.map(([file, part]) => `${file}: ${part}`).sort())
})
