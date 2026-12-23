// A question on the terminal, for every one the CLI asks.

import readline from 'node:readline/promises'
import type { Readable, Writable } from 'node:stream'

// Bracketed paste off first: a program run before (an interactive installer, say) may have left it
// on, and readline would take its markers for typed text; the shell turns it on again for itself.
export const PASTE_OFF = '\x1b[?2004l'

type Terminal = { input?: Readable; output?: Writable & { isTTY?: boolean } }

export async function typed(question: string, { input = process.stdin, output = process.stdout }: Terminal = {}): Promise<string> {
  if (output.isTTY) output.write(PASTE_OFF)
  const rl = readline.createInterface({ input, output })
  try {
    return (await rl.question(question)).trim()
  } finally {
    rl.close()
  }
}

export async function ask(question: string, { defaultYes = false, ...terminal }: { defaultYes?: boolean } & Terminal = {}): Promise<boolean> {
  const answer = (await typed(question, terminal)).toLowerCase()
  return answer === '' ? defaultYes : answer === 'y' || answer === 'yes'
}
