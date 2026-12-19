// A spoiler's words never show where they cannot be drawn as a spoiler: a push body on a lock
// screen, the hub's own plain lines (a session's ask, error, last step, a link's line). One rule
// (src/spoiler-text.ts), the same table as the app's one-line previews.
import { expect, test } from 'vitest'
import { plainText } from '../src/sessions.ts'
import { SPOILER_WORD, hideSpoilers } from '../src/spoiler-text.ts'

test('a spoiler becomes the word Spoiler; code and an escaped mark stay as written', () => {
  expect(SPOILER_WORD).toBe('Spoiler')
  const cases: Array<[string, string]> = [
    ['the code is ||hunter2|| for the gate', 'the code is Spoiler for the gate'],
    // Over lines, in either direction.
    ['the code:\n||hunter2\nis the pin|| ok', 'the code:\nSpoiler ok'],
    ['||hunter2 is the pin\nand more|| ok', 'Spoiler ok'],
    // Two of them, and one that holds code or a mention.
    ['||a|| and ||b||', 'Spoiler and Spoiler'],
    ['||the `pin` of <@123>||', 'Spoiler'],
    // As Discord: escaped marks and code are literal.
    ['\\|\\|plain\\|\\|', '\\|\\|plain\\|\\|'],
    ['`||x||` and ``||y||``', '`||x||` and ``||y||``'],
    ['```\n||z||\n```', '```\n||z||\n```'],
    // The spoiler opened first, so it wins over the code that ends after it.
    ['||a `b|| c`', 'Spoiler c`'],
    ['|||hunter2|||', 'Spoiler|'],
    // Nothing to hide: no closing mark, or nothing inside.
    ['||never closed', '||never closed'],
    ['||||', '||||'],
    ['a | b || c', 'a | b || c'],
  ]
  for (const [text, shown] of cases) expect(hideSpoilers(text), text).toBe(shown)
  expect(hideSpoilers('||a|| b', () => '#')).toBe('# b')
  // A space at the spoiler's own edge still parts the words beside it.
  expect(hideSpoilers('||a ||b|| c||')).toBe('Spoiler b Spoiler')
  expect(hideSpoilers('x||\nhidden\n||y')).toBe('x Spoiler y')
  expect(hideSpoilers('x|| a ||y', () => '#')).toBe('x # y')
  // The app's one-line previews call the same function: its cases hold here as they are.
  expect(hideSpoilers('||two\nlines|| and ||more||')).toBe('Spoiler and Spoiler')
  expect(hideSpoilers('`a || b || c` and ```\n||x||\n``` stay')).toBe('`a || b || c` and ```\n||x||\n``` stay')
  expect(hideSpoilers('\\||not one\\||')).toBe('\\||not one\\||')
  expect(hideSpoilers('an open ||bar alone')).toBe('an open ||bar alone')
  expect(hideSpoilers('``a ||x|| b``')).toBe('``a ||x|| b``')
})

test('the hub\'s plain lines hide a spoiler instead of only dropping its bars', () => {
  expect(plainText('the code is ||hunter2|| for the gate')).toBe('the code is Spoiler for the gate')
  expect(plainText('**Question:** is it ||the red\none||?')).toBe('Question: is it Spoiler?')
  expect(plainText('`||shown||` and \\|\\|shown\\|\\|')).toContain('shown')
  expect(plainText('||hidden|| `||shown||`')).not.toContain('hidden')
})

// Near-linear on the inputs that make a careless pattern quadratic.
test('hiding spoilers stays cheap on long runs of marks', () => {
  for (const unit of ['||', '|', '`', '``', '\\', '||a']) {
    const started = performance.now()
    hideSpoilers(unit.repeat(Math.ceil(200_000 / unit.length)))
    expect(performance.now() - started, unit).toBeLessThan(1500)
  }
})
