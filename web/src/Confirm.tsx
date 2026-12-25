// A question before something that cannot be taken back, or that he should know of first: what it
// does, and two buttons. Centred on phones too (a native <dialog> stretches to the full window
// height in the Mac web view). Focus starts on Cancel. Where `onConfirm` returns a promise the question stays, with the
// ring in its button, until the hub has answered; whoever asks closes it.

import type { ReactNode } from 'react'
import { Dialog } from './Dialog.tsx'
import { PressButton } from './PressButton.tsx'

export function Confirm({ title, action, danger, children, onCancel, onConfirm }: { title: string; /** The button that goes on. */ action: string; danger?: boolean; children: ReactNode; onCancel: () => void; onConfirm: () => unknown }) {
  return <Dialog title={title} bare className="confirm-card" layer="confirm-layer" exit={120} onClose={onCancel}>{(cancel) => <>
    <h2>{title}</h2>{children}
    <div className="modal-footer"><button className="button" onClick={cancel}>Cancel</button><PressButton className={`button ${danger ? 'danger' : 'primary'}`} onPress={onConfirm}>{action}</PressButton></div>
  </>}</Dialog>
}
