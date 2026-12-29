// A run that stopped, or waits to try again, as a line elsewhere says it: a list, an alert, a reminder, Agents.
// The chat keeps the provider's own words. Read from Kimaki's Resume controls alone, ordinary components whose
// custom_id is `run-resume:<attempt>:<cause>`, a model button adding `:<providerID/modelID>`; never from the error text
// (only a try that failed on its way has no control: tryWords).
import { messageWords } from './message-words.ts'
import { modelWords } from './thread-model.ts'

export type ResumeCause = 'network' | 'blocked' | 'login' | 'request' | 'wait' | 'account' | 'model'
export type ResumeControl = { attempt: string; cause: ResumeCause; model: string | null }

// The first of these a message carries is its cause.
const WORDS: Record<ResumeCause, string> = {
  login: 'The model’s login expired.',
  wait: 'Waiting to try again.',
  account: 'Out of credit or at its limit.',
  model: 'The model isn’t available.',
  blocked: 'The provider blocked the reply.',
  request: 'The model couldn’t take the request.',
  network: 'The connection failed.',
}
export const CAUSES = Object.keys(WORDS) as ResumeCause[]

/** `run-resume:a7:blocked:openai/gpt-5.2` is { attempt: 'a7', cause: 'blocked', model: 'openai/gpt-5.2' }; null for any other id. */
export function resumeControl(customId: unknown): ResumeControl | null {
  if (typeof customId !== 'string' || !customId.startsWith('run-resume:')) return null
  const [, attempt, cause, ...rest] = customId.split(':')
  if (!attempt || !CAUSES.includes(cause as ResumeCause)) return null
  return { attempt, cause: cause as ResumeCause, model: rest.join(':') || null }
}

// "-# retrying in 2m (attempt 3): …", its time written out or as <t:…> markup, which every line elsewhere writes out by its reader's clock.
const RETRY = /^\s*(?:-#\s+)?retrying\s+(?:(in \d+[dhms](?: \d+[hms])?)|<t:(\d{1,11}):R>)[^(]*\(attempt #?(\d+)\)/

// A try that failed, with the next one seconds away: "-# retrying in 4s (attempt 2): <the provider's words>", formerly
// "⬦ <the provider's words> - retrying in 4s (attempt #2)". A longer wait has its time after "at" or as <t:…> markup.
const TRY = /^\s*(?:-#\s+)?(?:retrying in [\dhms. ]+ \(attempt #?\d+\)(?::\s*(.*))?|⬦ (.*?) - retrying in \S+ \(attempt #?\d+\))\s*$/
const BUSY = /(?<![\d.,])(?:429|503|529)(?![\d]|[.,]\d)|rate.?limit|per minute limit|too many requests|overloaded|temporarily unavailable|waiting for admission/i
const NO_WAY = /\bE(?:CONN|HOST|NET)[A-Z]+|ETIMEDOUT|ENOTFOUND|EAI\\?_AGAIN|EPIPE|can.t reach|unable to connect|connection (?:lost|error|refused|reset|closed)|(?:socket|websocket)[\w ]* closed|fetch failed|network error/i

/** Why the last try failed, in words anybody knows, and that the next one comes; null for a message that says anything
 *  else. The provider's own words, the seconds and the number of tries stay in the message. */
export function tryWords(content: string): string | null {
  if (!content.includes('retrying in')) return null
  const tries = content.split('\n').filter((l) => l.trim()).map((l) => TRY.exec(l)), m = tries.at(-1)
  if (!m || tries.includes(null)) return null
  const said = m[1] ?? m[2] ?? ''
  return `${BUSY.test(said) ? 'The AI is busy' : NO_WAY.test(said) ? 'No connection to the AI' : 'The AI did not answer'}. Trying again`
}

/** `content` as a line elsewhere says it: `components` are the message's, parsed or as stored. Only a bot's message has any,
 *  and one that has no text of its own says theirs. */
export const runWords = (components: unknown, content: string) => stopWords(components, content) ?? tryWords(content) ?? modelWords(messageWords({ content, components }))

function stopWords(components: unknown, content: string): string | null {
  if (typeof components === 'string') {
    if (!components.includes('run-resume:')) return null
    try { components = JSON.parse(components) } catch { return null }
  }
  if (!Array.isArray(components)) return null
  const found = new Set(components.flatMap((row) => row?.type === 1 && Array.isArray(row.components) ? row.components : []).map((c: any) => resumeControl(c?.custom_id)?.cause))
  const cause = CAUSES.find((c) => found.has(c))
  if (!cause) return null
  const retry = cause === 'wait' ? RETRY.exec(content) : null
  return retry ? `Trying again ${retry[1] ?? `<t:${retry[2]}:f>`} (attempt ${retry[3]}).` : WORDS[cause]
}
