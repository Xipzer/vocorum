// Keep the native menu and tray dialog available, even in an unpaired window. After sign-in
// the single Updates button lives beside the other controls, wherever this device draws them.
import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { appInfo, invoke } from './native.ts'
import { sessionActions } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { appWaitsForHub, checkDesktop, desktopUpdates, installDesktop, installingNow, updatesNow, useInterruption, useUpdates } from './updates.ts'
import { appSaid, failureText } from './failure.ts'
import { WaitLine, Waits } from './WaitRing.tsx'

export { desktopUpdates } from './updates.ts'
export { UpdatesPage } from './HubUpdate.tsx'

const said = (e: unknown, instead: string) => (typeof e === 'string' ? appSaid(e) ?? instead : failureText(e, instead))

const requestUpdateCheck = () => window.dispatchEvent(new Event('vocorum-settings-update-check'))

// Discord's green button in the title bar while an update waits: it opens the dialog.
export function UpdateReadyButton() {
  const version = useUpdates().app?.version
  const signedIn = useStore(d => Boolean(d.state))
  if (signedIn || !version) return null
  const label = `Version ${version} is ready. Restart to update.`
  return (
    <button className="titlebar-update" onClick={requestUpdateCheck} title={label} aria-label={label} tabIndex={-1}>
      <svg viewBox="0 0 16 16" aria-hidden>
        <path d="M7 1h2v7.2l2.6-2.6L13 7l-5 5-5-5 1.4-1.4L7 8.2zM2 13h12v2H2z" />
      </svg>
    </button>
  )
}

// Release notes are plain text. Lines that start with "- " become a list; nothing is run or linked.
function Notes({ text }: { text: string }) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const list = lines.every((l) => l.startsWith('- '))
  return list ? <ul>{lines.map((l, i) => <li key={i}>{l.slice(2)}</li>)}</ul> : <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p>
}

const CHECKING = 'Checking your hub'

export function UpdateCheck() {
  const [open, setOpen] = useState(false)
  const [installed, setInstalled] = useState('')
  const [status, setStatus] = useState('')
  const updates = useUpdates()
  const { app, checking } = updates
  const updating = installingNow(updates)
  const interrupted = useInterruption()
  const [version, setVersion] = useState<string | null>(null)
  const found = app?.version === version ? app : null
  const installing = updates.installing === 'app'
  useEffect(() => {
    if (!desktopUpdates) return
    let active = true, checking = false
    // Known before anything is asked: the panel opens with the line of it, and does not grow by it a moment later.
    const info = appInfo().then((i) => { if (active) setInstalled(i.version) }, () => {})
    const check = async () => {
      await info
      if (!active) return
      setOpen(true)
      if (checking || updatesNow().installing === 'app') return
      checking = true
      setStatus(CHECKING)
      try {
        const update = await checkDesktop()
        if (!active) return
        setVersion(update?.version ?? null)
        setStatus(update ? `Version ${update.version} is ready to install.` : "You're up to date.")
      } catch (e) { if (active) { setVersion(null); setStatus(said(e, 'Couldn’t check for updates.')) } }
      finally { checking = false }
    }
    const consume = () => void invoke<boolean>('take_update_check').then(asked => { if (asked && active) void check() }).catch(() => {})
    const settings = () => store.data.state ? sessionActions.settings?.('updates') : void check()
    window.addEventListener('vocorum-update-check', consume)
    window.addEventListener('vocorum-settings-update-check', settings)
    // Works even when choosing the native menu had to create a new window.
    queueMicrotask(() => { if (active) consume() })
    return () => { active = false; window.removeEventListener('vocorum-update-check', consume); window.removeEventListener('vocorum-settings-update-check', settings) }
  }, [])
  // The app downloads the signed build, installs it and restarts itself.
  const install = (close: () => void) => {
    if (appWaitsForHub()) {
      close()
      sessionActions.settings?.('updates')
      return
    }
    setStatus(`Installing version ${found!.version}. Vocorum will restart.`)
    installDesktop().catch(async (e) => {
      setStatus(said(e, 'The update didn’t install.'))
      // The notes and the button stay, unless it failed because it is no longer offered.
      const info = await appInfo().catch(() => null)
      if (info && !info.update) setVersion(null)
    })
  }
  if (!open) return null
  return <Dialog title="Vocorum updates" className="update-check" onClose={() => setOpen(false)} footer={(close) => <>
    {(!found || !installing) && <button type="button" className="button medium" onClick={close}>{found ? 'Later' : 'Done'}</button>}
    {found && <button type="button" className="button medium success" autoFocus disabled={installing || checking || status === CHECKING || Boolean(interrupted) || Boolean(updating)} onClick={() => install(close)}><Waits on={installing} failed={null}>{appWaitsForHub() ? 'View updates' : 'Restart to update'}</Waits></button>}
  </>}>
    <div className="update-said">
      {installed && <p>Installed on this device: {installed}</p>}
      <p role="status">{found && appWaitsForHub() ? 'Finish the hub update first.' : found && interrupted ? interrupted : status === CHECKING ? <WaitLine>{CHECKING}</WaitLine> : status}</p>
    </div>
    {found && <section className="update-notes"><h3>What changed</h3><Notes text={found.notes?.trim() || 'No release notes were provided.'} /></section>}
  </Dialog>
}
