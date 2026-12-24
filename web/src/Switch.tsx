import { haptic } from './haptics.ts'
import { useItemNote } from './item-note.ts'
import { useWish } from './wish.ts'

// The settings switch. Kept apart from SettingsKit so menus can use it without the store.
// `decorative`: only its look, inside a row that is itself the control (a sheet row).
// `why`: why it cannot be changed now. A switch off for a reason says it (its tooltip, and what a
// screen reader reads with it), stays reachable by Tab, and a press on it is told to `onBlocked`
// (the row then shows the reason) instead of doing nothing.
// `saving`, or an `onChange` that returns a promise: he, or a switch beside it, has just chosen and the hub has not answered.
// It goes where he put it at once (wish.ts), takes no second press, and keeps its look and the keyboard; only an answer that
// takes long quiets it (settings.css).
// `sure`: who can see something hangs on it, so it says On only once the hub has done it, and is quiet from the press on.
export function Switch({ label, checked: kept, sure, disabled, saving, onChange, decorative, why, onBlocked }: { label: string; checked: boolean; sure?: boolean; disabled?: boolean; saving?: boolean; onChange?: (on: boolean) => unknown; decorative?: boolean; why?: string | null; onBlocked?: () => void }) {
  const note = useItemNote()
  const { value, held, pressed, choose } = useWish(kept, onChange, saving), checked = sure ? kept : value
  if (decorative) return <i className={`settings-switch${checked ? ' on' : ''}`} aria-hidden="true" />
  if (disabled && why) return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-disabled="true" aria-describedby={note} aria-description={why} title={why} onClick={() => onBlocked?.()} />
  return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-describedby={note} disabled={disabled} aria-disabled={held || undefined} data-saving={held ? (sure && pressed ? 'sure' : true) : undefined} onClick={() => { if (held) return; choose(!checked); haptic('light') }} />
}
