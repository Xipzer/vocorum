// A yes/no question on the terminal, for every question the CLI asks.

import readline from 'node:readline/promises'
import type { Readable, Writable } from 'node:stream'

// Bracketed paste off first: a program run before (an interactive installer, say) may have left it
// on, and readline would take its markers for typed text; the shell turns it on again for itself.
export const PASTE_OFF = '\x1b[?2004l'

export async function ask(question: string, { defaultYes = false, input = process.stdin, output = process.stdout }: { defaultYes?: boolean; input?: Readable; output?: Writable & { isTTY?: boolean } } = {}): Promise<boolean> {
  if (output.isTTY) output.write(PASTE_OFF)
  const rl = readline.createInterface({ input, output })
  try {
    const answer = (await rl.question(question)).trim().toLowerCase()
    return answer === '' ? defaultYes : answer === 'y' || answer === 'yes'
  } finally {
    rl.close()
  }
}
