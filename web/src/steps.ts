// Kimaki's tool lines, which the chat folds into "N steps". Kimaki writes them as subtext
// ("-# ┣ shell …", "-# ◼︎ edit …", "-# thinking"); before September 2026 it wrote the same
// lines without "-# " ("┣ bash …"). A failed tool is "⨯ shell …" in either form.
// A thought is a step too: "-# thinking · 12s · <headline>" while the model reasons, edited
// once to "-# thought · 34s · <headline>" (or "-# thought · 34s") when it ends.

import type { Message } from './api.ts'
import { plain } from './text.ts'

const MARK = /^(┣|◼︎|◼|■|⨯)\s*/
const TOOL_LINE = /^(-# (.*(┣|◼︎|◼|■)|\s*⨯\s|\s*\*?_?(thinking\b|thought\s*·\s*\d))|(┣|◼︎|◼|■|⨯)\s)/
const THOUGHT = /^-#\s*[*_]{0,2}(thinking\b|thought(?=\s*·\s*\d))(.*)$/

// One line of Kimaki's: a tool line or a thought.
export const isToolLine = (line: string) => TOOL_LINE.test(line)

// A bot message made only of tool lines.
export function isToolOnly(m: Message) {
  if (!m.author.bot || m.attachments.length || m.components?.length || m.embeds.length || !m.content) return false
  const lines = m.content.split('\n').filter((l) => l.trim())
  return lines.length > 0 && lines.every((l) => TOOL_LINE.test(l))
}

// The tool lines of a run, all as subtext so older lines look like current ones, each with the
// message it is in (a thought's reasoning is kept by its message).
export function stepEntries(messages: Message[]) {
  return messages.flatMap((m) => m.content.split('\n').filter((l) => l.trim()).map((l) => ({ line: l.startsWith('-# ') ? l : `-# ${l}`, id: m.id })))
}

export function stepLines(messages: Message[]) {
  return stepEntries(messages).map((s) => s.line)
}

// A tool line without its subtext marker and glyph: "shell _Build the docs_".
export function stepText(line: string) {
  return plain(line.replace(/^-#\s*/, '').replace(MARK, ''))
}

export type ThoughtStep = { live: boolean; seconds: number | null; headline: string }

// A thinking or thought line read into its parts; null for any other line.
// "-# thought · 34s · Check the cache" is { live: false, seconds: 34, headline: 'Check the cache' }.
export function thoughtStep(line: string): ThoughtStep | null {
  const m = THOUGHT.exec(line.trim())
  if (!m) return null
  const rest = m[2]!.replace(/[*_]+$/, '').trim()
  const parts = rest.startsWith('·') ? rest.slice(1).split('·').map((p) => p.trim()) : [rest.replace(/^[.…:\s]+/, '')]
  const time = /^(\d+)\s*s$/.exec(parts[0] ?? '')
  return { live: m[1] === 'thinking', seconds: time ? Number(time[1]) : null, headline: plain((time ? parts.slice(1) : parts).filter(Boolean).join(' · ')) }
}
