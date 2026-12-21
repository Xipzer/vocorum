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
