import { Icon } from './icons.tsx'
import { useMediaQuery } from './viewport.ts'

// The way out of a sheet or page, one for every head, as iOS has it: a page pushed in from the side goes
// back by the arrow at the start of its head; a sheet closes by the X at the end of its head. A head puts
// a `pushed` one first and a `modal` one last. On a touch screen a drawer or bottom sheet draws no X
// (Xipz, 18 Dec: redundant there): it goes by a pull, its grabber, a tap on the dim or Back. A panel
// `docked` beside the chat is no drawer, and keeps it.
export function SheetDismiss({ mode, onClick, label, className, docked }: { mode: 'pushed' | 'modal'; onClick: () => void; label: string; className?: string; docked?: boolean }) {
  const touch = useMediaQuery('(pointer: coarse)')
  if (mode === 'modal' && touch && !docked) return null
  return (
    // A way out is never a form's submit: Enter in a dialog's field must not close it unsent.
    <button type="button" className={`icon-button sheet-dismiss${className ? ` ${className}` : ''}`} data-mode={mode} onClick={onClick} aria-label={label}>
      <Icon name={mode === 'pushed' ? 'backArrow' : 'close'} size={mode === 'pushed' ? 24 : 18} />
    </button>
  )
}
