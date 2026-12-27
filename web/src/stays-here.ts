// What a browser keeps for the hub's address and the hub does not have: messages and voice notes still to go, those that
// failed, and drafts. Asked before that address ends for this browser (EveryBrowser.tsx).
import { fileDraftKeys } from './voiceDraft.ts'
import { writer } from './input-owner.ts'
import { drain, unsentHere } from './outbox.ts'
import { sendHeld } from './unsent.ts'
import { notesHere, resumeVoice } from './voice-outbox.ts'

/** `waits`: messages that can still go. `failed`: those the hub refused. `drafts`: chats with words or files in the box,
 *  unsent recordings, and edits and commands he has not finished. */
export type StaysHere = { waits: number; failed: number; drafts: number }

export async function staysHere(): Promise<StaysHere> {
  const typed = unsentHere(), notes = await notesHere(), me = writer(), drafts = new Set<string>()
  const kinds = [`draft:${me}:`, `outbox:edit:${me}:`, `outbox:command:${me}:`]
  for (const box of [localStorage, sessionStorage]) for (const key of Object.keys(box)) if (kinds.some((kind) => key.startsWith(kind)) && box.getItem(key)?.trim()) drafts.add(key.replace(/:typing$/, ''))
  for (const key of await fileDraftKeys().catch(() => [])) if (key.startsWith(kinds[0]!)) drafts.add(key)
  return { waits: typed.waits + notes.waits, failed: typed.failed + notes.failed, drafts: drafts.size + notes.unsent }
}

/** Sends what waits, also what waited for his press, and says what is left once all of it has gone or `ms` are over. */
export async function sendWhatWaits(ms: number): Promise<StaysHere> {
  const until = performance.now() + ms
  let left = await staysHere()
  if (!left.waits) return left
  sendHeld()
  void drain()
  void resumeVoice(true)
  while (left.waits && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    left = await staysHere()
  }
  return left
}
