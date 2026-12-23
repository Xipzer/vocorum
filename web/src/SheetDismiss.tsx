import { Icon } from './icons.tsx'
import { useMediaQuery } from './viewport.ts'

// The way out of a sheet or page, one for every head, as iOS has it: a page pushed in from the side goes
// back by the arrow at the start of its head; a sheet closes by the X at the end of its head. A head puts
// a `pushed` one first and a `modal` one last. On a touch screen a drawer or bottom sheet draws no X
// (Xipz, 18 Dec: redundant there): it goes by a pull, its grabber, a tap on the dim or Back. A panel
// `docked` beside the chat is no drawer, and keeps it. A touch screen's Back says no words under a trackpad:
// the arrow is iOS's own, and its tip lay over the page's tabs.
export function SheetDismiss({ mode, onClick, label, className, docked }: { mode: 'pushed' | 'modal'; onClick: () => void; label: string; className?: string; docked?: boolean }) {
  const touch = useMediaQuery('(pointer: coarse)')
  if (mode === 'modal' && touch && !docked) return null
  return (
    // A way out is never a form's submit: Enter in a dialog's field must not close it unsent.
    <button type="button" className={`icon-button sheet-dismiss${className ? ` ${className}` : ''}`} data-mode={mode} onClick={onClick} aria-label={label} data-tip-off={(mode === 'pushed' && touch) || undefined}>
      <Icon name={mode === 'pushed' ? 'backArrow' : 'close'} size={mode === 'pushed' ? 24 : 18} />
    </button>
  )
}

// Where a touch screen draws no X, a pull, a tap on the dim and Back are no way out for a keyboard or
// a screen reader. A dialog with nothing else to leave by (a panel's sheet, an iPad's form sheet or
// popover) ends with this: a button with its name, in the tab order and the accessibility tree, drawn
// only for a keyboard's focus (.sheet-way-out). It is not a drawn X, and where the X is drawn (a
// mouse) there is none of it.
export function SheetWayOut({ onClick, label }: { onClick: () => void; label: string }) {
  const touch = useMediaQuery('(pointer: coarse)')
  return touch ? <button type="button" className="sheet-way-out" onClick={onClick}>{label}</button> : null
}
