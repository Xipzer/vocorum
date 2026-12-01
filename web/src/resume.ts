// Kimaki's Resume controls on a run that died on an error. They are ordinary components whose
// custom_id is `run-resume:<attempt>:<cause>`, a model button adding `:<providerID/modelID>`;
// the blocked cause may come as a select whose option values are model refs. The row reads
// the cause from the custom_id alone, never from the error text.

import type { Component, Message } from './api.ts'

export type ResumeCause = 'network' | 'blocked' | 'login' | 'request'
export type ResumeControl = { attempt: string; cause: ResumeCause; model: string | null }

const CAUSES = new Set<string>(['network', 'blocked', 'login', 'request'])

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
}
const ORDER: ResumeCause[] = ['login', 'blocked', 'request', 'network']

export function resumeCause(controls: Component[]): ResumeCause {
  const causes = new Set(controls.map((c) => resumeControl(c['custom_id'])!.cause))
  return ORDER.find((cause) => causes.has(cause)) ?? 'network'
}

/** `label`: the button's label, which names the fix a request error gets ("Resume without the image"). */
export function explain(cause: ResumeCause, label?: string) {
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

// Kimaki's retry lines: "-# retrying in 4s (attempt 2): ECONNREFUSED …", or "⬦ … - retrying in 4s (attempt #2)".
const RETRY = /^(-#\s+)?(retrying in \S+ \(attempt #?\d+\)|⬦ .* - retrying in \S+ \(attempt #?\d+\))/
const FAILURE = /^\s*(-#\s+)?[×✗✕❌]\uFE0F?\s/u

export function isRetryOnly(m: Message) {
  if (!m.author.bot || m.attachments.length || m.components?.length || m.embeds.length || !m.content) return false
  return m.content.split('\n').every((l) => !l.trim() || RETRY.test(l.trim()))
}

export const isFailure = (m: Message) => m.author.bot && FAILURE.test(m.content)

/** "retrying in 4s (attempt 11): ECONNREFUSED: …" says ECONNREFUSED: …; the old form says what is before " - retrying". */
export function retryReason(line: string) {
  const l = line.replace(/^-#\s+/, '').trim()
  return (/\(attempt #?\d+\):\s*(.+)$/.exec(l)?.[1] ?? /^⬦\s*(.*?)\s+-\s+retrying in/.exec(l)?.[1] ?? '').trim()
}
