// Colours in an agent's words mean a fact: a count that passed or failed, and nothing that only sounds like one.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { countedResults } from '../web/src/counted-results.ts'
import { Markdown } from '../web/src/markdown.tsx'

const found = (text: string) => countedResults(text).map((r) => `${r.passed ? '+' : '-'}${text.slice(r.from, r.to)}`)

test.each<[string, string[]]>([
  ['Tests: 63 passed in each engine and 2 were skipped.', ['+63 passed']],
  ['12 of 24 always failed', ['-12 of 24 always failed']],
  ['24 of 24 pass', ['+24 of 24 pass']],
  ['All 92 checks passed twice, including 26 forced exits', ['+92 checks passed']],
  ['1,325 hub tests passed and one failed.', ['+1,325 hub tests passed', '-one failed']],
  ['Full suite: 486 passed, 2 failed, 9 skipped.', ['+486 passed', '-2 failed']],
  ['5 of the 6 new tests failed.', ['-5 of the 6 new tests failed']],
  ['3 of my tests fail on the old code', ['-3 of my tests fail']],
  ['Tests  1 failed | 232 passed | 18 skipped (251)', ['-1 failed', '+232 passed']],
  ['20 passed with 2 failures', ['+20 passed', '-2 failures']],
  ['85 of 86 passed. The failure is the first steps.', ['+85 of 86 passed']],
  ['1 test failed, 40 are new', ['-1 test failed']],
  ['47 passed, 1 skipped, and two failed', ['+47 passed', '-two failed']],
  ['nearly 1,400 tests had passed. Six had failed:', ['+1,400 tests had passed', '-Six had failed']],
  ['40 tests passed. One failed upload is left', ['+40 tests passed']],
  ['40 checks are green', ['+40 checks are green']],
  ['7/7 passed', ['+7/7 passed']],
])('a fact: %s', (text, want) => expect(found(text)).toEqual(want))

test.each([
  '0 failed', '0 of 24 failed', '0 tests failed', '0 passed', 'no tests failed', 'none of the 40 tests failed',
  'The upload failed and the page passed it on', 'Two people said it failed', 'It failed 3 times', 'which one failed',
  'after 3 failed attempts', '3 failed logins', '3 failed to connect', '3 people say tests failed',
  'step 3 failed', 'Step 3 of 5 failed', 'attempt 2 of 3 failed', 'steps 2, 3 failed', 'tests 4 and 5 failed', 'UI 180 passed its health watch', 'Run 3 test passed',
  'If 3 tests failed, stop', 'it stops when 3 tests fail', 'until 40 tests pass', 'Did 3 tests fail?', '3 tests failed?',
  'it should say "3 failed"', '21:33 passed', '1.5 tests passed', 'the 3 red buttons', '5 green tests', 'v2.3 passed', 'It did not say that 3 tests failed',
  '30 of 24 passed', 'Dots: 3 red, 2 blue', 'see which of the 7 new tests are failing', '2 failures', 'the one failed',
])('no counted result: %s', (text) => expect(found(text)).toEqual([]))

const ctx = { userName: () => null, channelName: () => null }
const draw = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, ctx }))
test('marks around it change nothing, and the words stay as they were written', () => {
  expect(draw('- **Tests:** 63 passed')).toContain('<span class="sem-pass">63 passed</span>')
  expect(draw('**12 of 24** always failed, **3 failed**')).toContain('<strong><span class="sem-fail">3 failed</span></strong>')
  for (const text of ['if **3 tests failed**', 'step **3 failed**', '**3 failed** attempts', '`3 failed`', '```\n3 failed\n```']) expect(draw(text), text).not.toContain('sem-fail')
  const row = draw('| Engine | Before | Now |\n|---|---|---|\n| WebKit | 12 of 24 always failed | 24 of 24 pass |')
  expect(row).toContain('<span class="sem-fail">12 of 24 always failed</span>')
  expect(row).toContain('<span class="sem-pass">24 of 24 pass</span>')
  const text = '63 passed in 13m 15s, 2 failed in web/src/app.ts at 9f4ab0c'
  expect(draw(text).replace(/<[^>]+>/g, '')).toBe(text)
  expect(draw(text)).toContain('<span class="sem-path">web/src/app.ts</span>')
})

test('a text made to be slow is read at once', () => {
  for (const text of ['1 of '.repeat(20_000) + 'failed', '1,'.repeat(40_000) + 'passed', `${'9'.repeat(80_000)} passed`, '3 new '.repeat(20_000) + 'tests failed', '1 passed, '.repeat(8_000)]) {
    const t = performance.now()
    countedResults(text)
    expect(performance.now() - t, text.slice(0, 12)).toBeLessThan(400)
  }
})
