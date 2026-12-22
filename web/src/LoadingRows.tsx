// Discord's placeholder for messages on their way (f-09): an avatar, a name, lines of text and now and
// then a picture. A width is in px, or a share of the row where the panel is narrow.
type Line = number | `${number}%` | 'block'
export type OutlineRow = { name: number; lines: readonly Line[] }

/** `label` is what a screen reader hears: it is text, for a label alone is not read out when the
 *  rows arrive. */
export function LoadingRows({ rows, label, className = '' }: { rows: readonly OutlineRow[]; label: string; className?: string }) {
  return (
    <div className={`loading-rows ${className}`.trim()} role="status" aria-label={label}>
      <span className="visually-hidden">{label}</span>
      {rows.map((row, i) => (
        <div key={i} className="skeleton-message" aria-hidden="true">
          <i className="skeleton-avatar" />
          <i className="skeleton-bar name" style={{ width: row.name }} />
          {row.lines.map((w, j) => (w === 'block'
            ? <i key={j} className="skeleton-block" />
            : <i key={j} className="skeleton-bar" style={{ width: w }} />))}
        </div>
      ))}
    </div>
  )
}

// The loading mark: Vocorum's V draws itself, then flips left and right. The one sign that something small
// is on its way (tests/loading-words.test.ts): `label` is only heard, as LoadingRows' is. At its full
// size, for a whole page, it has the theme's colour; smaller, inside a menu or a panel, it is grey.
export function LoadingMark({ size = 56, label = 'Loading' }: { size?: number; label?: string }) {
  return (
    <span className={`loading-mark${size < 56 ? ' quiet' : ''}`} role="status" aria-label={label} style={{ width: size, height: size }}>
      <span className="visually-hidden">{label}</span>
      <svg className="mark" viewBox="0 0 48 48" aria-hidden="true">
        <path className="mark-v" d="M12 14 24 34 36 14" />
      </svg>
    </span>
  )
}
