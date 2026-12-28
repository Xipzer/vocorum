// How much of something, drawn: white, or on the one scale of green, amber and red where it fills up towards something bad.
// styles/68-measures.css has the rules of the colours and works them out. What stands around it says the number, so none of
// these is heard.

import { useId, type CSSProperties } from 'react'

/** What there is to measure. Those that fill up are named in the sheet; `share` is a part of a whole that is neither good nor bad. */
export type Measure = 'speed' | 'context' | 'memory' | 'cpu' | 'gpu' | 'disk' | 'first' | 'cache' | 'session' | 'week' | 'spend' | 'share'

/** What a drawing takes its size or its place from, as the sheet reads it. */
export const sized = (by: Record<`--${string}`, number>) => by as CSSProperties
const share = (part: number) => Math.min(1, Math.max(0, part))

/** Lying. `part`: 0 to 1; null: not known, or nothing in it. `of`: what it measures, where nothing around it says so. `thin`: it
 *  goes with a number in a list or a cell. `late`: to be full is normal here, so its colours come later. */
export const MeasureBar = ({ part, of, thin, late }: { part: number | null; of?: Measure; thin?: boolean; late?: boolean }) => (
  <span className="measure-bar" data-measure={of} data-late={late || undefined} data-none={!part || undefined} data-thin={thin || undefined} aria-hidden="true"><i style={sized({ '--part': share(part ?? 0) })} /></span>
)

/** Where the scale turns, as in the sheet: a line's colours go by height, and those of a picture cannot read it there. */
const TURNS = [0.65, 0.8, 0.95]
/** How it went, a line: `values` from 0 to 100. */
export function Spark({ values }: { values: number[] }) {
  const w = 72
  const h = 20
  const colours = useId()
  // Its room is there from the first number on; a line needs two.
  const pts = values.length < 2 ? '' : values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(100, v) / 100) * h}`).join(' ')
  return (
    <svg className="db-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {pts && <><linearGradient id={colours} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={h} y2="0">{TURNS.map((at) => <stop key={at} offset={at} />)}</linearGradient>
      <polyline points={`0,${h} ${pts} ${w},${h}`} className="db-spark-fill" fill={`url(#${colours})`} />
      <polyline points={pts} className="db-spark-line" stroke={`url(#${colours})`} /></>}
    </svg>
  )
}
