import { Icon } from './icons.tsx'

// The way out of a phone sheet or page, one for every head, as iOS has it: a page pushed in from the
// side goes back by the arrow at the start of its head; a sheet that rose from the foot closes by the
// X at the end of its head. A head puts a `pushed` one first and a `modal` one last.
export function SheetDismiss({ mode, onClick, label, className }: { mode: 'pushed' | 'modal'; onClick: () => void; label: string; className?: string }) {
  return (
    <button className={`icon-button sheet-dismiss${className ? ` ${className}` : ''}`} data-mode={mode} onClick={onClick} aria-label={label}>
      <Icon name={mode === 'pushed' ? 'backArrow' : 'close'} size={mode === 'pushed' ? 24 : 18} />
    </button>
  )
}
