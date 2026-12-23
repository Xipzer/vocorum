import { useLayoutEffect, useState } from 'react'
import { haptic } from './haptics.ts'
import { useItemNote } from './item-note.ts'

// The settings switch. Kept apart from SettingsKit so menus can use it without the store.
// `decorative`: only its look, inside a row that is itself the control (a sheet row).
// `why`: why it cannot be changed now. A switch off for a reason says it (its tooltip, and what a
// screen reader reads with it), stays reachable by Tab, and a press on it is told to `onBlocked`
// (the row then shows the reason) instead of doing nothing.
// `saving`: he, or a switch beside it, has just chosen and the hub has not answered. It goes where he put it at once, takes no
// second press, and keeps its look and the keyboard; only an answer that takes long quiets it (settings.css).
export function Switch({ label, checked: kept, disabled, saving, onChange, decorative, why, onBlocked }: { label: string; checked: boolean; disabled?: boolean; saving?: boolean; onChange?: (on: boolean) => void; decorative?: boolean; why?: string | null; onBlocked?: () => void }) {
  const note = useItemNote()
  const [wish, setWish] = useState<boolean>()
  useLayoutEffect(() => { if (!saving) setWish(undefined) }, [saving, wish])
  const checked = (saving ? wish : undefined) ?? kept
  if (decorative) return <i className={`settings-switch${checked ? ' on' : ''}`} aria-hidden="true" />
  if (disabled && why) return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-disabled="true" aria-describedby={note} aria-description={why} title={why} onClick={() => onBlocked?.()} />
  return <button type="button" className={`settings-switch${checked ? ' on' : ''}`} role="switch" aria-checked={checked} aria-label={label} aria-describedby={note} disabled={disabled} aria-disabled={saving || undefined} data-saving={saving || undefined} onClick={() => { if (saving) return; setWish(!checked); onChange?.(!checked); haptic('light') }} />
}
