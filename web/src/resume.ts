// Kimaki's Resume controls on a run that died on an error. They are ordinary components whose
// custom_id is `run-resume:<attempt>:<cause>`, a model button adding `:<providerID/modelID>`;
// the blocked cause may come as a select whose option values are model refs. The row reads
// the cause from the custom_id alone, never from the error text. A run waiting a minute or more
// to retry carries `run-resume:<attempt>:wait` on its retry line: a "Retry now" button and a
// "Switch model" select with the same id.

import type { Component, Message } from './api.ts'
import { perMessage } from './per-message.ts'

export type ResumeCause = 'network' | 'blocked' | 'login' | 'request' | 'wait' | 'account' | 'model'
export type ResumeControl = { attempt: string; cause: ResumeCause; model: string | null }

const CAUSES = new Set<string>(['network', 'blocked', 'login', 'request', 'wait', 'account', 'model'])

/** `run-resume:a7:blocked:openai/gpt-5.2` is { attempt: 'a7', cause: 'blocked', model: 'openai/gpt-5.2' }; null for any other id. */
export function resumeControl(customId: unknown): ResumeControl | null {
  if (typeof customId !== 'string' || !customId.startsWith('run-resume:')) return null
  const [, attempt, cause, ...rest] = customId.split(':')
  if (!attempt || !cause || !CAUSES.has(cause)) return null
  const model = rest.join(':')
  return { attempt, cause: cause as ResumeCause, model: model || null }
}

const isResume = (c: Component) => (c.type === 2 || c.type === 3) && resumeControl(c['custom_id']) !== null

/** The message's Resume buttons and select, in order, and its other components left as they were. */
export function resumeParts(components: Component[] | undefined): { controls: Component[]; rest: Component[] } | null {
  const controls: Component[] = []
  const rest: Component[] = []
  for (const c of components ?? []) {
    if (c.type !== 1) {
      rest.push(c)
      continue
    }
    const mine = (c['components'] ?? []).filter(isResume)
    const other = (c['components'] ?? []).filter((child: Component) => !isResume(child))
    controls.push(...mine)
    if (other.length) rest.push({ ...c, components: other })
  }
  return controls.length ? { controls, rest } : null
}

// What the row's buttons do, in a line. A login button first means he has not logged in yet;
// after he does, the same line carries a network Resume.
const EXPLAIN: Record<ResumeCause, string> = {
  network: 'Resume carries on the same task; nothing is posted in the chat.',
  blocked: 'The provider blocked this reply. Pick another model to carry on.',
  login: "The model's login expired. Log in again, then Resume here.",
  request: 'The model can’t take the request as it was sent. The button fixes that and carries on.',
  wait: 'It retries by itself then. Retry now, or carry on with another model.',
  account: 'The account is out of credit or at its limit. Resume once it is topped up or has reset, or carry on with another model.',
  model: 'This model is not available. Pick another model to carry on.',
}
const ORDER: ResumeCause[] = ['login', 'wait', 'account', 'model', 'blocked', 'request', 'network']

/** Whether the controls belong to a run that is waiting to retry: still alive, not failed. */
export const isWaiting = (controls: Component[]) => controls.some((c) => resumeControl(c['custom_id'])?.cause === 'wait')

export function resumeCause(controls: Component[]): ResumeCause {
  const causes = new Set(controls.map((c) => resumeControl(c['custom_id'])!.cause))
  return ORDER.find((cause) => causes.has(cause)) ?? 'network'
}

/** `label`: the button's label, which names the fix a request error gets ("Resume without the image"). */
export function explain(cause: ResumeCause, label?: string, waiting = false) {
  if (cause === 'login' && waiting) return "The model's login expired. Log in again, then Retry now, or carry on with another model."
  return cause === 'request' && label ? `The model can’t take the request as it was sent. “${label}” fixes that and carries on.` : EXPLAIN[cause]
}

/** The error line and anything the bot wrote under it: "-# ✗ ECONNREFUSED: …" is "ECONNREFUSED: …". */
export function errorText(content: string): { error: string; more: string } {
  const [first = '', ...rest] = content.split('\n')
  return { error: first.replace(/^\s*(-#\s+)?[×✗✕❌]\uFE0F?\s*/u, '').trim(), more: rest.join('\n').trim() }
}

/** What a Resume row shows under its controls: Kimaki's own "-# " lines explain the controls for
 *  Discord, which the row already does, so only other lines stay. */
export const rowMore = (more: string) => more.split('\n').filter((l) => !/^\s*-#\s/.test(l)).join('\n').trim()

// Kimaki's retry lines: "-# retrying in 4s (attempt 2): ECONNREFUSED …", a long wait
// ("-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): …", or its time as <t:…> markup),
// or the old "⬦ … - retrying in 4s (attempt #2)".
const RETRY = /^(-#\s+)?(retrying .+? \(attempt #?\d+\)|⬦ .* - retrying in \S+ \(attempt #?\d+\))/
const WAIT_LINE = /^\s*(?:-#\s+)?retrying\s+(.+?)\s+\(attempt #?(\d+)\):\s*(.*)$/

export type WaitLine = {
  /** When it retries, from <t:…> markup; null when the bot wrote the time as text. */
  at: number | null
  /** The time as the bot wrote it, for the text form: "in 58h 39m" and "4 Dec 12:05 UTC". */
  relative: string
  when: string
  attempt: number
  error: string
}

/** A retry line with a wait of a minute or more; null for a short one ("retrying in 9s") or any other line. */
export function waitLine(line: string): WaitLine | null {
  const m = WAIT_LINE.exec(line)
  if (!m) return null
  const [, time, attempt, error] = m as unknown as [string, string, string, string]
  const stamp = /<t:(-?\d+)(?::[tTdDfFR])?>/.exec(time)
  const plain = /^(.+?),\s*at\s+(.+)$/.exec(time)
  if (!stamp && !plain) return null
  return { at: stamp ? Number(stamp[1]) * 1000 : null, relative: plain && !stamp ? plain[1]! : '', when: plain && !stamp ? plain[2]! : '', attempt: Number(attempt), error: error.trim() }
}

/** How long until a retry, short: "in 39m", "in 2h 39m", "in 58h", "in 9 days"; "now" once due. */
export function waitFor(ms: number) {
  if (ms <= 0) return 'now'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 10) return minutes % 60 ? `in ${hours}h ${minutes % 60}m` : `in ${hours}h`
  if (hours < 72) return `in ${hours}h`
  return `in ${Math.round(hours / 24)} days`
}

const FAILURE = /^\s*(-#\s+)?[×✗✕❌]\uFE0F?\s/u

export const isRetryOnly = perMessage((m) => {
  if (!m.author.bot || m.attachments.length || m.components?.length || m.embeds.length || !m.content) return false
  return m.content.split('\n').every((l) => !l.trim() || RETRY.test(l.trim()))
})

export const isFailure = (m: Message) => m.author.bot && FAILURE.test(m.content)

// OpenCode's words when its free model takes no more, which Kimaki passes on with no control of its own.
// It is often the first answer a new hub gets, before he has signed in to anything.
const FREE_LIMIT = /^\s*(?:-#\s+)?[×✗✕❌]\uFE0F?\s*Free usage limit reached\b/iu
export const isFreeLimit = (m: Message) => m.author.bot && FREE_LIMIT.test(m.content)

/** "retrying in 4s (attempt 11): ECONNREFUSED: …" says ECONNREFUSED: …; the old form says what is before " - retrying". */
export function retryReason(line: string) {
  const l = line.replace(/^-#\s+/, '').trim()
  return (/\(attempt #?\d+\):\s*(.+)$/.exec(l)?.[1] ?? /^⬦\s*(.*?)\s+-\s+retrying in/.exec(l)?.[1] ?? '').trim()
}
