// A question on the terminal, for every one the CLI asks.

import readline from 'node:readline/promises'
import { Writable, type Readable } from 'node:stream'

// Bracketed paste off first: a program run before (an interactive installer, say) may have left it
// on, and readline would take its markers for typed text; the shell turns it on again for itself.
export const PASTE_OFF = '\x1b[?2004l'

type Terminal = { input?: Readable; output?: Writable & { isTTY?: boolean } }

// The question alone, not what is typed after it.
const silent = (question: string, output: Writable) => new Writable({ write: (chunk, _, done) => { if (String(chunk) === question) output.write(chunk); done() } })

/** secret: what is typed is not shown. */
export async function typed(question: string, { input = process.stdin, output = process.stdout, secret = false }: Terminal & { secret?: boolean } = {}): Promise<string> {
  if (output.isTTY) output.write(PASTE_OFF)
  const rl = readline.createInterface(secret ? { input, output: silent(question, output), terminal: output.isTTY === true && 'isTTY' in input && input.isTTY === true } : { input, output })
  try {
    // At the end of what is typed no answer comes any more, and Node would end without a word.
    const over = new Promise<never>((_, reject) => rl.once('close', () => reject(new Error('Nothing was typed.'))))
    over.catch(() => {})
    return (await Promise.race([rl.question(question), over])).trim()
  } finally {
    rl.close()
    if (secret) output.write('\n')
  }
}

export async function ask(question: string, { defaultYes = false, ...terminal }: { defaultYes?: boolean } & Terminal = {}): Promise<boolean> {
  const answer = (await typed(question, terminal)).toLowerCase()
  return answer === '' ? defaultYes : answer === 'y' || answer === 'yes'
}
