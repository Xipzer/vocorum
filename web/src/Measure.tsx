// How much of something, drawn in the hue of its measure: styles/68-measures.css has the rules of the colours. What stands
// around it says the number, so none of these is heard.

import type { CSSProperties, ReactNode } from 'react'

/** What there is to measure, each in a hue of its own (styles/68-measures.css). */
export type Measure = 'speed' | 'context' | 'memory' | 'cpu' | 'gpu' | 'disk' | 'first' | 'cache'

/** What a drawing takes its size or its place from, as the sheet reads it. */
export const sized = (by: Record<`--${string}`, number>) => by as CSSProperties
const share = (part: number) => Math.min(1, Math.max(0, part))

/** Lying. `part`: 0 to 1; null: not known, or nothing in it. `of`: what it measures, where nothing around it says so. `thin`: it
 *  goes with a number in a list or a cell. `scale`: it is a speed, and each place on it has its own colour. */
export const MeasureBar = ({ part, of, thin, scale }: { part: number | null; of?: Measure; thin?: boolean; scale?: boolean }) => (
  <span className="measure-bar" data-measure={of} data-none={!part || undefined} data-thin={thin || undefined} data-scale={scale || undefined} aria-hidden="true"><i style={sized({ '--part': share(part ?? 0) })} /></span>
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

/** The ground of a sign, or of one of the drawings below. `none`: what it stands for is not known. */
export const MeasureTile = ({ none, children }: { none?: boolean; children?: ReactNode }) => <span className="measure-tile" data-none={none || undefined} aria-hidden="true">{children}</span>

const Drawn = ({ children }: { children: ReactNode }) => <svg className="drawn" viewBox="0 0 40 40">{children}</svg>
const RING = 'M20 9a11 11 0 1 1 0 22a11 11 0 1 1 0-22', OPEN = 'M12.2 28.8A11 11 0 1 1 27.8 28.8'
/** How far round: a ring for a share of a whole, an open one for a place between the least and the most. */
export function TileRound({ part, open }: { part: number; open?: boolean }) {
  const d = open ? OPEN : RING
  return <Drawn><path className="track" d={d} pathLength={100} />{part > 0 && <path className="part" d={d} pathLength={100} strokeDasharray={`${(share(part) * 100).toFixed(1)} 200`} />}</Drawn>
}
/** The last five, side by side, the most of them as high as there is room. */
export function TileBars({ of }: { of: number[] }) {
  const five = of.slice(-5), most = Math.max(...five), left = 20 - (five.length * 5 - 1.5) / 2
  if (!five.length) return <Drawn>{[0, 1, 2, 3, 4].map((i) => <rect key={i} className="well" x={8.25 + i * 5} y={27} width={3.5} height={3} rx={1.5} />)}</Drawn>
  return <Drawn>{five.map((n, i) => { const high = Math.max(3, (n / most) * 20); return <rect key={i} x={left + i * 5} y={30 - high} width={3.5} height={high} rx={1.75} /> })}</Drawn>
}
/** How much of all it may be: so many of five lights, from the lowest up. */
export const TileLights = ({ part }: { part: number }) => <Drawn>{[0, 1, 2, 3, 4].map((i) => <rect key={i} className={i < Math.ceil(share(part) * 5) ? undefined : 'well'} x={12} y={27 - i * 4.75} width={16} height={3} rx={1.5} />)}</Drawn>
