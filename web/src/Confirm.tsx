// A question before something that cannot be taken back, or that he should know of first: what it
// does, and two buttons. Centred on phones too (a native <dialog> stretches to the full window
// height in the Mac web view). Focus starts on Cancel.

import type { ReactNode } from 'react'
import { Dialog } from './Dialog.tsx'

export function Confirm({ title, action, danger, children, onCancel, onConfirm }: { title: string; /** The button that goes on. */ action: string; danger?: boolean; children: ReactNode; onCancel: () => void; onConfirm: () => void }) {
  return <Dialog title={title} bare className="confirm-card" layer="confirm-layer" exit={120} onClose={onCancel}>{(cancel) => <>
    <h2>{title}</h2>{children}
    <div><button className="button" onClick={cancel}>Cancel</button><button className={`button ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>{action}</button></div>
  </>}</Dialog>
}
