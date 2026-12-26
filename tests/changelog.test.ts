// The hub's new versions as a change log: grouped per day, newest first, a release's own notes before its title.
import { expect, test } from 'vitest'
import { changeDays, topLines } from '../web/src/changelog.ts'

const r = (commit: string, date: string, title: string, notes: string[] = []) => ({ commit, date, title, notes })

test('one entry per day, newest first, with each release\'s notes or else its title', () => {
  process.env['TZ'] = 'Europe/London'
  const days = changeDays([
    r('a', '2026-11-29T09:00:00Z', 'Voice: faster'),
    r('b', '2026-11-30T15:00:00Z', 'Messages: link previews turned off show none'),
    r('c', '2026-11-30T08:00:00Z', 'Tray', ['Right click opens the menu.', 'The icon follows the system theme.']),
    r('d', '2026-11-28T23:30:00Z', 'Links open in the browser'),
  ])
  expect(days.map((d) => [d.key, d.lines.map((l) => l.text)])).toEqual([
    ['2026-11-30', ['Messages: link previews turned off show none', 'Right click opens the menu.', 'The icon follows the system theme.']],
    ['2026-11-29', ['Voice: faster']],
    ['2026-11-28', ['Links open in the browser']],
  ])
  expect(new Set(days.flatMap((d) => d.lines.map((l) => l.id))).size).toBe(5)
  // On top, with nothing marked as mattering most: the newest.
  expect(topLines(days, 4).map((l) => l.text)).toEqual(['Messages: link previews turned off show none', 'Right click opens the menu.', 'The icon follows the system theme.', 'Voice: faster'])
})
