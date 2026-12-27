// How full something is: the one bar of Usage (a login's limit, a key's spend), made to stand elsewhere too, and as a sign the ring.

import { stateAt, type PlanState } from './plans.ts'

/** In the hue of what it measures (styles/68-measures.css), amber and red in its place where the bar turns. */
const hued = (measure: 'context', share: number, state: PlanState) => ({ 'data-measure': measure, 'data-none': share ? undefined : '', 'data-wrong': state === 'ok' ? undefined : state === 'close' ? 'warn' : '' })

/** `value` of `max` (a percentage without one). `value: null` is not measured, and draws nothing: an empty bar means
 *  none of it is used. The colour is that of its `measure`, grey without one, amber from 80%, and red only at the end; `tone` is
 *  for a caller that knows better (a login may be stopped at 40%). `label` says what it measures where the words beside it do not. */
export function UsageBar({ value, max = 100, measure, tone, marks, label, className }: { value: number | null; max?: number; measure?: 'context'; /** Where his own limits stand. */ marks?: number[]; tone?: PlanState; label?: string; className?: string }) {
  if (value === null || !Number.isFinite(value) || !(max > 0)) return null
  const share = Math.max(0, Math.min(100, (value / max) * 100)), state = tone ?? stateAt(share)
  return (
    <span className={`usage-bar ${state}${className ? ` ${className}` : ''}`} {...(measure && hued(measure, share, state))}
      {...(label ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': value, 'aria-valuetext': `${Math.round(share)}%` } : { 'aria-hidden': true })}>
      <i style={{ width: `${share}%` }} />
      {marks?.map((at) => <b key={at} style={{ left: `${at}%` }} />)}
    </span>
  )
}

/** The same in an icon's place, beside words that say how much: a ring. */
export function UsageRing({ value, measure }: { value: number; measure: 'context' }) {
  const share = Math.max(0, Math.min(100, value))
  return (
    <svg className="usage-ring" {...hued(measure, share, stateAt(share))} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="7.75" />
      <circle cx="12" cy="12" r="7.75" pathLength="100" strokeDasharray={`${share} 100`} transform="rotate(-90 12 12)" />
    </svg>
  )
}
