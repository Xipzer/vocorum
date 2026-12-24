import { expect, test } from 'vitest'
import { runBegan, agentText, runEnded, Sentences, spoken } from '../src/talk/speech.ts'

const saying = () => {
  const said: string[] = []
  return { said, s: new Sentences((x) => said.push(x)) }
}

test('only the agent\'s words are said: no tool lines, thoughts, model line or footer', () => {
  const footer = '-# *main ⋅ 2m 30s ⋅ 31% ⋅ some-model ⋅ build*'
  const message = ['-# *using some/model high ⋅ build*', '-# thinking · 3s · Look at the file', '-# ┣ shell _Run the tests_', '┣ bash old style', '⨯ edit failed', 'The tests pass now.', footer].join('\n')
  expect(agentText(message)).toBe('The tests pass now.')
  expect(runEnded(message)).toBe(true)
  expect(runEnded('-# *using some/model high ⋅ build*')).toBe(false)
  expect(runEnded('Done.')).toBe(false)
})

test('a run that fails says why, and is over', () => {
  const failed = '-# ✗ Free usage limit reached. Connect a provider or switch models.'
  expect(agentText(failed)).toBe('The agent could not go on: Free usage limit reached.')
  expect(runEnded(failed)).toBe(true)
  expect(runEnded('✗ _Denied_')).toBe(false)
})

test('what is said at the end is not said again when its message is edited', () => {
  const { said, s } = saying()
  s.update('m1', 'All done')
  s.flush()
  s.update('m1', 'All done\n-# *main ⋅ 3s ⋅ 1% ⋅ some-model*')
  s.flush()
  expect(said).toEqual(['All done'])
})

test('text is said as a person would say it', () => {
  expect(spoken('Call `store.setOnline(false)` here, then `npm`.')).toBe('Call code omitted here, then npm.')
  expect(spoken('See https://example.com/a?b=1 or [the guide](https://example.com/b).')).toBe('See link or the guide.')
  expect(spoken('## Done\n- **Two** files \u2014 both small\n- One `test`')).toBe('Done. Two files, both small. One test')
  expect(spoken('At 4:30: ready \u{1F680}')).toBe('At 4:30, ready')
  expect(spoken('Ask <@123456> in <#987>.')).toBe('Ask in.')
  expect(spoken('It is ||a secret||.')).not.toContain('secret')
})

test('code is not read out, and holds back what follows it until it is closed', () => {
  const { said, s } = saying()
  s.update('m1', 'Here is the fix.\n```\nlet x = 1. y')
  expect(said).toEqual(['Here is the fix.'])
  s.update('m1', 'Here is the fix.\n```\nlet x = 1. y\n```\nIt runs now.')
  expect(said).toEqual(['Here is the fix.', 'Code omitted.', 'It runs now.'])
})

test('a reply is said sentence by sentence as it grows, each sentence once', () => {
  const { said, s } = saying()
  s.update('m1', 'First thing. Second')
  s.update('m1', 'First thing. Second thing is longer! Third')
  expect(said).toEqual(['First thing.', 'Second thing is longer!'])
  s.update('m1', 'First thing.')
  expect(said).toHaveLength(2)
})

test('a message that grows before its first full stop is not said with its start twice', () => {
  const { said, s } = saying()
  s.update('m1', 'Working on')
  s.update('m1', 'Working on it. Next')
  expect(said).toEqual(['Working on it.'])
})

test('words left at a message\'s end go with the next message, or are said when the run ends', () => {
  const { said, s } = saying()
  s.update('m1', 'Working on it and')
  s.update('m2', 'it is done. Bye')
  s.flush()
  expect(said).toEqual(['Working on it and it is done.', 'Bye'])
  s.update('m3', '-# ┣ shell _ls_')
  s.flush()
  expect(said).toHaveLength(2)
})

test('when a run began, by its last line: rounded down as Kimaki does', () => {
  const at = 10_000_000
  const took = (time: string) => at - runBegan(`Done.\n-# *main ⋅ ${time} ⋅ 31% ⋅ some-model ⋅ build*`, at)!
  expect(['<1s', '3s', '59s', '1m 0s', '2m 30s', '1h 5m'].map(took)).toEqual([0, 3000, 59_000, 60_000, 150_000, 3_900_000])
  expect(runBegan('-# *using some/model ⋅ build*', at)).toBeNull()
  expect(runBegan('-# ✗ No credit left.', at)).toBeNull()
})

test('each sentence tells how far it goes into its message, and over the end of the one before', () => {
  const said: unknown[] = []
  const s = new Sentences((words, reaches) => said.push([words, ...reaches.map(({ id, end }) => `${id} ${end}`)]))
  s.update('m1', 'All done. The rest')
  s.update('m2', 'follows here. Bye')
  s.flush()
  expect(said).toEqual([['All done.', 'm1 10'], ['The rest follows here.', 'm1 18', 'm2 14'], ['Bye', 'm2 17']])
})
