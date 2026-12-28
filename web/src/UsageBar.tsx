// How full something is: the one bar of Usage (a login's limit, a key's spend), made to stand elsewhere too, and as a sign the
// ring. Both are drawn as every measure is (styles/68-measures.css).

import type { Measure } from './Measure.tsx'
import { stateAt, type PlanState } from './plans.ts'

/** In the hue of what it measures, amber and red in its place from where it turns. */
const hued = (measure: Measure | undefined, share: number, state: PlanState) => ({ 'data-measure': measure, 'data-none': !share || undefined, 'data-wrong': state === 'ok' ? undefined : state === 'close' ? 'warn' : '' })

/** `value` of `max` (a percentage without one). `value: null` is not measured, and draws nothing: an empty bar means
 *  none of it is used. It has the hue of what it measures (`measure`; grey without one), amber from 80%, and red only at the
 *  end; `tone` is for a caller that knows better (a login may be stopped at 40%). `label` says what it measures where the
 *  words beside it do not, `said` how much of it, `title` more of that. */
export function UsageBar({ value, max = 100, measure, tone, marks, label, said, title, className }: { value: number | null; max?: number; measure?: Measure; /** Where his own limits stand. */ marks?: number[] | undefined; tone?: PlanState; label?: string; said?: string; title?: string; className?: string }) {
  if (value === null || !Number.isFinite(value) || !(max > 0)) return null
  const share = Math.max(0, Math.min(100, (value / max) * 100)), state = tone ?? stateAt(share)
  return (
    <span className={`usage-bar ${state}${className ? ` ${className}` : ''}`} {...hued(measure, share, state)} title={title}
      {...(label ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': max === 100 ? Math.round(value) : value, 'aria-valuetext': said ?? `${Math.round(share)}%` } : { 'aria-hidden': true })}>
      <i style={{ width: `${share}%` }} />
      {marks?.map((at) => <b key={at} style={{ left: `${at}%` }} />)}
    </span>
  )
}

/** The same in an icon's place, beside words that say how much: a ring. */
export function UsageRing({ value, measure }: { value: number; measure: Measure }) {
  const share = Math.max(0, Math.min(100, value))
  return (
    <svg className="usage-ring" {...hued(measure, share, stateAt(share))} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="7.75" />
      <circle cx="12" cy="12" r="7.75" pathLength="100" strokeDasharray={`${share} 100`} transform="rotate(-90 12 12)" />
    </svg>
  )
}
