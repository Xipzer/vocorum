import { scanBoard } from '../../src/board-blocks.ts'
import type { Attachment } from './api.ts'

// The hub already authorised this thread and read the bot's local attachment.
// No document body is written to browser storage or fetched from an attachment URL.
export type BoardChoice = { block: string; option: string; user_id: string; at: string }
// A choice the agent has not acknowledged yet (waiting), or did not in time (failed, shown briefly).
export type BoardPending = BoardChoice & { state: 'waiting' | 'failed' }
export type BoardVersion = { v: number; title: string; markdown: string; updated_at: string; open?: boolean; choices?: BoardChoice[]; pending?: BoardPending[] }
// `live.updated_at` says when each live block was written, by block id. `files` holds the thread
// attachments the blocks name, resolved by the hub: a name without an entry has no file.
export type BoardPage = { board: { thread_id: string; message_id: string; machine: string | null; versions: BoardVersion[]; files?: Record<string, Attachment>; messages?: string[]; live?: { v: number; blocks: Record<string, string>; updated_at?: Record<string, string> } } | null; seen_version: number | null }
export type BoardSection = { heading: string; blocks: string[] }

// Keep tables, fences, and nested lists intact for the existing markdown renderer.
// Headings inside a code sample are text, not sections. Empty headings are omitted.
// Fences are found by the scanner the hub uses (scanBoard), so both agree on what a block is.
export function boardSections(source: string): BoardSection[] {
  const sections: BoardSection[] = []
  let section: BoardSection = { heading: '', blocks: [] }, lines: string[] = []
  const flush = () => { if (lines.length) section.blocks.push(lines.join('\n')); lines = [] }
  const end = () => { flush(); if (section.blocks.length) sections.push(section) }
  scanBoard(source.replace(/\r\n?/g, '\n'), (line) => {
    const heading = /^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(line)
    if (heading) { end(); section = { heading: heading[1]!.replace(/\s+#+$/, ''), blocks: [] } }
    else if (!line.trim()) flush()
    else {
      if (/^(?:[-*+] |\d+[.)] )/.test(line)) flush()
      lines.push(line)
    }
  }, (fence) => { flush(); section.blocks.push(fence) })
  end(); return sections
}

// Compare occurrences within their section. Duplicate lines count individually;
// losing a fact counts even when the next version adds no text to highlight.
export function boardChanges(before: BoardSection[], after: BoardSection[]) {
  const count = new Map<string, number>(), changed = new Set<string>()
  const linesOf = (s: BoardSection, i: number) => s.blocks[i]!.split('\n').map(l => l.trim()).filter(Boolean).map(l => `${s.heading}\0${l}`)
  for (const s of before) s.blocks.forEach((_, i) => { for (const key of linesOf(s, i)) count.set(key, (count.get(key) ?? 0) + 1) })
  let added = 0
  after.forEach((s, si) => s.blocks.forEach((_, bi) => {
    for (const key of linesOf(s, bi)) {
      const n = count.get(key) ?? 0
      if (n) count.set(key, n - 1)
      else { added++; changed.add(`${si}:${bi}`) }
    }
  }))
  return { added, removed: [...count.values()].reduce((a, n) => a + n, 0), changed }
}

export type BoardCorrection = { thread: string; v: number; quote: string }
export const BOARD_CORRECT = 'vocorum:board-correction'
export const BOARD_UPDATED = 'vocorum:board-update'

// Public todowrite uses [ ] with a suffix for an in-progress item and [-]
// for a cancelled one. A cancelled item must never look active.
export function boardTask(line: string) {
  const m = /^\s*[-*] \[([ xX>~-])\]\s+([\s\S]+)$/.exec(line)
  if (!m) return null
  const text = m[2]!, mark = m[1]!.toLowerCase()
  const state = mark === 'x' ? 'Done' : mark === '-' ? 'Cancelled' : mark === '>' || mark === '~' || / \(in progress\)$/.test(text) ? 'In progress' : 'Pending'
  return { state, text }
}

// The whole quote goes after the person's existing unsent text: a message has no length limit.
export function correctedDraft(existing: string, { v, quote }: BoardCorrection) {
  return `${existing}${existing ? '\n\n' : ''}Board v${v}:\n${quote.trim().split('\n').map(line => `> ${line}`).join('\n')}\n\nCorrection: `
}

/** What a failed read of a thread's board means. The hub saying it is not there, or not his to
 *  see (404, 403): it is gone, and nothing is shown. The hub away (it restarts after an update,
 *  the network drops): a reconnect, not an error; the board on screen stays and is read again
 *  when the hub is back. Anything else while the hub is there: an error, said in a line, which
 *  never takes away a board already on screen. */
export function boardReadFailure(status: number | null, online: boolean): 'gone' | 'away' | 'error' {
  if (status === 404 || status === 403) return 'gone'
  return online ? 'error' : 'away'
}
