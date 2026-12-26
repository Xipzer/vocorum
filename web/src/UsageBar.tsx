// How full something is: the one bar of Usage (a login's limit, a key's spend), made to stand elsewhere too.

import { stateAt, type PlanState } from './plans.ts'

/** `value` of `max` (a percentage without one). `value: null` is not measured, and draws nothing: an empty bar means
 *  none of it is used. The colour is grey, amber from 80%, and red only at the end; `tone` is for a caller that knows
 *  better (a login may be stopped at 40%). `label` says what it measures where the words beside it do not. */
export function UsageBar({ value, max = 100, tone, marks, label, className }: { value: number | null; max?: number; /** Where his own limits stand. */ marks?: number[]; tone?: PlanState; label?: string; className?: string }) {
  if (value === null || !Number.isFinite(value) || !(max > 0)) return null
  const share = Math.max(0, Math.min(100, (value / max) * 100))
  return (
    <span className={`usage-bar ${tone ?? stateAt(share)}${className ? ` ${className}` : ''}`}
      {...(label ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': value, 'aria-valuetext': `${Math.round(share)}%` } : { 'aria-hidden': true })}>
      <i style={{ width: `${share}%` }} />
      {marks?.map((at) => <b key={at} style={{ left: `${at}%` }} />)}
    </span>
  )
}
