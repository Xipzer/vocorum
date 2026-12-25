// One place to check and install Vocorum. A hub update may change the signed app offer,
// so there is only one next step, even when both updaters have something to install.
import { Fragment, useEffect, useState } from 'react'
import { api, type DeviceInfo, type HubUpdate } from './api.ts'
import { ErrorPill } from './ErrorPill.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { deviceIcon } from './device-icon.ts'
import { couldNotRead } from './failure.ts'
import { Icon, type IconName } from './icons.tsx'
import { knownDevices, useKnown } from './known.ts'
import { Outlines, Unread } from './LoadingRows.tsx'
import { changeDays, firstLines, type ChangeDay } from './changelog.ts'
import { deviceStatus, deviceUiRows } from './device-ui.ts'
import { ago, Group, Item, message, Page, Switch } from './SettingsKit.tsx'
import { sessionActions } from './Sheet.tsx'
import { machineName, store, useStore } from './store.ts'
import { clock, dateTime } from './text.ts'
import { appInfo, invoke, native } from './native.ts'
import { changeHub, checkUpdates, desktopUpdates, holdsApp, hubAsks, installDesktop, installingNow, runHolds, installHub, pending, useInterruption, useUpdates } from './updates.ts'
import { WaitLine, Waits } from './WaitRing.tsx'

type Status = ReturnType<typeof useUpdates>
const STEPS: Record<string, string> = { backup: 'Backing up the hub', download: 'Getting the new version', build: 'Installing and building', check: 'Trying it on a copy of the hub’s data', restart: 'Restarting the hub', app: 'Putting the new app in place', rollback: 'Putting the previous version back' }
const ORDER = ['backup', 'download', 'build', 'check', 'restart']

/** What the update arrow does, or null while nothing waits for him: Settings > Updates says when a hub that updates itself installs next. */
export function useUpdateAction(): (() => void) | null {
  const status = useUpdates()
  if (status.installing || (!hubAsks(status.hub) && !status.app)) return null
  return () => desktopUpdates ? window.dispatchEvent(new Event('vocorum-settings-update-check')) : sessionActions.settings?.('updates')
}

// The same single arrow in the title bar and the user panel. The native menu also works before login.
export function HubUpdateBadge() {
  const update = useUpdateAction()
  if (!update) return null
  return (
    <button className="icon-button hub-update-badge" onClick={update} aria-label="Update available" title="Update available">
      <Icon name="download" />
    </button>
  )
}

// Both sources can describe the same release. Keep one copy of a note, with the most recent
// changes first. Native release notes stay plain text.
function changes({ hub, app }: Status) {
  const days = changeDays(pending(hub))
  if (app?.notes) days.push({
    key: 'desktop', label: `Version ${app.version}`,
    lines: app.notes.split('\n').map((text, i) => ({ id: String(i), text: text.trim().replace(/^- /, '') })),
  })
  const seen = new Set<string>()
  for (const day of days) day.lines = day.lines.filter(line => {
    const key = line.text.trim().toLowerCase()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  return days.filter(day => day.lines.length)
}

function ChangeList({ days }: { days: ChangeDay[] }) {
  const [all, setAll] = useState(false)
  const total = days.reduce((n, d) => n + d.lines.length, 0)
  if (!total) return null
  const shown = all ? days : [{ key: 'preview', label: "What's new", lines: firstLines(days, 3).flatMap(day => day.lines) }]
  return (
    <section className="changelog" aria-label="What's new">
      {shown.map(d => (
        <div key={d.key} className="changelog-day">
          <h4 className="changelog-date">{d.label}</h4>
          <ul className="changelog-lines">{d.lines.map(l => <li key={l.id}>{l.text}</li>)}</ul>
        </div>
      ))}
      {total > 3 && <button className="link-button changelog-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${total} changes`}</button>}
    </section>
  )
}

// The agent the hub installed on its own computer follows the hub's version (src/agent-update.ts).
function AgentVersion({ agent }: { agent: NonNullable<HubUpdate['agent']> }) {
  const [asked, setAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { state, since } = agent
  const now = () => {
    setAsked(true)
    setError(null)
    changeHub(api.agentUpdateNow).catch((e) => setError(message(e))).finally(() => setAsked(false))
  }
  const note = state === 'working' || asked ? 'Updating. It is away for a moment.'
    : state === 'failed' ? 'It could not be updated and runs the version it had.'
    : since ? `Its new version has been ready since ${dateTime(since)}. It goes in when the agent has no work and no open question. Update now ends what it is doing.`
    : 'Getting its new version.'
  return <>
    <Item label={`Agent on ${machineName(agent.machine)}`} note={<span role="status">{note}</span>}>
      {!asked && (state === 'failed' || (state === 'waiting' && since)) && <button className="button medium" onClick={now}>{state === 'failed' ? 'Try again' : 'Update now'}</button>}
    </Item>
    {error && <ErrorPill retry={now}>{error}</ErrorPill>}
  </>
}

function UpdateStatus({ status, owner }: { status: Status; owner: boolean }) {
  const { hub, app, checking, hubError, appError } = status
  const installing = installingNow(status)
  const interrupted = useInterruption()
  const running = runHolds(status)
  const checked = hub?.checked
  const manual = checked?.supported === false
  const blocked = checked?.supported && checked.blocked
  const run = hub?.run
  // One that failed for an older version is past once a newer one waits.
  const past = checked?.supported && checked.target && run?.to && run.to !== checked.target && pending(hub).length > 0
  const failed = !running && run?.status === 'failed' && !past
  const step = running ? run?.status === 'running' ? run.step : 'backup' : null
  // 'app' stands in for the restart when only the app is new.
  const progress = step ? Math.max(0, ORDER.indexOf(step === 'app' ? 'restart' : step)) + 1 : 0
  const loading = owner && !hub && !hubError
  // A pending hub version is the action unless the hub installs it itself and this app has one ready.
  const first = pending(hub).length > 0 && (!app || holdsApp(status))
  const restart = !first && !loading && !hubError && !!app
  const waiting = first || restart
  // What he pressed and did not work is the pill, and the page stays as it was; what lasts is said by the label and the line under it.
  const wrong = hubError || appError
  const unread = hubError ? !status.notInstalled : appError && !app
  const canCheck = desktopUpdates || (owner && !manual && hub?.mode !== 'off')
  // A hub on automatic updates keeps its installs apart, and says when the next one may start.
  const alone = hub?.mode === 'auto' && hub.kept_until && hub.kept_until > Date.now() ? clock(new Date(hub.kept_until)) : null
  const updated = run?.status === 'done' && run.finished_at && Date.now() - run.finished_at < 86_400_000 ? run.finished_at : null
  const label = installing ? 'Updating Vocorum'
    : loading || checking ? 'Checking for updates'
    : failed && !restart ? 'Update unsuccessful'
    : waiting ? 'Vocorum update available'
    : blocked ? 'Update blocked'
    : manual && !desktopUpdates ? 'Updated by hand'
    : !canCheck ? 'Update checks are off'
    : checked?.supported || desktopUpdates ? 'Vocorum is up to date' : 'Not checked yet'
  const note = step ? `${STEPS[step] ?? 'Updating'}.${step === 'app' ? '' : ' Vocorum reconnects automatically.'}`
    : failed && !restart ? `The hub kept its previous version. ${run.error ?? ''}`.trim()
    : blocked ? blocked
    : installing === 'app' ? 'The app will restart when the update is installed.'
    : first && alone ? `Installs by itself after ${alone}, with everything new by then.`
    : first ? app ? 'The hub updates first. Vocorum checks this app again after reconnecting.'
      : hub?.reach?.apps === 'bundles' ? 'Apps check for new screens when they open.' : 'Apps get the changes with their next update.'
    : restart ? `Restart this app to install Vocorum ${app.version}.`
    : manual || !canCheck ? null
    : updated ? `Updated ${ago(updated)}.` : checking || loading ? <>Checked <Unread of="4m ago" /></>
    : checked?.supported ? `Checked ${ago(checked.checked_at)}.` : null
  const act = () => {
    if (first) void installHub()
    else if (restart) void installDesktop().catch(() => {})
    else void checkUpdates()
  }
  const action = first ? failed ? 'Try again' : 'Update now' : restart ? 'Restart to update' : 'Check now'
  // One ring a row: its button has it while it checks, the bar shows an install.
  const ringed = installing ? !step : loading || (checking && !waiting && !canCheck)
  return <Group grows>
    <Item label={<span role="status">{ringed ? <WaitLine>{label}</WaitLine> : label}</span>} note={note}>
      {!installing && !loading && (waiting || canCheck) && <button className={`button medium${waiting ? ' success' : ''}`} disabled={checking || (waiting && Boolean(interrupted))} onClick={act}><Waits on={checking} failed={!!wrong}>{action}</Waits></button>}
    </Item>
    {step && <div className="update-progress" role="progressbar" aria-label={STEPS[step] ?? 'Updating'} aria-valuemin={0} aria-valuemax={ORDER.length} aria-valuenow={progress}>
      <i style={{ width: `${progress / ORDER.length * 100}%` }} />
    </div>}
    {waiting && interrupted && <p className="settings-note">{interrupted}</p>}
    {manual && <p className="settings-note">{checked.reason}</p>}
    {wrong && <ErrorPill retry={unread ? () => void checkUpdates() : act} busy={checking} detail={unread ? wrong : undefined}>{unread ? "Couldn't check for updates." : wrong}</ErrorPill>}
    {!installing && hub?.agent && <AgentVersion agent={hub.agent} />}
    {!installing && <ChangeList days={changes(status)} />}
  </Group>
}

function Automatic({ hub, disabled }: { hub: HubUpdate | null; disabled: boolean }) {
  const [automatic, setAutomatic] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (action: () => Promise<void>) => {
    setSaving(true)
    setError(null)
    try { await action() } catch (e) { setError(message(e)) } finally { setSaving(false) }
  }
  const desktop = (enabled?: boolean) => save(async () => setAutomatic(await invoke<boolean>('auto_update', enabled === undefined ? undefined : { enabled })))
  useEffect(() => { if (desktopUpdates) void desktop() }, [])
  const managed = hub && hub.checked?.supported !== false
  if (!managed && !desktopUpdates) return null
  const hubAuto = hub?.mode === 'auto'
  const modes = [managed && `Hub: ${hubAuto ? hub.whileBusy ? 'on' : 'when idle' : 'off'}`, desktopUpdates && `This app: ${automatic === null ? error ? 'unknown' : 'checking…' : automatic ? 'when idle' : 'off'}`].filter(Boolean)
  const together = managed && desktopUpdates && hubAuto === automatic && (!hubAuto || !hub.whileBusy)
  return <details className="update-auto">
    <summary><Icon name="repeat" /><span>Automatic updates</span><small>{together ? hubAuto ? 'When idle' : 'Off' : modes.join(' · ')}</small><Icon name="chevron" size={16} /></summary>
    <div className="update-fold">
    {managed && <>
      <Item label="Update the hub automatically" note={hub.mode === 'off' ? 'Update checks are disabled on this hub.' : 'Off: notify me and let me choose when to install.'}>
        <Switch label="Update the hub automatically" checked={hubAuto} saving={saving} disabled={disabled || hub.mode === 'off'} onChange={on => void save(() => changeHub(() => api.hubUpdateMode(on ? 'auto' : 'notify')))} />
      </Item>
      {hubAuto && <Item label="Wait until no agent is working" note="Off: agents keep working while Vocorum reconnects.">
        <Switch label="Wait until no agent is working before updating" checked={!hub.whileBusy} saving={saving} disabled={disabled} onChange={wait => void save(() => changeHub(() => api.hubUpdateWhileBusy(!wait)))} />
      </Item>}
    </>}
    {desktopUpdates && <Item label="Update this app automatically" note="When closed or idle for five minutes, never during a call, recording or upload.">
      {automatic === null && error ? <button className="link-button" onClick={() => void desktop()}>Retry</button> : <Switch label="Update this app automatically" checked={automatic === true} saving={saving} disabled={disabled || automatic === null} onChange={on => void desktop(on)} />}
    </Item>}
    {error && <ErrorPill>{error}</ErrorPill>}
    </div>
  </details>
}

// Compare only the UI the device reports drawing with the published UI. A hub build can
// include many server changes without publishing any new screens.
function publishedBundle(reach: HubUpdate['reach']) {
  if (reach?.apps !== 'bundles' || !('ui' in reach)) return
  const ui = reach.ui
  if (!ui || typeof ui !== 'object' || !('seq' in ui) || !('commit' in ui)) return
  if (typeof ui.seq !== 'number' || !Number.isSafeInteger(ui.seq) || ui.seq < 1) return
  if (typeof ui.commit !== 'string' || !/^[0-9a-f]{40}$/i.test(ui.commit)) return
  return { seq: ui.seq, commit: ui.commit }
}
type LocalApp = Awaited<ReturnType<typeof appInfo>>

function DeviceDetails({ device, local, ready }: { device: DeviceInfo; local: LocalApp | null; ready: number | null }) {
  const app = local ?? device.app
  if (!app) return <div className="update-detail">No app report yet.</div>
  return <dl className="update-detail">
    <dt>App build</dt><dd>Vocorum {app.version}{app.build && ` (${app.build})`}</dd>
    {deviceUiRows(device, local?.ui, ready).map(row => <Fragment key={row.label}><dt>{row.label}</dt><dd>{'at' in row ? ago(row.at) : row.value}</dd></Fragment>)}
    {!local?.ui && device.app && <><dt>Reported</dt><dd>{ago(device.app.at)}</dd></>}
  </dl>
}
const markers = { Current: 'check', 'On next open': 'clock', 'App update ready': 'download', Unknown: 'info' } satisfies Record<string, IconName>
const tones = { Current: 'ok', 'On next open': 'info', 'App update ready': 'warn', Unknown: 'muted' } satisfies Record<keyof typeof markers, string>
function Devices({ status }: { status: Status }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(() => knownDevices.get('') ?? null)
  useKnown(knownDevices, '', devices)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const { hub, app } = status
  const [local, setLocal] = useState<LocalApp | null>(null)
  const [ready, setReady] = useState<number | null>(null)
  const latest = publishedBundle(hub?.reach)
  useEffect(() => {
    let live = true
    const viewer = store.viewerGuard()
    // An older report alone does not say the app can run, or has downloaded, a new bundle.
    if (native) void appInfo().then(async info => {
      if (!live) return
      setLocal(info)
      if (!info.ui) {
        const pending = await invoke<number | null>('ui_pending').catch(() => null)
        if (live) setReady(pending)
      }
    }, () => { if (live) { setLocal(null); setReady(null) } })
    void api.devices().then(r => {
      if (!live || !viewer()) return
      setDevices(r.devices)
      setError(null)
    }, e => { if (live) setError(couldNotRead("Couldn't load your devices.", e)) })
    return () => { live = false }
  }, [hub?.checked, latest?.seq, retry])
  const apps = devices?.filter(d => d.kind === 'app').sort((a, b) => Number(b.current) - Number(a.current))
  if (!error && !apps) return <Group title="Devices"><Outlines of="setting" label="Loading your devices" /></Group>
  if (!error && !apps?.length) return null
  return <Group title="Devices">
    {error && <NotLoaded line reads={() => setRetry(n => n + 1)}>{error}</NotLoaded>}
    {!!apps?.length && <div className="update-devices">
      {apps.map(d => {
        const here = d.current ? local : null
        const label = deviceStatus(d, latest, here, ready, Boolean(app) && !pending(hub).length && status.installing !== 'hub')
        return <details key={d.id}>
          <summary>
            <Icon name={deviceIcon(d.name, d.app?.platform)} />
            <span className="update-name">{d.name}{d.current && <small>This device</small>}</span>
            <span className="update-state" data-tone={tones[label]}><Icon name={markers[label]} size={16} />{label}</span>
            <Icon name="chevron" size={16} />
          </summary>
          <div className="update-fold"><DeviceDetails device={d} local={here} ready={d.current ? ready : null} /></div>
        </details>
      })}
    </div>}
  </Group>
}

export function UpdatesPage() {
  const status = useUpdates()
  const owner = useStore(d => d.state?.hub_owner === true)
  // A newly offered app only announces the version. Fetch its notes from the signed updater.
  const offer = status.app?.version
  useEffect(() => { if (desktopUpdates && offer && !status.app?.notes) void checkUpdates(false) }, [offer])
  return <Page title="Updates" stacked>
    <div className="updates-page">
      <UpdateStatus status={status} owner={owner} />
      <Automatic hub={status.hub} disabled={Boolean(status.installing) || status.checking} />
      {owner && <Devices status={status} />}
    </div>
  </Page>
}
