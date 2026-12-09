// The desktop app's updates: a dialog opened by "Check for Updates…" (app menu, tray
// and Settings) that says what is installed, what the hub offers and what changed, with
// one button to install it; the title bar's button for an update that is ready; and the
// Updates page in Settings.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { appInfo, invoke, native } from './native.ts'
import { busy } from './busy.ts'
import { Group, Item, Page, Switch } from './SettingsKit.tsx'
import { AppScreensGroup, ChangeList, HubUpdateGroup } from './HubUpdate.tsx'

export const desktopUpdates = native && !/iPhone|iPad|Android/.test(navigator.userAgent)
const requestUpdateCheck = () => window.dispatchEvent(new Event('vocorum-settings-update-check'))

type Found = { version: string; notes?: string }

// The version the app has ready to install, if any. The app says when that changes.
let ready: string | null = null
const readyListeners = new Set<() => void>()
let away: ReturnType<typeof setInterval> | undefined
const syncReady = () =>
  void appInfo().then((info) => {
    const version = info.update ?? null
    if (version === ready) return
    ready = version
    clearInterval(away)
    if (ready) away = setInterval(installWhileAway, 60_000)
    for (const f of readyListeners) f()
  }, () => {})

// With "Update automatically" on, a ready update installs itself once nobody has touched
// the app for five minutes and a restart would cut nothing off. Drafts are kept, and the
// window comes back where it was without taking the keyboard.
const AWAY_MS = 5 * 60_000
let touched = Date.now()
const installWhileAway = () => {
  if (busy.size || Date.now() - touched < AWAY_MS) return
  // A failed try waits another five minutes.
  touched = Date.now()
  void invoke<boolean>('auto_update').then((on) => (on && !busy.size ? invoke('install_app_update', { quiet: true }) : undefined)).catch(() => {})
}
if (desktopUpdates) {
  for (const input of ['pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(input, () => { touched = Date.now() }, { capture: true, passive: true })
  window.addEventListener('vocorum-update', syncReady)
  syncReady()
}
const subscribeReady = (f: () => void) => {
  readyListeners.add(f)
  return () => void readyListeners.delete(f)
}

// Discord's green button in the title bar while an update waits: it opens the dialog.
export function UpdateReadyButton() {
  const version = useSyncExternalStore(subscribeReady, () => ready)
  if (!version) return null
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

export function UpdateCheck() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [installed, setInstalled] = useState('')
  const [status, setStatus] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [installing, setInstalling] = useState(false)
  useEffect(() => {
    if (!desktopUpdates) return
    let active = true, checking = false
    const check = async () => {
      if (!active) return
      if (!dialog.current?.open) dialog.current?.showModal()
      if (checking) return
      checking = true
      setFound(null); setInstalling(false); setStatus('Checking your hub…')
      try {
        setInstalled((await appInfo()).version)
        const update = await invoke<Found | null>('check_app_update')
        if (!active) return
        setFound(update)
        setStatus(update ? `Version ${update.version} is ready to install.` : "You're up to date.")
      } catch (e) { if (active) setStatus(String(e)) }
      finally { checking = false }
    }
    const consume = () => void invoke<boolean>('take_update_check').then(asked => { if (asked && active) void check() }).catch(() => {})
    window.addEventListener('vocorum-update-check', consume)
    window.addEventListener('vocorum-settings-update-check', check)
    // Works even when choosing the native menu had to create a new window.
    queueMicrotask(() => { if (active) consume() })
    return () => { active = false; window.removeEventListener('vocorum-update-check', consume); window.removeEventListener('vocorum-settings-update-check', check) }
  }, [])
  // The app downloads the signed build, installs it and restarts itself.
  const install = () => {
    setInstalling(true); setStatus(`Installing version ${found!.version}. Vocorum restarts when it's done.`)
    invoke('install_app_update').catch((e) => { setInstalling(false); setFound(null); setStatus(String(e)) })
  }
  return desktopUpdates ? <dialog className="update-check" ref={dialog} aria-labelledby="update-check-heading" onCancel={(e) => { if (installing) e.preventDefault() }}>
    <div className="update-panel">
    <header className="modal-header"><h2 id="update-check-heading">Vocorum updates</h2></header>
    <div className="modal-body">
    {installed && <p>Installed on this device: {installed}</p>}
    <p role="status">{status}</p>
    {found && <section className="update-notes"><h3>What changed</h3><Notes text={found.notes?.trim() || 'No release notes were provided.'} /></section>}
    </div>
    <form method="dialog" className="modal-footer">
      {found && !installing && <button className="button medium" autoFocus={false}>Later</button>}
      {found ? <button type="button" className="button medium success" autoFocus disabled={installing} onClick={install}>Restart to update</button> : <button className="button medium" autoFocus>Done</button>}
    </form>
    </div>
  </dialog> : null
}

// Release notes as change-log lines: the "- " lines, else the whole text as one.
const noteLines = (text: string) => {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  return lines.every((l) => l.startsWith('- ')) ? lines.map((l) => l.slice(2)) : text.trim() ? [text.trim()] : []
}

// This app: its version, whether a newer one waits, and one button for it. The check runs
// here; the dialog stays for the menu, the tray and the title bar.
function AppUpdateGroup() {
  const waiting = useSyncExternalStore(subscribeReady, () => ready)
  const [installed, setInstalled] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [state, setState] = useState<'idle' | 'checking' | 'checked' | 'installing'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [auto, setAuto] = useState<boolean | null>(null)
  const check = (quiet = false) => {
    if (!quiet) setState('checking')
    setError(null)
    void invoke<Found | null>('check_app_update').then((f) => { setFound(f); setState('checked') }, (e) => { setState('idle'); if (!quiet) setError(String(e)) })
  }
  useEffect(() => {
    void appInfo().then((info) => setInstalled(info.version), () => {})
    void invoke<boolean>('auto_update').then(setAuto).catch(() => setAuto(false))
  }, [])
  // An update the app found by itself: ask for its notes.
  useEffect(() => { if (waiting && !found) check(true) }, [waiting])
  const install = () => {
    setState('installing')
    setError(null)
    invoke('install_app_update').catch((e) => { setState('checked'); setError(String(e)) })
  }
  const next = found?.version ?? waiting
  const label = state === 'installing' ? 'Updating…' : state === 'checking' ? 'Checking…' : next ? 'Update available' : state === 'checked' ? 'Up to date' : 'No update waiting'
  const note = state === 'installing' ? `Installing version ${next}. Vocorum restarts when it's done.` : next ? `Version ${installed}. ${next} is ready to install.` : `Version ${installed}.${state === 'checked' ? '' : ' The app checks your hub every hour.'}`
  const lines = found?.notes ? noteLines(found.notes) : []
  return <Group title="This app">
    <Item label={label} note={installed ? note : undefined}>
      {state !== 'installing' && (next
        ? <button className="button medium success" onClick={install}>Restart to update</button>
        : <button className="button medium" disabled={state === 'checking'} onClick={() => check()}>Check now</button>)}
    </Item>
    {error && <p className="settings-feedback bad" role="alert">{error}</p>}
    {next && lines.length > 0 && <ChangeList label={`What's new in ${next}`} days={[{ key: next, label: `Version ${next}`, lines: lines.map((text, i) => ({ id: String(i), text })) }]} />}
    <Item label="Update automatically" note="Installs a new version while the window is closed, or after five minutes without you touching it. Never during a call or a recording.">
      <Switch label="Update automatically" checked={auto === true} disabled={auto === null} onChange={(on) => void invoke<boolean>('auto_update', { enabled: on }).then(setAuto).catch(() => {})} />
    </Item>
  </Group>
}

export function UpdatesPage() {
  // The hub, then this app, one under the other at every width: two versions read top to bottom.
  return <Page title="Updates" stacked>
    <HubUpdateGroup />
    {desktopUpdates && <AppUpdateGroup />}
    <AppScreensGroup />
  </Page>
}
