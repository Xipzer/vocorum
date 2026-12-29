// Kimaki's Resume controls on a run that died on an error (src/run-words.ts reads their ids). The blocked cause may come
// as a select whose option values are model refs. The row reads the cause from the custom_id alone, never from the
// error text. A run waiting a minute or more to retry carries the `wait` cause on its retry line: a "Retry now" button
// and a "Switch model" select with the same id.

import type { Component, Message } from './api.ts'
import { hubNow } from './hub-clock.ts'
import { perMessage, sentAt } from './per-message.ts'
import { plain, timeLeft } from './text.ts'
import { CAUSES, resumeControl, type ResumeCause } from '../../src/run-words.ts'
export { resumeControl, type ResumeCause, type ResumeControl } from '../../src/run-words.ts'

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
  request: 'The model refused the request as sent. The button fixes that and carries on.',
  wait: 'It retries by itself then. Retry now, or carry on with another model.',
  account: 'Out of credit or at its limit. Resume once that has changed, or pick another model.',
  model: 'This model is not available. Pick another model to carry on.',
}

/** Whether the controls belong to a run that is waiting to retry: still alive, not failed. */
export const isWaiting = (controls: Component[]) => controls.some((c) => resumeControl(c['custom_id'])?.cause === 'wait')

export function resumeCause(controls: Component[]): ResumeCause {
  const causes = new Set(controls.map((c) => resumeControl(c['custom_id'])!.cause))
  return CAUSES.find((cause) => causes.has(cause)) ?? 'network'
}

/** `label`: the button's label, which names the fix a request error gets ("Resume without the image"). */
export function explain(cause: ResumeCause, label?: string, waiting = false) {
  if (cause === 'login' && waiting) return "The model's login expired. Log in again, then Retry now, or carry on with another model."
  return cause === 'request' && label ? `The model refused the request as sent. “${label}” fixes that and carries on.` : EXPLAIN[cause]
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

const OVER = 60 * 60_000
/** A wait whose hour is long past. In a chat that went on after it, its bot left the controls standing: nothing retries any more. */
export const waitOver = (content: string, controls: Component[], now = hubNow()) => {
  const at = isWaiting(controls) ? waitLine(content.split('\n')[0] ?? '')?.at : null
  return at != null && now - at > OVER
}

/** How long until a retry, short: "in 39m", "in 2h 39m", "in 2d 11h"; "now" once due. */
// Long past, nothing tried again: the computer that would have is off, or its agent is.
export const waitFor = (ms: number) => ms < -120_000 ? 'overdue' : ms <= 0 ? 'now' : ms < 60_000 ? 'in under a minute' : `in ${timeLeft(ms)}`

const FAILURE = /^\s*(-#\s+)?[×✗✕❌]\uFE0F?\s/u

export const isRetryOnly = perMessage((m) => {
  if (!m.author.bot || m.attachments.length || m.components?.length || m.embeds.length || !m.content) return false
  return m.content.split('\n').every((l) => !l.trim() || RETRY.test(l.trim()))
})

// Tries that failed with the next one seconds away. A long wait has a row of its own (SettledWait).
const isTry = perMessage((m) => isRetryOnly(m) && !m.content.split('\n').some((l) => waitLine(l)))

/** The failed tries that nothing is to be said of any more, by id: the agent went on, or its run is over. Those right
 *  before the failure they led to stay with it, and while the run is `working` so do the newest, for the one line that
 *  says it is trying. `aside`: a line that is not the agent's own going on. */
export function triesOver(list: Message[], working: boolean, same: (a: Message, b: Message) => boolean, aside: (m: Message) => boolean): ReadonlySet<string> {
  const over = new Set<string>()
  if (!list.some(isTry)) return over
  const spoke: Message[] = []
  let led: boolean = false, tries: boolean = false
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]!, next = list[i + 1]
    const joined = Boolean(next && same(next, m))
    led = joined && isRetryOnly(m) && (led || Boolean(isFailure(next!)))
    if (isTry(m)) {
      tries = !led && ((joined && tries) || (working && !spoke.some((s) => same(s, m))))
      if (!led && !tries) over.add(m.id)
    } else tries = false
    if (m.author.bot && !aside(m) && !spoke.some((s) => same(s, m))) spoke.push(m)
  }
  return over
}

/** When the tries that the run is still at began to fail; null when its agent has gone on since. */
export function tryingSince(list: Message[], same: (a: Message, b: Message) => boolean, aside: (m: Message) => boolean): number | null {
  const last = list.findLast(isTry)
  let since: number | null = null
  for (let i = list.length - 1; last && i >= 0; i--) {
    const m = list[i]!
    if (!same(m, last) || aside(m)) continue
    if (!isTry(m)) break
    since = sentAt(m)
  }
  return since
}

export const isFailure = (m: Message) => m.author.bot && !m.author.writer?.friend && FAILURE.test(m.content)

// A run that ended because of his AI plan, in OpenCode's or a provider's own words, which Kimaki passes on with no
// control of its own. `free`: its free model takes no more, often the first answer a new hub gets, before he has signed
// in to anything. `key`, `signin`: the provider refused it (Anthropic, OpenAI, Google, xAI, OpenRouter). `model`: OpenCode
// has no such model, as its provider is not signed in there (any more) or the model is gone.
export type PlanCause = 'free' | 'key' | 'signin' | 'model'
const PLAN: [PlanCause, RegExp][] = [
  ['free', /^Free usage limit reached\b/i],
  ['signin', /^(?:\S+: )?invalid bearer token\b/i],
  ['key', /^(?:\S+: )?(?:invalid x-api-key|incorrect api key provided|api key not valid|no auth credentials found)\b|^User not found\.?$/i],
  ['model', /^Model unavailable: \S+$/i],
]
/** What the agent wrote under a failure that a later run took up ("Resumed on Claude Sonnet by the new sign-in"): nothing is left to do there. */
export const wentOn = (content: string): string | null => /^-# ((?:Resumed\b|A newer run started).*)$/m.exec(errorText(content).more)?.[1] ?? null

export function planCause(m: Message): PlanCause | null {
  if (!isFailure(m)) return null
  const { error } = errorText(m.content)
  return PLAN.find(([, words]) => words.test(error))?.[0] ?? null
}

export type Unheard = { retry: Component; /** The hub was asked too: it can be done on its computer (src/voice-notes.ts). */ offer: boolean; /** What went wrong, where it was not for want of a plan. */ why: string | null; /** A long one: its text comes by itself. */ comes: boolean }
/** A voice note that did not become text, with the agent's Retry under it; null under any other message. */
export const unheard = perMessage((m): Unheard | null => {
  if (!isFailure(m)) return null
  const retry = m.components?.flatMap((row) => (row['components'] as Component[] | undefined) ?? []).find((c) => String(c['custom_id']).startsWith('voice_retry:'))
  const { error } = errorText(m.content)
  const hub = /^Transcription API returned 422: (.+)$/.exec(error)?.[1]
  const offer = !!hub?.startsWith('No AI plan can listen')
  // Without a plan the agent asks kimaki.dev, which no hub lets it reach.
  if (!retry || !(hub || /^Voice transcription needs |kimaki\.dev transcription not reachable/.test(error))) return null
  return { retry, offer, why: offer || !hub ? null : hub, comes: !!hub?.startsWith('This is a long note') }
})

/** "retrying in 4s (attempt 11): ECONNREFUSED: …" says ECONNREFUSED: …; the old form says what is before " - retrying". */
export function retryReason(line: string) {
  const l = line.replace(/^-#\s+/, '').trim()
  return plain((/\(attempt #?\d+\):\s*(.+)$/.exec(l)?.[1] ?? /^⬦\s*(.*?)\s+-\s+retrying in/.exec(l)?.[1] ?? '').trim())
}
