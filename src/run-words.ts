// A run that stopped, or waits to try again, as a line elsewhere says it: a list, an alert, a reminder, Agents.
// The chat keeps the provider's own words. Read from Kimaki's Resume controls alone, ordinary components whose
// custom_id is `run-resume:<attempt>:<cause>`, a model button adding `:<providerID/modelID>`; never from the error text.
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

// "-# retrying in 2m (attempt 3): …", its time written out or as <t:…> markup.
const RETRY = /^\s*(?:-#\s+)?retrying\s+(in \d+[dhms](?: \d+[hms])?)[^(]*\(attempt #?(\d+)\)/

/** `content` as a line elsewhere says it: `components` are the message's, parsed or as stored. Only a bot's message has any,
 *  and one that has no text of its own says theirs. */
export const runWords = (components: unknown, content: string) => stopWords(components, content) ?? modelWords(messageWords({ content, components }))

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
  return retry ? `Trying again ${retry[1]} (attempt ${retry[2]}).` : WORDS[cause]
}
