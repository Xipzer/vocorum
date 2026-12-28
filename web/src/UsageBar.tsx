// How full something is: the one bar of Usage (a login's limit, a key's spend), made to stand elsewhere too, and as a sign the
// ring. Both are drawn as every measure is (styles/68-measures.css).

import { sized, type Measure } from './Measure.tsx'
import { stateAt, type PlanState } from './plans.ts'

const drawn = (measure: Measure, share: number, late?: boolean, tone?: PlanState) => ({ 'data-measure': measure, 'data-late': late || undefined, 'data-none': !share || undefined, 'data-wrong': tone === 'stopped' ? '' : tone === 'close' ? 'warn' : undefined })

/** `value` of `max` (a percentage without one). `value: null` is not measured, and draws nothing: an empty bar means
 *  none of it is used. Its colour goes by how full it is; `tone` is for a caller that knows it stands worse than that (a login
 *  may be stopped at 40%), `late` for one where to be full is normal. `label` says what it measures where the words beside it do
 *  not, `said` how much of it, `title` more of that. */
export function UsageBar({ value, max = 100, measure, tone, late, marks, label, said, title, className }: { value: number | null; max?: number; measure: Measure; /** Where his own limits stand. */ marks?: number[] | undefined; tone?: PlanState | undefined; late?: boolean; label?: string; said?: string; title?: string; className?: string }) {
  if (value === null || !Number.isFinite(value) || !(max > 0)) return null
  const share = Math.max(0, Math.min(100, (value / max) * 100))
  return (
    <span className={`usage-bar ${tone ?? stateAt(share)}${className ? ` ${className}` : ''}`} {...drawn(measure, share, late, tone)} title={title}
      {...(label ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': max === 100 ? Math.round(value) : value, 'aria-valuetext': said ?? `${Math.round(share)}%` } : { 'aria-hidden': true })}>
      <i style={sized({ '--part': share / 100 })} />
      {marks?.map((at) => <b key={at} style={{ left: `${at}%` }} />)}
    </span>
  )
}

/** The same in an icon's place, beside words that say how much: a ring. */
export function UsageRing({ value, measure, late }: { value: number; measure: Measure; late?: boolean }) {
  const share = Math.max(0, Math.min(100, value))
  return <span className="usage-ring" {...drawn(measure, share, late)} aria-hidden="true"><i style={sized({ '--part': share / 100 })} /></span>
}
