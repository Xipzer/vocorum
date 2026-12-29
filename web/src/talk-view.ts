// What a thread's talk shows (Talk.tsx), read from this device's call and the thread's messages:
// the figure's phase and words, what he said last (his newest talk message) and what the agent has
// answered since (its text only: no tool lines, no subtext, code as "Code omitted."), and the agent.

import type { Message } from './api.ts'
import type { FigurePhase } from './VoiceFigure.tsx'
import { isToolLine } from './steps.ts'
import { plain } from './text.ts'
import { hideSpoilers } from '../../src/spoiler-text.ts'
import { RUN_FOOTER } from '../../src/thread-model.ts'

export type TalkView = { phase: FigurePhase; label: string; sub: string | null; heard: string | null; said: string | null; ended: boolean; steps: number; agentId: string | null; agentName: string | null; /** `sub` is a tip, not a state. */ teaches?: boolean; /** `heard` is not sent yet. */ open?: boolean }

export type TalkInput = {
  messages: Message[]
  meId: string
  botId: string | null
  connecting: boolean
  /** The line broke, and comes back */
  again?: boolean
  /** What he says meanwhile is kept for it. */
  keeps?: boolean
  meSpeaking: boolean
  botSpeaking: boolean
  mute: boolean
  deaf: boolean
  listenOnly: boolean
  /** `soon`: it hears him in a moment, and what he says is kept until then; `opens`: the same, as the call has just begun.
   *  `not`: it is lost. */
  hears?: 'yes' | 'opens' | 'soon' | 'not'
  /** What he has said that is not sent yet, and whether he holds it open. */
  open?: { text: string; held: boolean } | null
  /** Why nobody answers now: "Desk is asleep or off" (computer-away.ts). */
  away?: string | null
  // The thread's newest message when this talk began: his turns before it were another talk's.
  after?: string | null
}

const newer = (a: string, b: string) => (a.length !== b.length ? a.length > b.length : a > b)

// A run that could not go on: "-# ✗ Free usage limit reached. …".
const FAILED = /^-# ✗\s+(.*)$/

/** The agent's words of a message: code as "Code omitted.", tool lines and subtext left out. */
export function agentWords(content: string): { text: string; steps: number; ended: boolean } {
  let steps = 0
  let ended = false
  const out: string[] = []
  let fence = false
  for (const line of hideSpoilers(content).split('\n')) {
    if (/^\s*```/.test(line)) {
      if (!fence) out.push('Code omitted.')
      fence = !fence
      continue
    }
    if (fence) continue
    if (!line.trim()) continue
    if (isToolLine(line)) steps++
    else if (RUN_FOOTER.test(line)) ended = true
    else if (FAILED.test(line)) {
      ended = true
      out.push(`It could not go on: ${plain(FAILED.exec(line)![1]!)}`)
    }
    else if (!line.startsWith('-# ')) out.push(plain(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')))
  }
  return { text: out.join('\n'), steps, ended }
}

export function talkView(i: TalkInput): TalkView {
  const at = i.messages.findLastIndex((m) => m.author.id === i.meId && m.talk && (!i.after || newer(m.id, i.after)))
  const heard = at >= 0 ? i.messages[at]!.content : null
  let said = ''
  let steps = 0
  let ended = false
  let agentId: string | null = null
  // Before his first turn there is nothing to caption. The answer is the first agent's to reply: another
  // bot in the thread is not its voice.
  for (const m of at < 0 ? [] : i.messages.slice(at + 1)) {
    // Nor is what another agent wrote to this one.
    if (!m.author.bot || m.author.writer || m.author.id === i.botId || (agentId && m.author.id !== agentId)) continue
    agentId = m.author.id
    const w = agentWords(m.content)
    steps += w.steps
    ended ||= w.ended
    if (w.text) said = said ? `${said}\n${w.text}` : w.text
  }
  const agent = (agentId ? i.messages.findLast((m) => m.author.id === agentId) : i.messages.findLast((m) => m.author.bot && m.author.id !== i.botId))?.author
  const base = { heard, said: said || null, ended, steps, agentId: agent?.id ?? null, agentName: agent ? (agent.global_name ?? agent.username) : null }
  const waiting = heard !== null && !ended
  if (i.connecting) return { ...base, phase: 'offline', label: i.again ? 'Reconnecting' : 'Connecting', sub: i.again && i.keeps ? 'What you say is kept' : null }
  if (i.hears && i.hears !== 'yes' && !i.open?.held && !i.botSpeaking && !i.mute && !i.listenOnly) {
    if (i.hears === 'opens') return { ...base, phase: 'offline', label: 'Connecting', sub: null }
    if (i.hears === 'soon') return { ...base, phase: 'offline', label: 'Getting ready', sub: null }
    return { ...base, phase: 'offline', label: 'It does not hear you', sub: 'Talk did not start. Try again later' }
  }
  if (i.open) {
    const his = { ...base, heard: i.open.text, said: null, ended: false, steps: 0, open: true }
    if (i.open.held) return { ...his, phase: 'muted', label: 'On hold', sub: 'Nothing is sent until you resume' }
    if (!i.botSpeaking) return { ...his, phase: i.meSpeaking ? 'listening' : 'ready', label: i.meSpeaking ? 'Hearing you' : 'Listening', sub: null }
  }
  if (i.botSpeaking) return { ...base, phase: 'speaking', label: 'Speaking', sub: i.deaf ? 'Your speaker is off' : null }
  if (i.meSpeaking && !i.mute && !i.listenOnly) return { ...base, phase: 'listening', label: 'Hearing you', sub: null }
  if (waiting && i.away) return { ...base, phase: 'offline', label: i.away, sub: 'It answers when it is back' }
  // Also after "Let me look.": it is at work until its run ends.
  if (waiting) return { ...base, phase: steps || said ? 'working' : 'thinking', label: steps || said ? 'Working' : 'Thinking', sub: steps ? `${steps} step${steps === 1 ? '' : 's'}` : null }
  if (i.deaf) return { ...base, phase: 'muted', label: 'Speaker off', sub: 'You will not hear the reply' }
  if (i.listenOnly) return { ...base, phase: 'muted', label: 'No microphone', sub: 'It cannot hear you' }
  if (i.mute) return { ...base, phase: 'muted', label: 'Muted', sub: 'Hold the mic to talk', teaches: true }
  return { ...base, phase: 'ready', label: 'Listening', sub: null }
}
