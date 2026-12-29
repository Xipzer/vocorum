import { expect, test } from 'vitest'
import { LiveReply } from '../src/talk/live-reply.ts'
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
  expect(runEnded('-# *Tests ⋅ 5m ⋅ all green*')).toBe(false)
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

test('a run that waits for its plan to start anew says until when, a try seconds away says nothing', () => {
  const at = new Date(2027, 0, 1, 12).getTime() / 1000
  const waits = `-# retrying <t:${at}:R>, <t:${at}:f> (attempt 3): Every login is at its limit.\n-# It retries by itself at that time. Retry now, or carry on with another model.`
  expect(agentText(waits)).toBe('Every login is at its limit. The agent goes on by itself on Friday at 12:00.')
  expect(spoken(agentText(waits))).toBe('Every login is at its limit. The agent goes on by itself on Friday at twelve o\'clock.')
  expect(runEnded(waits)).toBe(false)
  // Kimaki where one login is all there is, or where nothing changes over by itself.
  expect(agentText(waits.replace('Every login', 'The login in use'))).toBe('The login in use is at its limit. The agent goes on by itself on Friday at 12:00.')
  expect(agentText('-# retrying in 9s (attempt 2): The provider is busy')).toBe('')
  expect(agentText(`-# Every login is at its limit until <t:${at}:f>.`)).toBe('')
})

test('what stands under a line of --- is for the eye: not said, but for why a run could not go on', () => {
  const { said, s } = saying()
  const whole = 'Eleven bugs are open. Two lose data.\n\n---\n\n- A photo crashes it. Always.\n- The last row is missing.'
  for (let i = 5; i <= whole.length; i += 5) s.update('m1', whole.slice(0, i))
  s.update('m1', whole)
  s.flush()
  expect(said).toEqual(['Eleven bugs are open.', 'Two lose data.'])
  expect(agentText('Half is done.\n---\n- one\n-# ✗ The disk is full. Free some.')).toBe('Half is done.\nThe agent could not go on: The disk is full.')
  // Neither a line that comes first nor one in code or a table.
  expect(agentText('---\nHello.')).toBe('---\nHello.')
  expect(agentText('So:\n```\na\n---\nb\n```\nDone.')).toContain('Done.')
  expect(agentText('|a|b|\n|---|---|\n|1|2|')).toContain('1')
})

test('of a message that is long aloud the rest is in the chat, once, and the next message is said again', () => {
  const { said, s } = saying()
  const sentence = 'This is one sentence of about fifty letters in all. '
  s.update('m1', sentence.repeat(40))
  s.update('m2', 'And this is new.')
  s.flush()
  expect(said.at(-1)).toBe('And this is new.')
  expect(said.at(-2)).toBe('The rest is in the chat.')
  expect(said).toHaveLength(21)
  // A long last sentence is said to its end.
  const last = saying()
  last.s.update('m1', `Short. ${'word '.repeat(230)}end.`)
  expect(last.said).toHaveLength(2)
})

test('a long list without full stops ends at a line, and nothing of it comes with the next message', () => {
  const { said, s } = saying()
  const list = Array.from({ length: 60 }, (_, i) => `- the lamp with the number ${i} is packed`).join('\n')
  s.update('m1', list)
  s.update('m2', 'And this is new. ')
  s.flush()
  expect(said).toHaveLength(3)
  expect(said[0]).toMatch(/^the lamp with the number zero is packed\. .* is packed$/)
  expect(said[0]!.length).toBeLessThan(1200)
  expect(said.slice(1)).toEqual(['The rest is in the chat.', 'And this is new.'])
  // Of one that was said in part the end is dropped too.
  const last = saying()
  last.s.update('m1', `${'This is one sentence of about fifty letters in all. '.repeat(30)}- one more`)
  last.s.update('m2', 'And this is new. ')
  expect(last.said.slice(-2)).toEqual(['The rest is in the chat.', 'And this is new.'])
})

test('words above a line of --- are said as their message is there, and not at the end of the run', () => {
  const said: string[] = []
  const live = new LiveReply('r', false, (sentence) => said.push(sentence))
  live.write('a', 0, 'Let me look:\n---\n- one thing')
  expect(said).toEqual([])
  live.posted('Let me look:')
  expect(said).toHaveLength(1)
})

test('text is said as a person would say it', () => {
  expect(spoken('Call `store.setOnline(false)` here, then `npm`.')).toBe('Call code omitted here, then npm.')
  expect(spoken('See https://example.com/a?b=1 or [the guide](https://example.com/b).')).toBe('See link or the guide.')
  expect(spoken('## Done\n- **Two** files \u2014 both small\n- One `test`')).toBe('Done. Two files, both small. One test')
  expect(spoken('At 4:30: ready \u{1F680}')).toBe('At four thirty, ready')
  expect(spoken('Ask <@123456> in <#987>.')).toBe('Ask in.')
  expect(spoken('It is ||a secret||.')).not.toContain('secret')
})

test('numbers are written out as they are said', () => {
  for (const [written, said] of [
    ['It costs $12.50 a month, about 3% more.', 'It costs twelve dollars fifty a month, about three percent more.'],
    ['£1, €3.5 and $2.5M', 'one pound, three point five euros and two point five million dollars'],
    ['Version 2.3.1 needs 4 GB, or 1 GB.', 'Version two point three point one needs four gigabytes, or one gigabyte.'],
    ['1,204 files in 0.35 s, 007', 'one thousand two hundred and four files in zero point three five seconds, zero zero seven'],
    ['On 2026-12-24 at 09:05, 15:00 or 9:00', "On December twenty-fourth twenty twenty-six at nine oh five, fifteen hundred or nine o'clock"],
    ['7th, 21st, 30th and 12th', 'seventh, twenty-first, thirtieth and twelfth'],
    ['R194, v2 and port 47733', 'R one hundred and ninety-four, v two and port forty-seven thousand seven hundred and thirty-three'],
    ['3-5 days, -5 degrees', 'three to five days, minus five degrees'],
    ['Id 15811068', 'Id one five eight one one zero six eight'],
    ['Call 555-0123-99.', 'Call five five five, zero one two three, nine nine.'],
  ]) expect(spoken(written!)).toBe(said)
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

test('a number told in two parts is said as one, and one that ends the sentence at its end', () => {
  const { said, s } = saying()
  for (const text of ['It takes 3.', 'It takes 3.5 hours.', 'It takes 3.5 hours. You need 4.']) s.update('m1', text)
  expect(said).toEqual([spoken('It takes 3.5 hours.')])
  s.flush()
  expect(said.slice(1)).toEqual([spoken('You need 4.')])
  s.update('m2', 'I have 2.')
  s.update('m2', 'I have 2. Take one.')
  expect(said.slice(2)).toEqual([spoken('I have 2.'), 'Take one.'])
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
  // In the usual folder and branch the time is the first thing it says, and not every model has a share.
  expect(runBegan('-# *2m 30s ⋅ 31% ⋅ some-model*', at)).toBe(at - 150_000)
  expect(runBegan('-# *main ⋅ 3s ⋅ one*', at)).toBe(at - 3000)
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

test('a password is never said, however its words come: the word "hidden" stands for it', () => {
  for (const [text, words] of [['The Wi-Fi password: hunter2x9. It works.', 'The Wi-Fi password, hidden. It works.'], ['## Password\nhunter2x9\n\nIt works.', 'Password. hidden. It works.'], ['Your PIN is 482915.', 'Your PIN is hidden.'], ['password: "a-(b)_9$x" is new.', 'password, hidden is new.'], ['Password: Go!Now9x and go.', 'Password, hidden and go.'], ['Password is `ab.cd! ef`.', 'Password is hidden.']] as const) {
    const whole: string[] = [], grown: string[] = []
    const one = new Sentences((s) => whole.push(s)), other = new Sentences((s) => grown.push(s))
    one.update('1', text)
    one.flush()
    for (let i = 1; i <= text.length; i++) other.update('1', text.slice(0, i))
    other.flush()
    expect(whole.join(' ')).toBe(words)
    expect(grown.join(' ')).toBe(words)
  }
})
