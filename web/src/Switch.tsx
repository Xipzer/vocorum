import { haptic } from './haptics.ts'
import { useItemNote } from './item-note.ts'

// The settings switch. Kept apart from SettingsKit so menus can use it without the store.
// `decorative`: only its look, inside a row that is itself the control (a sheet row).
// `why`: why it cannot be changed now. A switch off for a reason says it (its tooltip, and what a
// screen reader reads with it), stays reachable by Tab, and a press on it is told to `onBlocked`
// (the row then shows the reason) instead of doing nothing.
export function Switch({ label, checked, disabled, onChange, decorative, why, onBlocked }: { label: string; checked: boolean; disabled?: boolean; onChange?: (on: boolean) => void; decorative?: boolean; why?: string | null; onBlocked?: () => void }) {
  const note = useItemNote()
  if (decorative) return <i className={`settings-switch${checked ? ' on' : ''}`} aria-hidden="true" />
  if (disabled && why) return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-disabled="true" aria-describedby={note} aria-description={why} title={why} onClick={() => onBlocked?.()} />
  return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-describedby={note} disabled={disabled} onClick={() => { onChange?.(!checked); haptic('light') }} />
}
