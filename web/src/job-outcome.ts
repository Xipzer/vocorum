import type { Job, Progress } from './jobs.ts'
import type { Message } from './api.ts'

// Historical writers sent text alone. A structured job is looked up by
// channel and message independently, before falling back to this text.
export function historicalJobText(message: Pick<Message, 'content' | 'components'>) {
  return message.components?.length ? undefined : message.content
}

export type Outcome = Progress & { state: 'done' | 'failed'; error: string | null; stamp: string | null; cancel?: Job['cancel'] }

export function readMeter(body: string) {
  const meter = /^(-?\d+(?:\.\d+)?) of (\d+(?:\.\d+)?)(?: (.{1,16}?))? · \d{1,3}% [▰▱]{10}(?: · (.*))?$/.exec(body)
  if (!meter || !Number.isFinite(Number(meter[1])) || !Number.isFinite(Number(meter[2])) || Number(meter[2]) <= 0) return null
  return { value: Number(meter[1]), max: Number(meter[2]), unit: meter[3] ?? null, detail: meter[4] ?? null }
}

// A retry can move the job id to another message. Decode the old bot's timed
// report and its compact successor only when the structured job is absent.
export function legacyOutcome(text: string): Outcome | null {
  const match = /^([✓✗]) \*\*([^\n]{1,80}?)\*\* · (?:([^\n]*?) · )?(done|failed)(?: (in|after) (\d+s|\d+m \d+s|\d+h \d+m))?(?:: ([\s\S]+))?$/.exec(text)
  if (!match) return null
  const [, sign, label, body, state, prep, duration, error] = match
  if (!label?.trim() || (error !== undefined && !error.trim())) return null
  const failed = sign === '✗'
  if (failed !== (state === 'failed') || (!failed && error) || (prep && prep !== (failed ? 'after' : 'in'))) return null
  // The old cardText used duration() and kept multiline failures. Its
  // compact successor omits progress and folds whitespace before clipping.
  if (duration) {
    if (!/^(?:[1-5]?\ds|(?:[1-9]|[1-5]\d)m [1-5]?\ds|[1-9]\d*h [1-5]?\dm)$/.test(duration)) return null
    if (body !== undefined && body.split(' · ').some(field => !field.trim())) return null
  } else {
    if (body !== undefined || label !== label.replace(/\s+/g, ' ').trim()) return null
    // A cut at 120 can leave one trailing space.
    if (error && (error.length > 120 || error !== error.replace(/\s+/g, ' ').trimStart() || (error.length < 120 && error.endsWith(' ')))) return null
  }
  const meter = body && readMeter(body)
  return {
    label, state: failed ? 'failed' : 'done', error: error ?? null,
    ...(meter || { value: null, max: null, unit: null, detail: body ?? null }),
    stamp: (failed ? 'Failed' : 'Done') + (duration ? ` ${prep} ${duration}` : ''),
  }
}
