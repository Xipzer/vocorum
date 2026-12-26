// One place to check and install Vocorum: one next step, whatever of it is new underneath (updates.ts). Its page and the title
// bar's dialog show the same.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api, type DeviceInfo, type HubUpdate } from './api.ts'
import { useGrows } from './card-grows.ts'
import { ErrorPill } from './ErrorPill.tsx'
import { Fold } from './Fold.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { deviceIcon } from './device-icon.ts'
import { couldNotRead } from './failure.ts'
import { Icon, type IconName } from './icons.tsx'
import { knownDevices, useKnown } from './known.ts'
import { Outlines, Unread } from './LoadingRows.tsx'
import { motionAt } from './motion.ts'
import { changesOf, topLines, type ChangeDay } from './changelog.ts'
import { deviceStatus, deviceUiRows, lastOpen, type DeviceState } from './device-ui.ts'
import { ago, Group, Item, message, Page, Switch } from './SettingsKit.tsx'
import { sessionActions } from './Sheet.tsx'
import { machineName, store, useStore } from './store.ts'
import { clock, dateTime } from './text.ts'
import { appInfo, invoke, native } from './native.ts'
import { cameBack, drawn } from './update-press.ts'
import { changeHub, checkUpdates, desktopUpdates, hubAsks, offered, pending, pressUpdate, showsUpdate, under, useUpdates, type Under, type Updates } from './updates.ts'
import { WaitLine, Waits } from './WaitRing.tsx'

/** What the update arrow does, or null while nothing waits for him: Settings > Updates says when a hub that updates itself installs next. */
export function useUpdateAction(): (() => void) | null {
  const status = useUpdates()
  if (under(status) || (!hubAsks(status.hub) && !status.app)) return null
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

function ChangeList({ days }: { days: ChangeDay[] }) {
  const [all, setAll] = useState(cameBack?.all ?? false)
  const total = days.reduce((n, d) => n + d.lines.length, 0)
  if (!total) return null
  const shown = all ? days : [{ key: 'preview', label: "What's new", lines: topLines(days, 3) }]
  return (
    <section className="changelog" data-all={all || undefined} aria-label="What's new">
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
      {!asked && (state === 'failed' || (state === 'waiting' && since)) && <button className="button" onClick={now}>{state === 'failed' ? 'Try again' : 'Update now'}</button>}
    </Item>
    {error && <ErrorPill retry={now}>{error}</ErrorPill>}
  </>
}

// What comes and goes with an update folds, with what it last showed. What comes in the place of that glides to its height.
export function Folds({ children }: { children?: ReactNode }) {
  const last = useRef(children), grows = useGrows<HTMLDivElement>()
  if (children) last.current = children
  return <Fold open={Boolean(children)}><div ref={grows}>{last.current}</div></Fold>
}

// What is behind the update the bar shows at once, from where it is drawn. Then it goes on for as long as a part may take,
// slower and slower, towards where the next one begins.
const CREEPS = 30_000
function Bar({ says, at, to }: Under) {
  const fill = useRef<HTMLElement>(null), run = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = fill.current!, from = drawn(el), now = Math.max(from, at), { ms, ease } = motionAt(el, '--move', '--ease-out')
    run.current?.cancel()
    run.current = ms ? el.animate([{ width: `${from}%`, easing: ease }, { width: `${now}%`, offset: ms / CREEPS, easing: 'cubic-bezier(0.1, 0.5, 0.3, 1)' }, { width: `${Math.max(now, to)}%` }], { duration: CREEPS, fill: 'forwards' }) : null
  }, [at, to])
  return <div className="update-progress" role="progressbar" aria-label="Updating Vocorum" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)} aria-valuetext={says}>
    <i ref={fill} style={{ width: `${at}%` }} />
  </div>
}

// As an update ends the words change at once. Its bar is seen to get there, or stands where it went wrong, and so long the
// list of what was new stays: then both go in one move.
const STANDS = 400

/** What an update says and shows, and its one button. */
export function useUpdateView() {
  const status = useUpdates()
  const owner = useStore(d => d.state?.hub_owner === true)
  const { hub, app, press, checking, hubError, appError } = status
  const now = under(status), on = now !== null
  const checked = hub?.checked
  const manual = checked?.supported === false
  const blocked = checked?.supported && checked.blocked
  const run = hub?.run
  const waiting = offered(status), first = pending(hub).length > 0, onlyApp = waiting && !first
  // One that failed for an older version is past once a newer one waits.
  const past = onlyApp || (first && checked?.supported && checked.target && run?.to && run.to !== checked.target)
  const failed = !on && run?.status === 'failed' && !past
  const loading = owner && !hub && !hubError
  // What he pressed and did not work is the pill, and the page stays as it was; what lasts is said by the label and the line under it.
  const wrong = hubError || appError
  const unread = hubError ? !status.notInstalled : appError && !app
  const canCheck = desktopUpdates || (owner && !manual && hub?.mode !== 'off')
  // A hub on automatic updates keeps its installs apart, and says when the next one may start.
  const alone = hub?.mode === 'auto' && hub.kept_until && hub.kept_until > Date.now() ? clock(new Date(hub.kept_until)) : null
  const done = Math.max(status.updated ?? 0, (run?.status === 'done' && run.finished_at) || 0)
  const updated = Date.now() - done < 86_400_000 ? done : null
  const label = on ? 'Updating Vocorum'
    : loading || checking ? 'Checking for updates'
    : failed ? 'Update unsuccessful'
    : waiting ? 'Update available'
    : blocked ? 'Update blocked'
    : manual && !desktopUpdates ? 'Updated by hand'
    : !canCheck ? 'Update checks are off'
    : checked?.supported || desktopUpdates ? 'Vocorum is up to date' : 'Not checked yet'
  const note = now ? now.says
    : failed ? `The hub kept its previous version. ${run.error ?? ''}`.trim()
    : blocked ? blocked
    : waiting && alone ? `Installs by itself after ${alone}, with everything new by then.`
    : onlyApp ? `Version ${app!.version}.`
    : manual || !canCheck ? null
    : updated && !waiting ? `Updated ${ago(updated)}.` : owner && (checking || loading) ? <>Checked <Unread of="4m ago" /></>
    : checked?.supported ? `Checked ${ago(checked.checked_at)}.` : null

  const bar = useRef<(Under & { key: number }) | null>(null), was = useRef(on), [stands, setStands] = useState(false)
  if (now) bar.current = { ...now, key: press?.at ?? 0 }
  const shows = on || was.current || stands
  if (was.current !== on) {
    was.current = on
    setStands(!on)
    if (!on && !wrong && !failed && !press && run?.status !== 'running') bar.current = { ...bar.current!, at: 100, to: 100 }
  }
  useEffect(() => {
    if (!stands) return
    const timer = window.setTimeout(() => setStands(false), STANDS)
    return () => window.clearTimeout(timer)
  }, [stands])
  useEffect(showsUpdate, [])
  const days = press?.news.length ? press.news : changesOf(pending(hub), app), news = useRef(days)
  if (days.length || !shows) news.current = days

  // What he pressed keeps its place and its words until it is done.
  const says = press && (on || checking) ? press.said : !waiting ? 'Check now' : failed ? 'Try again' : 'Update now'
  const act = () => pressUpdate(says)
  return {
    status, label, note,
    // One ring a row: its button has it while it checks, the bar shows an install.
    ringed: !on && (loading || (checking && !waiting && !canCheck)),
    reason: manual ? checked.reason : null,
    button: (on || (!loading && (waiting || canCheck))) && <button type="button" className={`button${(on && press ? press.offered : waiting) ? ' success' : ''}`} disabled={checking || on} onClick={act}><Waits on={checking} failed={!!wrong}>{says}</Waits></button>,
    bar: <Folds>{shows && <Bar {...bar.current!} />}</Folds>,
    // Retry is the button again, but a look that failed installs nothing that stands there.
    pill: wrong && !on && <ErrorPill retry={unread && waiting ? () => void checkUpdates() : act} busy={checking} detail={unread ? wrong : undefined}>{unread ? "Couldn't check for updates." : wrong}</ErrorPill>,
    news: <Folds>{news.current.length > 0 && <ChangeList days={news.current} />}</Folds>,
  }
}

function UpdateStatus() {
  const { status: { hub }, label, ringed, note, reason, button, bar, pill, news } = useUpdateView()
  return <Group>
    <Item label={<span role="status">{ringed ? <WaitLine>{label}</WaitLine> : label}</span>} note={<Folds>{note}</Folds>} foot={bar}>{button}</Item>
    {hub?.agent && <AgentVersion agent={hub.agent} />}
    {reason && <p className="settings-note">{reason}</p>}
    {pill}
    {news}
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
  return { seq: ui.seq, commit: ui.commit, ...('least' in ui && typeof ui.least === 'string' && { least: ui.least }) }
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
const marks: Partial<Record<DeviceState, [IconName, tone: string]>> = { Current: ['check', 'ok'], 'Updates when it opens': ['clock', 'info'], 'App update ready': ['download', 'warn'] }
function Devices({ status }: { status: Updates }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(() => knownDevices.get('') ?? cameBack?.devices ?? null)
  useKnown(knownDevices, '', devices)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const { hub, app, press, updated } = status
  // This device while he updates it: the word it had, and it is current once that is done.
  const word = useRef<DeviceState>('Current')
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
        const is = deviceStatus(d, latest, here, ready, Boolean(app) && !pending(hub).length && !under(status))
        const label = !d.current ? is : press ? word.current : (word.current = updated && is === 'Updates when it opens' ? 'Current' : is)
        const [mark, tone] = marks[label] ?? [null, 'muted'], open = lastOpen(d)
        return <details key={d.id}>
          <summary>
            <Icon name={deviceIcon(d.name, d.app?.platform)} />
            <span className="update-name">{d.name}{d.current && <small>This device</small>}{open && <small className="update-last">Last open {ago(open)}</small>}</span>
            <span className="update-state" data-tone={tone}>{mark && <Icon name={mark} size={16} />}{label}</span>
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
      <UpdateStatus />
      <Automatic hub={status.hub} disabled={under(status) !== null || status.checking} />
      {owner && <Devices status={status} />}
    </div>
  </Page>
}
