// Agents and Machines, the two lists the bar opens over whatever he has open: the sessions by their state
// (OverviewBody) and what is scheduled; and each machine with its CPU, memory and disk while it is looked at, the
// services, the Kimaki logs (Logs.tsx, read only) and the accounts and keys agents run on.

import { AddComputer, useAddsComputers } from './AddComputer.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { OpenForm } from '../../src/form-types.ts'
import type { Service, SessionSummary } from './api.ts'
import { agentless, NoAgents, StartsHere } from './ConnectComputer.tsx'
import { Empty } from './Empty.tsx'
import { EmbeddedPanels, InboxRead, Panel, ScheduledPanel, type Jump } from './Panels.tsx'
import { PanelTabs } from './PanelTabs.tsx'
import { useKeepTab } from './tab-memory.ts'
import { Act, Behind, Group, Item, Thing } from './SettingsKit.tsx'
import { Cards, PushesHere } from './PushesHere.tsx'
import { MachineFace } from './MachineFace.tsx'
import { TerminalSwitch } from './TerminalPage.tsx'
import { PHONE, useMediaQuery } from './viewport.ts'
import { Icon } from './icons.tsx'
import { OverviewBody, useNeedsYou, useWaits } from './Overview.tsx'
import { AskedBody, hasAsked } from './Asked.tsx'
import { hasToday, TodayBody } from './Today.tsx'
import { liveRows } from './live-rows.ts'
import { StillRows } from './StillRows.tsx'
import { useRowsGlide } from './rows-glide.ts'
import { pickShell, TERMINAL_FEATURE, TERMINAL_ROUTE, useShells } from './terminal-live.ts'
import { FailedBackup, HubCopies, useCopyTrouble } from './Replicas.tsx'
import { Avatar } from './Avatar.tsx'
import { authorColor, machineBotId } from './scope.ts'
import { awaySince } from './computer-away.ts'
import { useMachineName, useStore } from './store.ts'
import { Accounts, AccountsUnread, NoPlan, UsageLink } from './Accounts.tsx'
import { readFleetAgain, useFleet, useFleetFailed } from './fleet.ts'
import { Unread } from './LoadingRows.tsx'
import { Tally } from './Tally.tsx'
import { fromTime } from './text.ts'
import { CountBadge } from './CountBadge.tsx'
import { Logs } from './Logs.tsx'
import { MeasureBar, Spark, type Measure } from './Measure.tsx'
import { selectLogs, useLogAccess, useMachineLogs } from './machine-log.ts'
import { MACHINE_LIVE_FEATURE, useMachineLive, useMachinesAsked, useMachinesEarlier, useMachinesFailed, readMachinesAgain, usePlans, usePlansAsked, usePlansEarlier, usePlansFailed, usePlansSilent, readPlansAgain, type Machine } from './dashboard-reports.ts'
import { every } from './seconds.ts'
export { MACHINE_LOG_FEATURE, type LogLine } from './machine-log.ts'
export { MACHINE_LIVE_FEATURE, type MachineLive } from './dashboard-reports.ts'

// Hubs that send each machine's numbers and Kimaki log (docs/terminal.md) list these in
// /client/state features. Until then those parts are not drawn at all.
const useFeature = (name: string) => useStore((d) => d.state?.features?.includes(name) === true)

// ---- small parts ----
const gb = (bytes: number) => (bytes >= 1e12 ? `${+(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`)
/** What is used of what there is, its unit said once where both have the same. */
const usedOf = ({ used, total }: { used: number; total: number }) => { const one = gb(used), all = gb(total); return `${one.slice(-2) === all.slice(-2) ? one.slice(0, -3) : one} of ${all}` }
const pct = (used: number, total: number) => (total ? Math.round((used / total) * 100) : 0)

// What the hub said within this time is as good as now.
const NOW_MS = 30_000
function useFrom(earlier: number | undefined) {
  const [, again] = useState(0)
  const left = earlier === undefined ? 0 : earlier + NOW_MS - Date.now()
  useEffect(() => {
    if (left < 0 || earlier === undefined) return
    const timer = window.setTimeout(() => again((n) => n + 1), left + 1)
    return () => window.clearTimeout(timer)
  }, [earlier])
  return earlier !== undefined && left < 0 ? earlier : undefined
}

// `value` null: not known yet, `detail` is then as long as what comes. The row stands as it will, so nothing moves when the number comes.
function Meter({ label, of, value, detail, children }: { label: string; of: Measure; value: number | null; detail: string; children?: React.ReactNode }) {
  if (value === null) return (
    <div className="db-meter" aria-hidden="true">
      <span className="db-meter-label">{label}</span>
      <span className="db-meter-value num"><Unread of="62%" /></span>
      {children ?? <MeasureBar part={null} />}
      <span className="db-meter-detail num"><Unread of={detail} /></span>
    </div>
  )
  return (
    <div className="db-meter" data-measure={of} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}%, ${detail}`}>
      <span className="db-meter-label">{label}</span>
      <span className="db-meter-value num">{value}%</span>
      {children ?? <MeasureBar part={value / 100} />}
      <span className="db-meter-detail num">{detail}</span>
    </div>
  )
}

/** A third of a row's line: its name and its number over a thin bar. */
function Mini({ label, of, value }: { label: string; of: Measure; value: number | null }) {
  if (value === null) return <span className="db-meter" aria-hidden="true"><span className="db-meter-label">{label}</span><b className="num"><Unread of="62%" /></b><MeasureBar part={null} /></span>
  return <span className="db-meter" data-measure={of} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}><span className="db-meter-label">{label}</span><b className="num">{value}%</b><MeasureBar part={value / 100} /></span>
}

// ---- machines ----
function Machines({ machines, state: fleet, earlier, live, onLog, onOpen }: { machines: ReturnType<typeof useFleet>['machines']; /** What they do: read, on its way, or not to be had. */ state: 'read' | 'unread' | 'failed'; earlier: boolean; live: Record<string, Machine>; onLog: Open; onOpen: Open }) {
  const liveOn = useFeature(MACHINE_LIVE_FEATURE)
  const logOn = useLogAccess()
  // The hub tells everyone that it has one; the page is its owner's alone (pages.tsx).
  const terminalOn = useFeature(TERMINAL_FEATURE) && useStore((d) => d.state?.hub_owner !== false)
  const shells = useShells()
  const state = useStore((d) => d.state)
  const machineName = useMachineName()
  const { dismissed } = useNeedsYou()
  const asking = useMachinesAsked(), noAnswer = useMachinesFailed()
  const phone = useMediaQuery(PHONE), [open, setOpen] = useState<string | null>(null)
  if (!machines.length) return null
  const marks = (m: (typeof machines)[number]) => {
    const n = (state: 'waiting' | 'failed') => Math.max(0, m[state] - dismissed.filter((d) => d.state === state && d.machine?.toLowerCase() === m.name.toLowerCase()).length)
    const waiting = n('waiting'), failed = n('failed')
    if (fleet !== 'read' || m.online === false || !(m.running || waiting || failed)) return null
    return <span className="db-machine-state">{m.running > 0 && <Tally of="running" n={m.running} />}{waiting > 0 && <Tally of="waiting" n={waiting} />}{failed > 0 && <span className="db-failed"><Tally of="failed" n={failed} /></span>}</span>
  }
  const says = (m: (typeof machines)[number]) => (fleet !== 'read' ? null : m.online === false ? awaySince(m) : m.online === null ? 'No agent' : null)
  if (phone) {
    const one = machines.find((m) => m.name === open), s = one && live[one.name]
    return (
      <Cards className={`in-lines now-or-earlier${earlier ? ' earlier' : ''}`}>
        <Group>
          {machines.map((m) => {
            const s = live[m.name]
            return <Item key={m.name} lead={<MachineFace machine={m.name} named />} label={machineName(m.name)} when={marks(m)} value={says(m)} opens={() => setOpen(m.name)}
              note={m.online !== false && (s || (asking && !noAnswer)) && <span className="db-mini">
                <Mini label="CPU" of="cpu" value={s ? Math.round(s.load.at(-1) ?? 0) : null} />
                <Mini label="Memory" of="memory" value={s ? pct(s.mem.used, s.mem.total) : null} />
                <Mini label="Disk" of="disk" value={s ? pct(s.disk.used, s.disk.total) : null} />
              </span>} />
          })}
        </Group>
        <FailedBackup />
        <HubCopies wrong />
        {one && (
          <Behind title="Machines" onBack={() => setOpen(null)}>
            <Thing picture={<MachineFace machine={one.name} named />} name={machineName(one.name)}>{marks(one) ?? says(one) ?? 'Idle'}</Thing>
            {s && one.online !== false && (
              <Group>
                <Item label="CPU" note={<span data-measure="cpu"><Spark values={s.load} /></span>} value={`${Math.round(s.load.at(-1) ?? 0)}% of ${s.cpu.length} ${s.cpu.length === 1 ? 'core' : 'cores'}`} />
                <Item label="Memory" note={<MeasureBar of="memory" part={s.mem.used / s.mem.total} />} value={usedOf(s.mem)} />
                <Item label="Disk" note={<MeasureBar of="disk" part={s.disk.used / s.disk.total} />} value={usedOf(s.disk)} />
              </Group>
            )}
            {!s && one.online !== false && liveOn && !asking && !noAnswer && <p className="db-quiet">Not measured.</p>}
            {(logOn || terminalOn) && (
              <Group>
                {terminalOn && one.online !== false && <Act icon="terminal" opens onPress={() => { pickShell(one.name); onOpen(TERMINAL_ROUTE) }}>Open terminal</Act>}
                {logOn && <Act icon="feed" opens onPress={() => onLog(one.name)}>Log</Act>}
              </Group>
            )}
            {terminalOn && <Group><TerminalSwitch machine={one.name} /></Group>}
            <HubCopies machine={one.name} />
            {one.online === false && liveOn && <StartsHere machine={one.name}><p className="db-quiet">No numbers while it is offline.</p></StartsHere>}
          </Behind>
        )}
      </Cards>
    )
  }
  return (
    <section className="db-panel" aria-label="Machines">
      <div className="db-machines">
        {machines.map((m) => {
          const s = live[m.name]
          const name = machineName(m.name)
          const off = m.online === false
          // The hub counts every wait and failure on the machine; what he dismissed is his own.
          const left = (state: 'waiting' | 'failed') => Math.max(0, m[state] - dismissed.filter((d) => d.state === state && d.machine?.toLowerCase() === m.name.toLowerCase()).length)
          const waiting = left('waiting'), failed = left('failed')
          const cls = fleet !== 'read' ? 'unknown' : !m.online ? 'idle' : failed ? 'bad' : waiting ? 'warn' : 'ok'
          const cpu = s ? Math.round(s.load.at(-1) ?? 0) : null
          return (
            <div key={m.name} className={`db-machine ${cls}`}>
              <div className="db-machine-head">
                <span className="db-machine-icon" aria-hidden="true">
                  <Avatar id={(state && machineBotId(state, m.name)) ?? m.name} name={name} size="panel" machine={m.name} />
                </span>
                <span className="db-machine-words">
                  <b className="db-machine-name" dir="auto" style={{ color: state ? authorColor(state, undefined, '', m.name) : undefined }}>
                    {name}
                  </b>
                  <span className="db-machine-state">
                    {fleet === 'unread' ? <Unread of="000" /> : fleet === 'failed' ? null : off ? awaySince(m) : m.running || waiting ? <>
                      {m.running > 0 && <Tally of="running" n={m.running} />}
                      {waiting > 0 && <Tally of="waiting" n={waiting} />}
                    </> : m.online === null ? 'No agent' : 'Idle'}
                    {failed > 0 && !off && <span className="db-failed"><Tally of="failed" n={failed} /></span>}
                  </span>
                </span>
                {(logOn || terminalOn) && (
                  <span className="db-machine-acts">
                    {logOn && <button type="button" className="icon-button" onClick={() => onLog(m.name)} aria-label={`Log of ${name}`} title="Log"><Icon name="feed" /></button>}
                    {terminalOn && <button type="button" className="icon-button" data-live={shells.some((x) => x.machine === m.name && !x.ended) || undefined} onClick={() => { pickShell(m.name); onOpen(TERMINAL_ROUTE) }} aria-label={`Terminal on ${name}`} title="Terminal"><Icon name="terminal" /></button>}
                  </span>
                )}
              </div>
              {s && !off ? (
                <div className={`db-meters now-or-earlier${earlier ? ' earlier' : ''}`}>
                  <Meter label="CPU" of="cpu" value={cpu!} detail={`${s.cpu.length} ${s.cpu.length === 1 ? 'core' : 'cores'}`}>
                    <Spark values={s.load} />
                  </Meter>
                  <Meter label="Memory" of="memory" value={pct(s.mem.used, s.mem.total)} detail={`${gb(s.mem.used)} of ${gb(s.mem.total)}`} />
                  <Meter label="Disk" of="disk" value={pct(s.disk.used, s.disk.total)} detail={`${gb(s.disk.total - s.disk.used)} free`} />
                </div>
              ) : off && liveOn ? (
                <StartsHere machine={m.name}><p className="db-quiet">No numbers while it is offline.</p></StartsHere>
              ) : noAnswer ? null : asking ? (
                <div className="db-meters">
                  <Meter label="CPU" of="cpu" value={null} detail="16 cores"><i className="db-spark to-come" /></Meter>
                  <Meter label="Memory" of="memory" value={null} detail="18 of 64 GB" />
                  <Meter label="Disk" of="disk" value={null} detail="420 GB free" />
                </div>
              ) : liveOn ? (
                <p className="db-quiet">Not measured.</p>
              ) : null}
              <HubCopies machine={m.name} />
            </div>
          )
        })}
      </div>
      <FailedBackup />
      <HubCopies />
    </section>
  )
}

// Only the visible tab watches a machine, log or account feed.
type AgentTab = Exclude<SessionSummary['state'], 'idle'> | 'scheduled' | 'today' | 'asked'
// Today has what got done too, so it takes the place of Done where the hub can tell it.
export const agentTabs = (): readonly AgentTab[] => (hasToday() ? ['today', ...(hasAsked() ? ['asked'] as const : []), 'busy', 'waiting', 'failed', 'scheduled'] : ['busy', 'waiting', 'failed', 'done', 'scheduled'])
export const firstAgentTab = (): AgentTab => agentTabs()[0]!
// `chosen: false`: the tab was picked for him (Waiting while something waits), so it is not his last tab.
// This filters the viewer's schedules, including those in a chat they lost.
// App uses `channelId` for panels that follow or close with the current chat.
export type DashboardView = { kind: 'agents'; tab?: AgentTab; scheduledChannelId?: string; chosen?: false } | { kind: 'machines'; tab?: MachineTab; chosen?: false }
export type DashboardKind = DashboardView['kind']

// The alert on Machines and the two counts in Services always describe the same fleet,
// even when the list below is narrowed to the open thread or agent.
type ServiceCounts = { failed: number; broken: string[]; healthy: number; label: string }
// Worked out once for each list, and the same while it says the same: the list is another one with each reading of how
// much memory a service takes, which no count says.
const counted = new WeakMap<Service[], ServiceCounts>()
const NOTHING: ServiceCounts = { failed: 0, broken: [], healthy: 0, label: '' }
function countServices(services: Service[] | null): ServiceCounts {
  if (!services) return NOTHING
  let counts = counted.get(services)
  if (!counts) {
    const broken = services.filter(s => s.status === 'failed' || s.status === 'restarting').map(s => s.unit), failed = broken.length
    const healthy = services.filter(s => s.status === 'running' || s.status === 'waiting').length
    counted.set(services, counts = { failed, broken, healthy, label: [failed && `${failed} failed`, healthy && `${healthy} healthy`].filter(Boolean).join(', ') })
  }
  return counts
}
export const useServiceCounts = () => useStore(d => countServices(d.services), (a, b) => a.healthy === b.healthy && a.broken.join() === b.broken.join())

type MachineTab = 'stats' | 'services' | 'logs' | 'usage'
export const MACHINE_TABS: readonly MachineTab[] = ['stats', 'services', 'logs', 'usage']
type Open = (id: string) => void

function Stats({ onLog, onOpen }: { onLog: Open; onOpen: Open }) {
  const { machines, read } = useFleet(), phone = useMediaQuery(PHONE)
  const live = useMachineLive(), earlier = useFrom(useMachinesEarlier()), numbers = useMachinesFailed(), fleet = useFleetFailed()
  if (!machines.length && read !== 'not yet') return <Empty icon="server" title="No machines connected" />
  const online = machines.filter(m => m.online).length
  return <>
    {/* One line for both, and its Retry reads both. */}
    {(fleet || numbers) && <InboxRead line error={fleet ? "Couldn't load the machines." : "Couldn't load the numbers."} retry={() => { if (fleet) readFleetAgain(); if (numbers) readMachinesAgain() }} />}
    {!(fleet && read === 'not yet') && <h3 className={phone ? 'db-list-head' : 'db-h'}>{read === 'not yet' ? <Unread of={`${machines.length} of ${machines.length} online`} /> : `${online} of ${machines.length} online`}{earlier && <span className="db-list-says db-from num">from {fromTime(earlier)}</span>}</h3>}
    <Machines machines={machines} state={read !== 'not yet' ? 'read' : fleet ? 'failed' : 'unread'} earlier={earlier !== undefined} live={live} onLog={onLog} onOpen={onOpen} />
    <AddsComputer />
  </>
}

function AddsComputer() {
  const on = useAddsComputers()
  const [open, setOpen] = useState(false)
  if (!on) return null
  return <>
    <button type="button" className="button db-add-computer" onClick={() => setOpen(true)}><Icon name="plus" size={16} />Add a computer</button>
    {open && <AddComputer onClose={() => setOpen(false)} />}
  </>
}

function Usage({ onOpen }: { onOpen: Open }) {
  const accounts = usePlans(), asking = usePlansAsked(), failed = usePlansFailed(), earlier = useFrom(usePlansEarlier()), silent = usePlansSilent()
  const [now, setNow] = useState(Date.now())
  useEffect(() => every(30_000, () => setNow(Date.now())), [])
  if (!accounts && failed) return <InboxRead wait={<AccountsUnread />} error="Couldn't load the accounts." retry={readPlansAgain} />
  if (!accounts && asking) return <AccountsUnread />
  if (!accounts?.length) return <NoPlan silent={silent}><UsageLink onOpen={onOpen} /></NoPlan>
  return <div className={`now-or-earlier${earlier ? ' earlier' : ''}`}>{failed && <InboxRead line error="Couldn't load the accounts." retry={readPlansAgain} />}<Accounts accounts={accounts} now={now} onOpen={onOpen} /></div>
}

function MachineList({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  return <div ref={body} className="panel-body">{children}</div>
}

function MachineTabs({ tab: asked = 'stats', setTab, onOpen, services }: { tab?: MachineTab; setTab: (tab: MachineTab) => void; onOpen: Open; services: ReactNode }) {
  // Services, logs and accounts are the hub owner's: anyone else is not offered what never comes.
  const owner = useStore((d) => d.state?.hub_owner !== false), tab = owner ? asked : 'stats'
  const logs = useMachineLogs(tab === 'logs'), { failed } = useServiceCounts(), oldCopies = useCopyTrouble().length
  const noAgents = useStore(agentless)
  // Pressed again, Services goes back to its list from one that is open.
  const [again, setAgain] = useState(0)
  return <>
    {owner && <div className="panel-meta dashboard-tabs"><PanelTabs instant label="Machines" value={tab} onChange={next => { if (next === tab) setAgain(n => n + 1); setTab(next) }} tabs={[
      { id: 'stats', label: <>Stats <CountBadge count={oldCopies} /></> }, { id: 'services', label: <>Services <CountBadge count={failed} /></> }, { id: 'logs', label: 'Logs' }, { id: 'usage', label: 'Usage' },
    ]} /></div>}
    {/* The hub's own computer has services with no agent on it too. */}
    {noAgents && tab !== 'services' ? <div className="panel-body"><NoAgents icon="server" title="No machines yet">{tab === 'usage' && <UsageLink onOpen={onOpen} />}</NoAgents></div> : tab === 'services' ? <EmbeddedPanels key={again} value>{services}</EmbeddedPanels> : (
      tab === 'logs' ? <div className="panel-body logs-tab">{logs ? <Logs logs={logs} /> : <Empty icon="feed" title="No machine logs available" />}</div>
        : <MachineList key={tab}>{tab === 'stats' ? <Stats onOpen={onOpen} onLog={name => { selectLogs([name]); setTab('logs') }} /> : <Usage onOpen={onOpen} />}</MachineList>
    )}
  </>
}

type DashboardActions = { onClose: () => void; onOpen: Open; onForm: (form: OpenForm) => void; onJump: Jump; show: (view: DashboardView) => void }
function AgentList({ list, onOpen, onForm, onJump }: { list: Exclude<AgentTab, 'scheduled'> } & Pick<DashboardActions, 'onOpen' | 'onForm' | 'onJump'>) {
  return <StillRows className="panel-body" {...liveRows}>{list === 'today' ? <TodayBody onOpen={onOpen} onForm={onForm} onJump={onJump} /> : list === 'asked' ? <AskedBody onOpen={onOpen} onJump={onJump} /> : <OverviewBody only={list} onOpen={onOpen} onForm={onForm} />}</StillRows>
}

function AgentTabs({ view, onOpen, onForm, onJump, onClose, show }: DashboardActions & { view: Extract<DashboardView, { kind: 'agents' }> }) {
  const today = useStore(hasToday), { scheduledChannelId: channelId } = view
  const asked = useStore(hasAsked)
  const tab = !view.tab || (view.tab === 'done' && today) || (view.tab === 'today' && !today) || (view.tab === 'asked' && !asked) ? firstAgentTab() : view.tab
  const waiting = useWaits().rows.length
  const names: Record<AgentTab, ReactNode> = { today: 'Today', asked: 'Asked', busy: 'Running', waiting: <>Waiting <CountBadge count={waiting} /></>, failed: 'Failed', done: 'Done', scheduled: 'Scheduled' }
  return <>
    <div className="panel-meta dashboard-tabs"><PanelTabs<AgentTab> instant label="Agents" value={tab} onChange={next => show({ kind: 'agents', tab: next })} tabs={agentTabs().map((id) => ({ id, label: names[id] }))} /></div>
    {tab === 'scheduled' ? <EmbeddedPanels value>
      <ScheduledPanel key={channelId ?? 'all'} opening={view} channelId={channelId} onOpen={onOpen} onJump={onJump} onClose={onClose} />
    </EmbeddedPanels> : <AgentList key={tab} list={tab} onOpen={onOpen} onForm={onForm} onJump={onJump} />}
  </>
}

export function DashboardPanel({ view, services, ...actions }: DashboardActions & { view: DashboardView; services: ReactNode }) {
  const viewer = useStore(d => d.viewerVersion ?? 0)
  const agents = view.kind === 'agents'
  const waits = useWaits(), { broken } = useServiceCounts(), oldCopies = useCopyTrouble()
  // Each notes what it showed him as needing him, so only a wait begun since then takes Agents to Waiting, and only a
  // service or a copy gone wrong since then takes Machines to its tab.
  useKeepTab(view.kind, view.tab ?? (agents ? firstAgentTab() : 'stats'), view.chosen !== false, agents ? waits.keys : [...broken, ...oldCopies])
  return (
    <Panel key={viewer} title={agents ? 'Agents' : 'Machines'} icon={agents ? 'robot' : 'server'} kind={view.kind} anchor={`.${view.kind}-button, .user-panel-more`} onClose={actions.onClose}>
      {view.kind === 'agents' ? <AgentTabs {...actions} view={view} />
        : <PushesHere><MachineTabs tab={view.tab} setTab={tab => actions.show({ kind: 'machines', tab })} onOpen={actions.onOpen} services={services} /></PushesHere>}
    </Panel>
  )
}
