// Every yes/no question the CLI asks: bracketed paste is turned off first on a terminal (a program
// run before may have left it on, and its markers would arrive as typed text), and Enter alone takes
// the default.

import { PassThrough } from 'node:stream'
import { expect, test } from 'vitest'
import { ask } from '../src/ask.ts'

function terminal(tty: boolean) {
  const output = Object.assign(new PassThrough(), { isTTY: tty })
  let written = ''
  output.on('data', (chunk) => (written += String(chunk)))
  return { output, written: () => written }
}

test('on a terminal: bracketed paste off before the question, Enter takes the default', async () => {
  const out = terminal(true)
  const input = new PassThrough()
  const answer = ask('Move it? [Y/n] ', { defaultYes: true, input, output: out.output })
  input.write('\n')
  expect(await answer).toBe(true)
  expect(out.written().startsWith('\x1b[?2004l')).toBe(true)
})

test('an answer is read as said, and nothing is written but the question when it is no terminal', async () => {
  const out = terminal(false)
  const input = new PassThrough()
  const answer = ask('Go ahead? [y/N] ', { input, output: out.output })
  input.write('no\n')
  expect(await answer).toBe(false)
  expect(out.written()).not.toContain('\x1b[')
  const again = terminal(false)
  const yes = new PassThrough()
  const said = ask('Go ahead? [y/N] ', { input: yes, output: again.output })
  yes.write('y\n')
  expect(await said).toBe(true)
})
