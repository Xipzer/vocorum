// One example of each line an older Kimaki wrote, and today's line it is read as (src/old-lines.ts).
import { expect, test } from 'vitest'
import { asOfToday, linesOfToday, TRANSCRIBING } from '../src/old-lines.ts'
import { previewWords } from '../src/preview-text.ts'
import { footerRun } from '../src/thread-model.ts'

const FORMS: Array<[string, string]> = [
  ['⬥ The page opens now.\n\n- one line', 'The page opens now.\n\n- one line'],
  ['⬥ # What changed\nOne line.', '# What changed\nOne line.'],
  ['⬦ context usage 30%', '-# context usage 30%'],
  ['⬦ read returned 12.5k tokens (6.3%)', '-# read returned 12.5k tokens (6.3%)'],
  ['-# ⬦ context usage 30%\n-# ⬦ voice call ended', '-# context usage 30%\n-# voice call ended'],
  ['» **sam:** and the tests\n\ntoo', '-# » **sam:** and the tests\n-# too'],
  ['» **sam** (plan): and the tests', '-# » **sam** (plan): and the tests'],
  ['» **kimaki-cli:** # Night check\nRead `docs/night.md`.\n```\nls\n\nls\n```', '-# » **CLI:** # Night check\n-# Read `docs/night.md`.\n```\nls\n\nls\n```'],
  ['*GardenSite ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-4-6*', '-# *GardenSite ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-4-6*'],
  ['*garden-site ⋅ 12s ⋅ gpt-5.2* <@1234567>', '-# *garden-site ⋅ 12s ⋅ gpt-5.2* <@1234567>'],
  ['> *GardenSite ⋅ main ⋅ 1m ⋅ 3% ⋅ gpt-5.5* <@1234567>', '-# *GardenSite ⋅ main ⋅ 1m ⋅ 3% ⋅ gpt-5.5* <@1234567>'],
  ['_Completed in 1m 4s ⋅ 20% ⋅ ses_4fk29xQ0a ⋅ claude-opus-4-5 ⋅ **plan**_', '-# *1m 4s ⋅ 20% ⋅ claude-opus-4-5 ⋅ plan*'],
  ['_Completed in 42.5s ⋅ 8% ⋅ claude-opus-4-5_', '-# *42s ⋅ 8% ⋅ claude-opus-4-5*'],
  ['_Completed in 12s_', '-# *12s*'],
  ['*using anthropic/claude-opus-4-6*', '-# *using anthropic/claude-opus-4-6*'],
  ['🎤 Transcribing voice message...', TRANSCRIBING],
  ['📝 **Transcribed message:** Make it larger\nand blue', '-# » Make it larger\n-# and blue'],
]
test('each line an older Kimaki wrote is read as today’s', () => {
  for (const [then, now] of FORMS) expect(linesOfToday(then), then).toBe(now)
  // Read once more, today's line stays.
  for (const [, now] of FORMS) expect(linesOfToday(now), now).toBe(now)
  expect(footerRun(linesOfToday('*GardenSite ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-4-6*'))).toEqual({ took: '2m 30s', used: 31 })
  expect(previewWords({ content: '⬥ The page opens now.' }).content).toBe('The page opens now.')
})

test('what is no such line stays as it is written', () => {
  for (const same of ['*Tests ⋅ 5m ⋅ all green*', '_a word_', '> a quote', '**Bold** and on', '* one\n* two', '┣ bash _List the files_', '⬦ Rate limit exceeded - retrying in 4s (attempt #2)', '» not a prompt', '📝 a note', '🎤 on stage']) expect(linesOfToday(same)).toBe(same)
})

test('nothing that was covered comes to show', () => {
  for (const same of ['» **sam:** it is ||Blue\nwhale||', '⬦ asked ||Blue\nwhale||', '📝 **Transcribed message:** ||Blue\n\nwhale||', '⬥ > it is ||Blue\nwhale||', '⬥ - it is ||Blue\n- whale||',
    '» **sam:** ||Blue\nwhale|| and more words in between than under it ||x||', '⬦ ||Blue\nwhale|| and more words in between than under it ||x|| end',
    '» **sam:** these\n| user | password |\n| --- | --- |\n| sam | Bluewhale77x |', '» **sam:** x\npassword: >\n  Bluewhale77x']) expect(linesOfToday(same)).toBe(same)
  expect(previewWords({ content: '» **sam:** it is ||Blue\nwhale||' }).content).toBe('» **sam:** it is ||Blue\nwhale||')
  expect(linesOfToday('» **sam:** it is ||Blue||\nand on')).toBe('-# » **sam:** it is ||Blue||\n-# and on')
  expect(linesOfToday('⬥ It is ||Blue|| and password: Bluewhale77x')).toBe('It is ||Blue|| and password: Bluewhale77x')
})

test('a person’s words are never read so, and an answer shows what it answers alike', () => {
  const mine = { content: '⬥ mine', author: { bot: false } }
  expect(asOfToday(mine)).toBe(mine)
  const plain = { content: 'words', author: { bot: true } }
  expect(asOfToday(plain)).toBe(plain)
  expect(asOfToday({ content: 'And this?', author: { bot: false }, referenced_message: { content: '⬥ Done.', author: { bot: true } } })).toMatchObject({ content: 'And this?', referenced_message: { content: 'Done.' } })
})
