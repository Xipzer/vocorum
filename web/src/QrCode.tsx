import type { CSSProperties } from 'react'
import { qrMatrix } from '../../src/qr.ts'
import { VTile } from './first/Stage.tsx'

// A link as a QR code: one dark-module path, with the standard 4-module quiet zone, and our V in its middle. The V
// has a fifth of its width: level Q gives back what that covers and as much again. Each square is a whole number of
// pixels, however many the link needs.
/** Whether a code can hold it (level Q, version 13). */
export const fitsCode = (text: string) => new TextEncoder().encode(text).length <= 241
export function QrCode({ text, label, bare = false }: { text: string; label: string; /** Without our V: it leads to a page of others. */ bare?: boolean }) {
  const rows = qrMatrix(text, { level: 'Q' })
  const size = rows.length + 8, room = 2 * Math.round(rows.length / 10) + 1, from = (rows.length - room) / 2
  const taken = (at: number) => at >= from && at < from + room
  const d = rows.flatMap((row, y) => row.map((on, x) => (on && (bare || !(taken(x) && taken(y))) ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('')
  return (
    <div className="settings-qr" style={{ '--square': `${Math.ceil(168 / size)}px`, '--squares': size, '--v': room - 1 } as CSSProperties} role="img" aria-label={label}>
      <svg viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"><path d={d} fill="#000" /></svg>
      {!bare && <VTile />}
    </div>
  )
}
