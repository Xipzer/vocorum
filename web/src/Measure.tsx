// How much of something, drawn in the hue of its measure: styles/68-measures.css has the rules of the colours. What stands
// around it says the number, so none of these is heard.

import type { CSSProperties } from 'react'

/** What there is to measure, by the list that stands with the tokens (styles/01-tokens-base.css). */
export type Measure = 'speed' | 'context' | 'memory' | 'cpu' | 'gpu' | 'disk' | 'first' | 'cache' | 'session' | 'week' | 'spend'

/** What a drawing takes its size or its place from, as the sheet reads it. */
export const sized = (by: Record<`--${string}`, number>) => by as CSSProperties
const share = (part: number) => Math.min(1, Math.max(0, part))

/** Lying. `part`: 0 to 1; null: not known, or nothing in it. `of`: what it measures, where nothing around it says so. `thin`: it
 *  goes with a number in a list or a cell. */
export const MeasureBar = ({ part, of, thin }: { part: number | null; of?: Measure; thin?: boolean }) => (
  <span className="measure-bar" data-measure={of} data-none={!part || undefined} data-thin={thin || undefined} aria-hidden="true"><i style={sized({ '--part': share(part ?? 0) })} /></span>
)

/** How it went, a line: `values` from 0 to 100. */
export function Spark({ values }: { values: number[] }) {
  const w = 72
  const h = 20
  // Its room is there from the first number on; a line needs two.
  const pts = values.length < 2 ? '' : values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(100, v) / 100) * h}`).join(' ')
  return (
    <svg className="db-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {pts && <><polyline points={`0,${h} ${pts} ${w},${h}`} className="db-spark-fill" />
      <polyline points={pts} className="db-spark-line" /></>}
    </svg>
  )
}
