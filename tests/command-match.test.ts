import { expect, test } from 'vitest'
import { matchCommands } from '../web/src/command-match.ts'

const commands = [
  { name: 'accounts', description: 'Show saved logins and tokens' },
  { name: 'catalog', description: 'List every item' },
  { name: 'login', description: 'Connect a provider' },
  { name: 'ping', description: 'Check the hub answers' },
  { name: 'status', description: 'Queues, logs and controls' },
  { name: 'tidy', description: 'Clear the backlog' },
  { name: 'zlog', description: 'Another name with it inside' },
]
const names = (q: string) => matchCommands(commands, q).map((c) => c.name)

test('name starts first, then name contains, then description word starts, then description contains', () => {
  expect(names('log')).toEqual(['login', 'catalog', 'zlog', 'accounts', 'status', 'tidy'])
})

test('matching ignores case and keeps the given order within a rank', () => {
  expect(names('LOG')).toEqual(names('log'))
  expect(names('s')).toEqual(['status', 'accounts', 'catalog', 'ping', 'zlog'])
})

test('an empty query lists every command in order; nothing matching lists none', () => {
  expect(names('')).toEqual(commands.map((c) => c.name))
  expect(names('qqq')).toEqual([])
})

test('a word start counts after punctuation, not inside a word', () => {
  const list = [
    { name: 'a', description: 'the dialog box' },
    { name: 'b', description: 'queues/logs' },
  ]
  expect(matchCommands(list, 'log').map((c) => c.name)).toEqual(['b', 'a'])
})

test('a command name beats a description in another app and keeps one section per app', () => {
  const list = [
    { name: 'add-device', description: 'Add a tablet', app: 'Local' },
    { name: 'report', description: 'About the report', app: 'Remote' },
    { name: 'abort', description: 'Stop this run', app: 'Remote' },
    { name: 'labels', description: 'List labels', app: 'Local' },
  ]
  expect(matchCommands(list, 'ab', c => c.app).map(c => c.name)).toEqual(['abort', 'report', 'labels', 'add-device'])
  expect(matchCommands(list, '', c => c.app)).toEqual(list)
})
