// Keep the native menu and tray dialog available, even in an unpaired window. After sign-in
// the single Updates button lives beside the other controls, wherever this device draws them.
import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { Folds } from './Fold.tsx'
import { useUpdateView } from './HubUpdate.tsx'
import { appInfo, invoke } from './native.ts'
import { sessionActions } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { cameBack } from './update-press.ts'
import { desktopUpdates, pressUpdate, useUpdates } from './updates.ts'
import { WaitLine } from './WaitRing.tsx'

export { desktopUpdates } from './updates.ts'
export { UpdatesPage } from './HubUpdate.tsx'

const requestUpdateCheck = () => window.dispatchEvent(new Event('vocorum-settings-update-check'))

// Discord's green button in the title bar while an update waits: a press on it is the update, and opens the dialog.
export function UpdateReadyButton() {
  const version = useUpdates().app?.version
  const signedIn = useStore(d => Boolean(d.state))
  if (signedIn || !version) return null
  const label = `Update to version ${version}`
  return (
    <button className="titlebar-update" onClick={requestUpdateCheck} title={label} aria-label={label} tabIndex={-1}>
      <svg viewBox="0 0 16 16" aria-hidden>
        <path d="M7 1h2v7.2l2.6-2.6L13 7l-5 5-5-5 1.4-1.4L7 8.2zM2 13h12v2H2z" />
      </svg>
    </button>
  )
}

export function UpdateCheck() {
  const [open, setOpen] = useState(cameBack?.in === 'dialog')
  const [installed, setInstalled] = useState(cameBack?.installed ?? '')
  useEffect(() => {
    if (!desktopUpdates) return
    let active = true
    // Known before anything is asked: the panel opens with the line of it, and does not grow by it a moment later.
    const info = appInfo().then((i) => { if (active) setInstalled(i.version) }, () => {})
    // Chosen in the app's menu, or the arrow of a window that is not signed in.
    const press = async () => {
      await info
      if (!active) return
      setOpen(true)
      pressUpdate()
    }
    const consume = () => void invoke<boolean>('take_update_check').then(asked => { if (asked && active) void press() }).catch(() => {})
    const settings = () => store.data.state ? sessionActions.settings?.('updates') : void press()
    window.addEventListener('vocorum-update-check', consume)
    window.addEventListener('vocorum-settings-update-check', settings)
    // Works even when choosing the native menu had to create a new window.
    queueMicrotask(() => { if (active) consume() })
    return () => { active = false; window.removeEventListener('vocorum-update-check', consume); window.removeEventListener('vocorum-settings-update-check', settings) }
  }, [])
  return open ? <Panel installed={installed} onClose={() => setOpen(false)} /> : null
}

function Panel({ installed, onClose }: { installed: string; onClose: () => void }) {
  const { label, ringed, note, button, bar, pill, news } = useUpdateView()
  return <Dialog title="Vocorum updates" className="update-check" onClose={onClose} footer={(close) => <>
    <button type="button" className="button" onClick={close}>Close</button>
    {button}
  </>}>
    <div className="update-said">
      {installed && <p>Installed on this device: {installed}</p>}
      <p className="update-label" role="status">{ringed ? <WaitLine>{label}</WaitLine> : label}</p>
      <Folds>{note && <p className="update-note">{note}</p>}</Folds>
      {bar}
      {pill}
      {news}
    </div>
  </Dialog>
}
