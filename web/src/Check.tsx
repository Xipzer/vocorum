// The app's one check box, with what it is for beside it: a rounded square that fills and draws its tick. The browser's own never
// shows (tests/native-marks.test.ts).
import { Tick } from './icons.tsx'

export function Check({ label, note, checked, disabled, className, onChange }: { label: string; note?: string; checked: boolean; disabled?: boolean; className?: string; onChange: () => void }) {
  return (
    <label className={`settings-radio modal-check${checked ? ' on' : ''}${disabled ? ' disabled' : ''}${className ? ` ${className}` : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} />
      <i className="settings-dot" aria-hidden="true">{checked && <Tick />}</i>
      <span className="settings-radio-text">
        <span dir="auto">{label}</span>
        {note && <small dir="auto">{note}</small>}
      </span>
    </label>
  )
}
