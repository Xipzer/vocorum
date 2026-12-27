// Each red note as it comes up, told to who listens (telemetry.ts): what the app says for a moment (store.ts), the pill of a
// page or a dialog (ErrorPill.tsx), an error in the chat (ErrorNote.tsx) and why a talk ended (Talk.tsx). What did not load is
// none (load-record.ts), nor is a mark on the thing itself: a file's tile, a job's line, the mark beside a message on a phone.

const listeners = new Set<(words: string) => void>()
export function onRedNote(fn: (words: string) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const redNote = (words: string) => { for (const fn of listeners) fn(words) }

// FNV-1a, the last three digits of it.
const digits = (words: string[]) => (new TextEncoder().encode(words.join(' ')).reduce((h, byte) => Math.imul(h ^ byte, 0x01000193), 0x811c9dc5) >>> 0) % 1000

/** What is kept of a note's words: a number under a million, from which they cannot be read, though a guess can be
 *  checked against it. Who has the source finds the sentence by it, counting the same way, so this is not to change. The
 *  first sentence alone counts, as a reason or his own words come after it: three digits are of its first three words and
 *  three of its last two, for with a name in it one end is still as the source has it. The space before those two makes
 *  them count apart where there are no more. */
export function noteNumber(words: string) {
  const first = /^.*?(?=[.!?:](?:\s|$)|$)/s.exec(words.trim())![0].split(/\s+/)
  return digits(first.slice(0, 3)) * 1000 + digits(['', ...first.slice(-2)])
}
