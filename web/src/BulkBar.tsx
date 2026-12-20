// The bar under a list while rows are picked: how many, the actions for all of them, and a way
// out. The same dock as Select messages (.selection-dock), so the two keep one look.

import { bulkActions, selection, useSelection, type BulkKind } from './bulk.ts'
import { Icon } from './icons.tsx'
import { useLayer } from './layers.ts'
import { below, type SheetSpec } from './Sheet.tsx'
import { focusHome } from './live-rows.ts'

const NOUN: Record<BulkKind, [string, string]> = { threads: ['thread', 'threads'] }

/** `onSheet`: the list's own way to open a menu, so the bar's More is the sheet its rows open
 *  (over the whole window: a sheet left inside the list's column would cover the column only). */
export function BulkBar({ kind, onSheet }: { kind: BulkKind; onSheet: (spec: SheetSpec) => void }) {
  const s = useSelection()
  const active = s.kind === kind && (s.ids.length > 0 || s.touch)
  // Escape ends it, after any menu over it.
  useLayer(active, selection.clear, { late: true })
  if (!active) return null
  const actions = bulkActions(kind, s.ids)
  const shown = actions.filter((a) => a.primary)
  const rest = actions.filter((a) => !a.primary)
  const n = s.ids.length
  return (
    <div className="selection-dock bulk-bar" {...focusHome} data-row-action="" role="region" aria-label={`Selected ${NOUN[kind][1]}`}>
      <div className="selection-controls">
        <strong className="num" role="status">{n ? `${n} selected` : `Select ${NOUN[kind][1]}`}</strong>
        {shown.map((a) => (
          <button key={a.id} className="icon-button" disabled={!n} aria-label={a.label} title={a.label} onClick={(e) => a.run(s.ids, below(e.currentTarget))}>
            <Icon name={a.icon} size={18} />
          </button>
        ))}
        {rest.length > 0 && (
          <button className="icon-button" disabled={!n} aria-label="More" title="More" aria-haspopup="menu" onClick={(e) => {
            const at = below(e.currentTarget)
            onSheet({ at, title: `${n} ${NOUN[kind][n === 1 ? 0 : 1]}`, groups: [rest.map((a) => ({ label: a.label, icon: a.icon, red: a.red, run: () => a.run(selection.get().ids, at) }))] })
          }}>
            <Icon name="more" size={18} />
          </button>
        )}
        <button className="icon-button" aria-label="Clear selection (Esc)" title="Clear selection (Esc)" onClick={selection.clear}>
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  )
}

/** A right-click on a picked row: the selection's actions, as the bar has them. */
export function bulkSheet(kind: BulkKind, at: SheetSpec['at']): SheetSpec {
  const ids = selection.get().ids
  const n = ids.length
  return {
    at,
    title: `${n} ${NOUN[kind][n === 1 ? 0 : 1]}`,
    groups: [
      bulkActions(kind, ids).map((a) => ({ label: a.label, icon: a.icon, red: a.red, run: () => a.run(ids, at!) })),
      [{ label: 'Clear selection', icon: 'close', run: selection.clear }],
    ],
  }
}
