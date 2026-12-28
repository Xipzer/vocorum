// How much of something, drawn: on the one scale of green, amber and red where it fills up towards something bad, else in the
// accent or in white. styles/68-measures.css has the rules of the colours and works them out. What stands around it says the
// number, so none of these is heard.

import { useId, type CSSProperties } from 'react'

/** What there is to measure. Those that fill up are named in the sheet; `share` is a part of a whole that is neither good nor bad,
 *  `use` how long or how often. */
export type Measure = 'speed' | 'context' | 'memory' | 'cpu' | 'gpu' | 'disk' | 'first' | 'cache' | 'session' | 'week' | 'spend' | 'share' | 'use'

/** What a drawing takes its size or its place from, as the sheet reads it. */
export const sized = (by: Record<`--${string}`, number>) => by as CSSProperties
const share = (part: number) => Math.min(1, Math.max(0, part))

/** Lying. `part`: 0 to 1; null: not known, or nothing in it. `of`: what it measures, where nothing around it says so. `thin`: it
 *  goes with a number in a list or a cell. `late`: to be full is normal here, so its colours come later. */
export const MeasureBar = ({ part, of, thin, late }: { part: number | null; of?: Measure; thin?: boolean; late?: boolean }) => (
  <span className="measure-bar" data-measure={of} data-late={late || undefined} data-none={!part || undefined} data-thin={thin || undefined} aria-hidden="true"><i style={sized({ '--part': share(part ?? 0) })} /></span>
)

/** How it went, a line: `values` from 0 to 100. All of it has the colour of the last, and so has what is under it, which runs out from
 *  the highest point to the foot. */
export function Spark({ values }: { values: number[] }) {
  const w = 72
  const h = 20
  const under = useId()
  const y = (v: number) => h - share(v / 100) * h
  // Its room is there from the first number on; a line needs two.
  const pts = values.length < 2 ? '' : values.map((v, i) => `${(i / (values.length - 1)) * w},${y(v)}`).join(' ')
  return (
    <svg className="db-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={sized({ '--part': share((values.at(-1) ?? 0) / 100) })} aria-hidden="true">
      {pts && <><linearGradient id={under} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={y(Math.max(...values))} y2={h}><stop /><stop offset="1" stopOpacity="0" /></linearGradient>
      <polyline points={`0,${h} ${pts} ${w},${h}`} className="db-spark-fill" fill={`url(#${under})`} />
      <polyline points={pts} className="db-spark-line" /></>}
    </svg>
  )
}
