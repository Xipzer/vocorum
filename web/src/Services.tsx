// Services on the hub's machine that agents started. What is broken comes first, with why and what to do beside it;
// then the web apps agents launched; then the rest, folded by the project whose thread looks after each.
// With a thread open there are two tabs, This thread and All. The one chosen is kept on this device: with "This thread",
// each thread opened shows its own, and a page with no thread shows them all until a thread is open again.

import { type Called, sieve } from '../../src/finder.ts'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { lasted } from './expected.ts'
import { askAbout, firstOf, StartedRows, useStartedPrograms, useStopStarted, type Started } from './StartedPrograms.tsx'
import { api, showsServices, type Service, type ServicesHost, type ServiceEvent, type ServiceOutcome, type ServiceVerb } from './api.ts'
import { AskButton, useAskAgent, type Ask } from './AskAgent.tsx'
import { howAway, noneSaidYet, noneWhileAway } from './computer-away.ts'
import { NoAgents } from './ConnectComputer.tsx'
import { openSiteInWorkspace } from './board-route.ts'
import { HoldRow, type RowAction } from './HoldRow.tsx'
import { Icon } from './icons.tsx'
import { liveRows } from './live-rows.ts'
import { useRowsGlide } from './rows-glide.ts'
import { Logs } from './Logs.tsx'
import { askAboutOther, LOOK_MS, OtherServices, useMachinesOff, useOtherServices, useUnplaced } from './MachineServices.tsx'
import { SERVICE_LOG_FEATURE, useServiceLog } from './service-log.ts'
import { Empty } from './Empty.tsx'
import { Panel } from './Panels.tsx'
import { PanelTabs } from './PanelTabs.tsx'
import { ServiceLine } from './ServiceLine.tsx'
import { memoryRoom, wholeMemory, SERVICE_DOT, SERVICE_LABEL, serviceBroken, short } from './service-words.ts'
import { lastRead } from './last-read.ts'
import { Outline, Unread } from './LoadingRows.tsx'
import { Outlines } from './Outlines.tsx'
import { below, Sheet, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { store, useMachineName, useStore } from './store.ts'
import { ageIn, ahead, clock, clockSeconds, dateTime, plain, relative } from './text.ts'
import { cadence } from './schedule-words.ts'
import { timeZone, untilTime } from './time-format.ts'
import { whileSeen } from './while-seen.ts'
import { useLaunchedSites, type LaunchedSite } from './workspace-items.ts'
import { FormError } from './ErrorNote.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { useAwaySaid } from './hub-away.ts'
import { because, couldNotRead } from './failure.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { FINDS } from './keyboard-asks.ts'


function until(iso: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - hubNow()
  return ms <= 0 ? 'due now' : `next ${ms < 3_600_000 ? ahead(iso) : untilTime(Date.parse(iso))}`
}

// By the clock of this device, where that is another one than the hub's.
const oftenHere = ({ schedule, hours, next }: Service) => hours && hours.zone !== timeZone()
  ? cadence(hours.cron, hours.zone, next ? Date.parse(next) : undefined).replace(/^(Every|Week)/, (word) => word.toLowerCase()) : schedule
// A scheduled job in one line: how often, and how its last run went ("Runs every 2 hours · last
// run failed 24 min ago: <why>"). An older hub sends neither the schedule nor the run, so the
// job's own state stands in for the last run then, without a reason.
function scheduleLine(timer: Service, job: Service | undefined) {
  const often = oftenHere(timer), head = timer.status === 'stopped' ? 'Schedule paused' : often ? `Runs ${often}` : 'Runs on a schedule'
  if (job?.status === 'running' || job?.status === 'starting') return { tone: 'ok', text: `${head} · running now` }
  const last = job?.lastRun ?? (job && job.since && (job.status === 'failed' || job.status === 'waiting' || job.status === 'stopped') ? { at: job.since, ok: job.status !== 'failed', error: null } : null)
  if (!last) return { tone: timer.status === 'stopped' ? 'warn' : 'ok', text: `${head} · has not run yet` }
  const tail = last.ok ? `last run passed ${relative(last.at)}` : `last run failed ${relative(last.at)}${last.error ? `: ${inSentence(last.error)}` : ''}`
  return { tone: !last.ok ? 'bad' : timer.status === 'stopped' ? 'warn' : 'ok', text: `${head} · ${tail}` }
}

// Version changes come several to a run (each step of a sync moves the checkout): those of one
// unit within half an hour of each other read as one row, "4 new versions · a → e".
type HistoryRow = ServiceEvent & { count: number }
function historyRows(events: ServiceEvent[]): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const [i, e] of events.entries()) {
    // One run has one version: a hub from before `invocation` (services.ts) wrote every commit made beside a run as one.
    if (e.kind === 'version' && events.some((o, j) => j > i && o.kind === 'version' && o.unit === e.unit && o.at === e.at)) continue
    const last = rows.at(-1)
    if (last && e.kind === 'version' && last.kind === 'version' && last.unit === e.unit && last.at - e.at < 30 * 60_000) {
      const from = e.detail?.split(' → ')[0], to = last.detail?.split(' → ').at(-1)
      rows[rows.length - 1] = { ...last, count: last.count + 1, detail: from && to ? `${from} → ${to}` : last.detail }
    } else rows.push({ ...e, count: 1 })
  }
  return rows
}

// A timer and the service it runs read as one scheduled job.
function scheduled(timer: Service, all: Service[]): Service['status'] {
  const job = all.find((s) => s.unit === timer.runs)
  if (job && (job.status === 'failed' || job.status === 'restarting')) return job.status
  if (job?.status === 'running' || job?.status === 'starting') return 'running'
  return timer.status
}

// ---- what can be done with one ----

// A service made for one run (systemd-run) that failed: there is nothing to start again, only its mark to take away.
const oneOff = (s: Service) => s.transient && s.kind === 'service' && !s.timer
const jobOf = (s: Service, all: readonly Service[]) => (s.runs ? all.find((x) => x.unit === s.runs) : undefined)
const reasonOf = (s: Service, all: readonly Service[]) => (jobOf(s, all) ?? s).lastRun?.error ?? null

/** What an action asks before it runs. A timer's own words: Run now starts its job once, Pause and Resume stop and start the timer. */
function question(s: Service, verb: ServiceVerb, job: boolean): { title: string; label: string; subtitle: string; icon: 'pause' | 'stop' | 'play' | 'retry' | 'clear'; red: boolean } {
  const name = short(s.unit)
  if (s.kind === 'timer') return job
    ? { title: `Run ${name} now?`, label: 'Run now', subtitle: 'The schedule stays as it is.', icon: 'play', red: false }
    : verb === 'stop'
      ? { title: `Pause the schedule of ${name}?`, label: 'Pause schedule', subtitle: 'A run in progress finishes.', icon: 'pause', red: false }
      : { title: `Resume the schedule of ${name}?`, label: 'Resume schedule', subtitle: 'It runs on its schedule again.', icon: 'play', red: false }
  if (verb === 'clear') return { title: `Clear ${name}?`, label: 'Clear', subtitle: 'Only takes it off this list.', icon: 'clear', red: false }
  const up = s.status === 'running' && s.since ? `Up for ${lasted(hubNow() - Date.parse(s.since))}.` : s.status === 'restarting' ? 'It keeps crashing.' : ''
  const hub = s.unit === 'vocorum.service' && verb !== 'start' ? 'The app reconnects when it is back.' : ''
  const label = verb === 'start' ? 'Start' : verb === 'stop' ? 'Stop' : 'Restart'
  return { title: `${label} ${name}?`, label, subtitle: [up, hub].filter(Boolean).join(' ') || 'On the hub’s computer.', icon: verb === 'stop' ? 'stop' : verb === 'start' ? 'play' : 'retry', red: verb === 'stop' }
}
type Doing = { verb: ServiceVerb; target: string }
const pressOf = (d: Pick<Doing, 'verb' | 'target'>) => d.verb + d.target
const NOT_DONE: Record<ServiceVerb, string> = { start: 'did not start', stop: 'did not stop', restart: 'did not restart', clear: 'was not cleared' }
function doings(s: Service, all: readonly Service[], clears: boolean): Array<Doing & { label: string; name: string; icon: 'pause' | 'stop' | 'play' | 'retry' | 'clear'; disabled?: boolean }> {
  const make = (verb: ServiceVerb, target = s.unit) => {
    const q = question(s, verb, target !== s.unit)
    return { verb, target, label: q.label, name: `${q.label}: ${short(s.unit)}`, icon: q.icon }
  }
  if (s.kind === 'timer') {
    const job = jobOf(s, all), runs = job?.status === 'running' || job?.status === 'starting'
    return [...(job ? [{ ...make('start', job.unit), ...(runs && { label: 'Running', disabled: true }) }] : []), make(s.status === 'stopped' ? 'start' : 'stop')]
  }
  if (s.status === 'failed' && oneOff(s)) return clears ? [make('clear')] : []
  if (['running', 'starting', 'restarting', 'waiting'].includes(s.status)) return [make('restart'), ...(s.keeps ? [] : [make('stop')])]
  return [make('start'), ...(s.status === 'failed' && clears ? [make('clear')] : [])]
}

/** The words an agent is asked with: what is wrong, since when, and where its log is. */
function askOf(s: Service, all: readonly Service[], status: Service['status']): Ask {
  const job = jobOf(s, all), name = short(s.unit), why = reasonOf(s, all), at = (job ?? s).lastRun?.at ?? (job ?? s).since
  const cause = why ? `: \u201c${why}\u201d` : ''
  return {
    threads: s.threads.length ? s.threads : (job?.threads ?? []),
    text: status === 'restarting' ? `${name} keeps crashing${s.restarts > 1 ? `, ${s.restarts} times so far` : ''}${cause}. Find the cause and fix it, then check that it stays up.`
      : status === 'failed' ? `${name} failed${at ? ` ${dateTime(at)}` : ''}${cause}. Find the cause and fix it${oneOff(s) ? '' : ', then run it again'}.`
        : `About ${name}: `,
    read: `Its log: journalctl --user -u ${job?.unit ?? s.unit} -n 200`,
  }
}

// A web app an agent launched: its state, where it is, and a click shows it in its thread's Workspace.
function SiteRow({ site }: { site: LaunchedSite }) {
  const machineName = useMachineName()
  const state = site.site.status === 'running' ? 'Running' : site.site.status === 'stopped' ? 'Stopped' : 'Not checked'
  return (
    <button type="button" className="service-row two" onClick={() => openSiteInWorkspace(site.thread, site.id)}>
      <ServiceLine dot={site.site.status === 'running' ? 'ok' : 'idle'} state={state} name={site.title} end={`${state.toLowerCase()} · port ${site.site.port}`}
        under={<span className="service-from" dir="auto">{sideBySide([site.thread_name, site.machine && machineName(site.machine)])}</span>} />
    </button>
  )
}

const SERVICES_TAB = 'servicesTab'
type ServicesTab = 'thread' | 'all'
export const servicesTab = (): ServicesTab => (localStorage.getItem(SERVICES_TAB) === 'thread' ? 'thread' : 'all')
export const chooseServicesTab = (tab: ServicesTab) => localStorage.setItem(SERVICES_TAB, tab)

// What the open view narrows Services to: the thread open, or the agent (by machine) a page belongs
// to (a machine's direct messages, an agent's own page).
export type ServicesScope = { thread: string } | { agent: string }
const inScope = (scope: ServicesScope, s: Service) => ('thread' in scope ? s.threads.includes(scope.thread) : Boolean(s.agents?.some((a) => a.toLowerCase() === scope.agent.toLowerCase())))

function stillThere(all: readonly Service[], unit: string, target: string) {
  const row = all.find((s) => s.unit === unit)
  return Boolean(row && (target === unit || (row.runs === target && all.some((s) => s.unit === target))))
}

// The facts behind the question and its two histories. A sibling's update
// or a timer's next tick leaves the current question alone.
function serviceTarget(all: Service[] | null, unit: string | null, scope?: ServicesScope) {
  if (!all || !unit) return Boolean(all)
  const row = all.find(s => s.unit === unit && (!scope || inScope(scope, s)))
  const job = row?.runs ? all.find(s => s.unit === row.runs) : undefined
  return JSON.stringify([unit, row?.kind, row?.status, row?.since, row?.runs,
    job?.unit, job?.status, job?.since, job?.lastRun?.at])
}

// A question asked from the list. It is about the service as it was: once that changed, it goes and does nothing.
function useQuestion(all: Service[] | null, act: (s: Service, d: Doing) => void) {
  const [asked, setAsked] = useState<{ service: Service; doing: Doing; at: SheetAt; facts: string | boolean } | null>(null)
  const stands = asked && serviceTarget(all, asked.service.unit) === asked.facts ? asked : null
  useEffect(() => { if (asked && !stands) setAsked(null) }, [asked, stands])
  const q = stands && question(stands.service, stands.doing.verb, stands.doing.target !== stands.service.unit)
  return {
    ask: (service: Service, doing: Doing, from: Element) => setAsked({ service, doing, at: below(from), facts: serviceTarget(all, service.unit) }),
    sheet: stands && q && <Sheet opening={stands} onClose={() => setAsked(null)} spec={{ at: stands.at, title: q.title, subtitle: q.subtitle, confirm: true, groups: [[{ label: q.label, icon: q.icon, red: q.red, costly: true,
      run: () => { if (serviceTarget(store.data.services, stands.service.unit) === stands.facts) act(stands.service, stands.doing) } }]] }} />,
  }
}

// ---- the list ----
type Tools = { machineName: (name: string) => string; all: readonly Service[]; clears: boolean; /** What is under way (pressOf). */ doing: ReadonlySet<string>; open: (unit: string) => void; ask: (s: Service, d: Doing, from: Element) => void; agent: (s: Service, from: Element) => void }

function whenOf(s: Service, status: Service['status'], { all, machineName }: Pick<Tools, 'all' | 'machineName'>): string {
  if (s.awaits) return `waits for ${machineName(s.awaits)}`
  if (status === 'restarting') return s.restarts > 1 ? `crashed ${s.restarts} times` : 'keeps crashing'
  if (status === 'failed') {
    const at = (jobOf(s, all) ?? s).lastRun?.at ?? (jobOf(s, all) ?? s).since
    return `${oneOff(s) ? 'one-off, ' : ''}failed${at ? ` ${relative(at)}` : ''}`
  }
  if (s.kind === 'timer') return status === 'stopped' ? 'paused' : status === 'running' ? 'running now' : until(s.next)
  return status !== 'running' ? SERVICE_LABEL[status].toLowerCase() : s.since ? ageIn(hubNow() - Date.parse(s.since)) : ''
}

/** One that is broken: its reason, and what can be done in sight. */
function BrokenService({ service: s, status, tools }: { service: Service; status: Service['status']; tools: Tools }) {
  const why = reasonOf(s, tools.all)
  const [first] = doings(s, tools.all, tools.clears)
  return (
    <div className="service-broken" data-only={oneOff(s) || undefined}>
      <button type="button" className={`service-row${why ?? s.description ? ' two' : ''}`} onClick={() => tools.open(s.unit)}>
        <ServiceLine dot="failed" state={SERVICE_LABEL[status]} name={short(s.unit)} meta={whenOf(s, status, tools)}
          under={(why ?? s.description) && <span className={why ? 'service-why' : 'service-from'} dir="auto">{why ?? s.description}</span>} />
      </button>
      <span className="service-does" data-row-action="">
        {first && (oneOff(s)
          ? <button type="button" className="button" disabled={tools.doing.has(pressOf(first))} onClick={(e) => tools.ask(s, first, e.currentTarget)}><Waits on={tools.doing.has(pressOf(first))} failed={null}>{first.label}</Waits></button>
          : <button type="button" className="button service-do" disabled={first.disabled || tools.doing.has(pressOf(first))} aria-label={first.name} title={first.label} onClick={(e) => tools.ask(s, first, e.currentTarget)}><Waits icon={first.icon} on={tools.doing.has(pressOf(first))} failed={null} /><span>{first.label}</span></button>)}
        {!(oneOff(s) && first) && <AskButton onAsk={(from) => tools.agent(s, from)} />}
      </span>
    </div>
  )
}

function ServiceRow({ service: s, status, tools }: { service: Service; status: Service['status']; tools: Tools }) {
  const memory = (jobOf(s, tools.all) ?? s).memory
  const actions: RowAction[] = [
    ...doings(s, tools.all, tools.clears).map((d): RowAction => ({ id: `${d.verb}:${d.target}`, label: d.label, name: d.name, icon: d.icon, disabled: d.disabled || tools.doing.has(pressOf(d)), tone: d.icon === 'stop' ? 'destructive' : 'neutral', costly: true, run: (row) => tools.ask(s, d, row) })),
    { id: 'ask', label: 'Ask Agent', name: `Ask agent about ${short(s.unit)}`, icon: 'robot', run: (row) => tools.agent(s, row) },
  ]
  return (
    <HoldRow className="service-hold" label={short(s.unit)} actions={actions}>
      <button type="button" className="service-row" onClick={() => tools.open(s.unit)}>
        <ServiceLine dot={SERVICE_DOT[status]} state={SERVICE_LABEL[status]} name={short(s.unit)} meta={whenOf(s, status, tools)} about={s.description} end={memory ? memoryRoom(memory) : null} />
      </button>
    </HoldRow>
  )
}

// Beside the name of a computer of which nothing is known.
const UNHEARD = { untold: 'Shown for Linux and Mac only', failed: 'No answer', old: 'Not told yet' } as const
const OPENED = 'servicesProjects'
const kept = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(OPENED) ?? '{}') as Record<string, boolean> } catch { return {} } }
// Few enough to read at a glance: the projects stand open.
const FEW = 12
const REST = 'Other'
const FILTERS = ['failed', 'scheduled', 'stopped', 'by agents'] as const
type Filter = (typeof FILTERS)[number]

const servicesRead = lastRead<{ services: Service[]; host?: ServicesHost }>('services', () => (store.data.services ? { services: store.data.services, host: store.data.servicesHost } : undefined))
// Two groups of lines on their way, as long as these.
const UNREAD_COUNTS = ['2 failed', '3 by agents'] as const
const UNREAD = [['shop-api', 'Orders and stock'], ['nightly-backup', 'Copies the notes'], ['web', 'The shop'], ['speech', 'Voice notes to text'], ['price-feed', 'Prices from three exchanges'], ['disk-watch', 'Says when a disk is nearly full']] as const
function ServicesUnread() {
  return (
    <Outline label="Loading services">
      <h3 className="db-list-head service-head" aria-hidden="true"><Unread of="Running and scheduled" /></h3>
      <div className="db-card" aria-hidden="true">
        {UNREAD.map(([name, about]) => (
          <div key={name} className="service-row"><ServiceLine dot="idle" name={<Unread of={name} />} about={<Unread of={about} />} end={<Unread of="412 MB" />} /></div>
        ))}
      </div>
    </Outline>
  )
}

export function ServicesPanel({ onClose, onOpen, scope }: { onClose: () => void; onOpen: (id: string) => void; scope?: ServicesScope }) {
  const [tab, setTab] = useState(servicesTab)
  const pick = (next: ServicesTab) => { chooseServicesTab(next); setTab(next) }
  const now = useStore((d) => d.services)
  const owns = useStore((d) => d.state?.hub_owner !== false), cutOff = useAwaySaid()
  const hostNow = useStore((d) => d.servicesHost)
  // Until the hub says them, those this device read last: to be read only, for what is done here is done to what runs now.
  const before = now || !owns ? undefined : servicesRead.get()?.value
  const all = now ?? before?.services ?? null, host = now ? hostNow : before?.host
  const threadNames = useStore((d) => d.state?.threads)
  const machineName = useMachineName()
  // An agent's page offers its own only when that agent owns one; a thread always does.
  const { others: everywhere, untold, mute, none: without, asking: awaited, again, own } = useOtherServices(host), off = useMachinesOff(host), unplaced = useUnplaced(host)
  // With no agent on it but Admin, whose name is not that of the computer, it has none.
  const ownName = host?.machine ? machineName(host.machine) : 'the hub’s computer'
  const nameOf = (machine: string) => (host?.here?.includes(machine.toLowerCase()) ? ownName : machineName(machine))
  const ofAgent = (agent: string) => everywhere.filter((o) => o.machine.toLowerCase() === agent.toLowerCase())
  const offered = scope && ('thread' in scope || Boolean(all?.some((s) => inScope(scope, s))) || ofAgent(scope.agent).length > 0) ? scope : undefined
  const narrowed = offered && tab === 'thread' ? offered : undefined
  const others = !narrowed ? everywhere : 'thread' in narrowed ? [] : ofAgent(narrowed.agent)
  const services = narrowed && all ? all.filter((s) => inScope(narrowed, s) || all.some((t) => inScope(narrowed, t) && t.runs === s.unit)) : all
  const threadId = narrowed && 'thread' in narrowed ? narrowed.thread : undefined
  // What runs in a thread is known on the hub's own computer alone.
  const runsOn = useStore((d) => (threadId ? d.sessions[threadId]?.machine : undefined)), afar = runsOn && host?.here && !host.here.includes(runsOn.toLowerCase()) ? runsOn : undefined
  const [unit, setUnit] = useState<string | null>(null)
  // Back from one service, the list stands where he left it.
  const listBox = useRef<HTMLDivElement>(null), left = useRef(0)
  useLayoutEffect(() => { if (!unit && listBox.current) listBox.current.scrollTop = left.current }, [unit])
  useRowsGlide(listBox, unit)
  const open = (next: string) => { left.current = listBox.current?.scrollTop ?? 0; setUnit(next) }
  const [target, setTarget] = useState(() => new AbortController())
  useLayoutEffect(() => {
    // What was read before is nothing to act on, and to the store there is none yet.
    const before = serviceTarget(now, unit, narrowed)
    const check = () => {
      const next = store.data.services
      if (before === serviceTarget(next, unit, narrowed) || target.signal.aborted) return
      target.abort()
      if (!next) setUnit(null)
      setTarget(new AbortController())
    }
    const off = store.onServices(check)
    check()
    return off
  }, [now, unit, narrowed, target])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter | null>(null)
  const [opened, setOpened] = useState(kept)
  const [error, setError] = useState<string | null>(null)
  // What the last action from here did, shown on that service's page.
  const [outcome, setOutcome] = useState<{ unit: string; did: ServiceOutcome } | null>(null)
  const load = () => store.loadServices().then(() => setError(null), (e: Error) => setError(couldNotRead("Couldn't load the services.", e)))
  useEffect(() => {
    const off = showsServices()
    load()
    return off
  }, [])
  // An agent that comes is not known here until the services are read again.
  const none = own?.read === 'none'
  useEffect(() => (none ? whileSeen(load, LOOK_MS) : undefined), [none])
  const allSites = useLaunchedSites()
  const sites = allSites && (threadId ? allSites.filter((x) => x.thread === threadId) : narrowed ? [] : allSites)
  const { rows: everyStarted, told } = useStartedPrograms()
  const stopping = useStopStarted(told)
  const started = (everyStarted ?? []).filter((p) => !narrowed || ('thread' in narrowed ? p.thread === narrowed.thread : (host?.here ?? [host?.machine]).some((m) => m?.toLowerCase() === narrowed.agent.toLowerCase())))
  const asking = useAskAgent()
  // An action from the list opens that service, where what came of it is said. A cleared one-off is gone: the list is where that shows.
  const question = useQuestion(all, (s, d) => {
    if (d.verb !== 'clear') open(s.unit)
    control(s.unit, d)
  })
  // Wherever it was pressed, its button has the ring until the hub answers. Refused, that is said on the service's page,
  // or where he is by then.
  const [presses, setPresses] = useState<readonly Doing[]>([]), [done, setDone] = useState(0)
  const doing = useMemo(() => new Set(presses.map(pressOf)), [presses])
  const [refused, setRefused] = useState<{ unit: string; words: string } | null>(null)
  const looksAt = useRef<string | null>(null)
  useEffect(() => { looksAt.current = unit; setRefused((was) => (was?.unit === unit ? was : null)); return () => { looksAt.current = null } }, [unit])
  const control = (of: string, d: Doing) => {
    const same = store.viewerGuard(), press = { ...d }
    setOutcome(null)
    setRefused(null)
    setPresses((all) => [...all, press])
    const end = () => { off(); setPresses((all) => all.filter((p) => p !== press)) }
    // Once the service is gone, or its timer runs another, what stands there is not what was pressed: no ring, no refusal.
    let gone = false
    const off = store.onServices(() => {
      const now = store.data.services
      if (!now || stillThere(now, of, d.target)) return
      gone = true
      end()
    })
    store.controlService(d.target, d.verb)
      // A quick job can finish with the same status. Its request still belongs in History, even without another list event.
      .then((did) => { if (did) setOutcome({ unit: of, did }); setDone((n) => n + 1) }, (e: unknown) => {
        if (gone || !same()) return
        if (looksAt.current === of) setRefused({ unit: of, words: because(`It ${NOT_DONE[d.verb]}.`, e) })
        else store.fail(because(`${short(d.target)} ${NOT_DONE[d.verb]}.`, e))
      })
      .finally(end)
  }
  const status = (s: Service) => (s.kind === 'timer' ? scheduled(s, services ?? []) : s.status)
  const list = useMemo(() => (services ?? []).filter((s) => !s.timer), [services])
  const selected = unit ? services?.find((s) => s.unit === unit) : undefined
  if (unit && services) return <ServiceDetail unit={unit} signal={target.signal} service={selected} all={services} clears={Boolean(host)} outcome={outcome?.unit === unit ? outcome.did : null} doing={doing} done={done} refused={refused?.unit === unit ? refused.words : null} onControl={(d) => control(unit, d)} onBack={() => setUnit(null)} onClose={onClose} onOpen={onOpen} />

  const tools: Tools = { machineName, all: services ?? [], clears: Boolean(host), doing, open, ask: question.ask, agent: (s, from) => asking.ask(askOf(s, services ?? [], status(s)), from) }
  const attention = list.filter((s) => serviceBroken(status(s)))
  const rest = list.filter((s) => !serviceBroken(status(s)))
  const is: Record<Filter, (s: Service) => boolean> = { failed: (s) => serviceBroken(status(s)), scheduled: (s) => s.kind === 'timer' && status(s) !== 'stopped', stopped: (s) => status(s) === 'stopped', 'by agents': () => false }
  const away = others.flatMap((o) => o.services)
  const counts = { failed: attention.length + away.filter((s) => serviceBroken(s.status)).length, scheduled: list.filter(is.scheduled).length, stopped: list.filter(is.stopped).length + away.filter((s) => s.status === 'stopped').length, 'by agents': started.length }
  const chosen = filter && counts[filter] ? filter : null
  const words = query.trim()
  const called = (...names: Array<string | null | undefined>): Called => ({ names, also: names.join(' ') })
  const ofService = (s: Service) => called(short(s.unit), s.description, s.project, ...s.threads.map((id) => threadNames?.find((t) => t.id === id)?.name))
  const ofStarted = (p: (typeof started)[number]) => called(p.name, p.from, ...p.ports.map(String)), ofOther = (s: (typeof away)[number], machine: string) => called(short(s.unit), s.description, nameOf(machine))
  const fits = sieve(words, words ? [...list.map(ofService), ...started.map(ofStarted), ...others.flatMap((o) => o.services.map((s) => ofOther(s, o.machine)))] : [])
  const matches = (s: Service) => fits(ofService(s))
  const flat = words || chosen ? list.filter((s) => matches(s) && (!chosen || is[chosen](s))) : null
  const startedFound = started.filter((p) => (!chosen || chosen === 'by agents') && fits(ofStarted(p)))
  const othersFound = !flat ? others : others.map((o) => ({ ...o, services: o.services.filter((s) =>
    fits(ofOther(s, o.machine)) && (!chosen || (chosen === 'failed' ? serviceBroken(s.status) : chosen === 'stopped' && s.status === 'stopped'))) })).filter((o) => o.services.length > 0)
  const elsewhere = othersFound.map((o) => <OtherServices key={o.machine} name={nameOf(o.machine)} services={o.services} earlier={o.earlier} all={flat !== null} onAsk={(s, from) => asking.ask(askAboutOther(s, nameOf(o.machine)), from)} />)
  const order = (a: Service, b: Service) => Number(status(a) === 'stopped') - Number(status(b) === 'stopped') || Number(a.kind === 'timer') - Number(b.kind === 'timer')
  const held = (items: Service[]) => items.reduce((sum, s) => sum + ((jobOf(s, services ?? []) ?? s).memory ?? 0), 0)
  const projects = new Map<string, Service[]>()
  for (const s of rest) { const name = s.project ?? jobOf(s, services ?? [])?.project ?? REST; projects.set(name, [...(projects.get(name) ?? []), s]) }
  const groups = [...projects].map(([name, items]) => ({ name, items: items.sort(order), memory: held(items) }))
    .sort((a, b) => Number(a.name === REST) - Number(b.name === REST) || b.memory - a.memory || b.items.length - a.items.length || a.name.localeCompare(b.name))
  const folded = !narrowed && groups.length > 1
  const fold = (name: string, now: boolean) => { const next = { ...kept(), [name]: !now }; localStorage.setItem(OPENED, JSON.stringify(next)); setOpened(next) }
  const total = held(list)
  const healthy = services?.filter((s) => s.status === 'running' || s.status === 'waiting').length ?? 0
  const failing = services?.filter((s) => serviceBroken(s.status)).length ?? 0
  const rows = (items: Service[]) => items.map((s) => <ServiceRow key={s.unit} service={s} status={status(s)} tools={tools} />)
  // Found or filtered, what is broken still comes first; what it is he asked for himself.
  const broken = (items: Service[], found = false) => items.length > 0 && (
    <>
      {!found && <h3 className="db-list-head service-head">Failed <span className="num">{items.length}</span></h3>}
      <div className="db-card">{items.map((s) => <BrokenService key={s.unit} service={s} status={status(s)} tools={tools} />)}</div>
    </>
  )
  const card = (items: Service[]) => (
    <>
      {broken(items.filter((s) => serviceBroken(status(s))), true)}
      {items.some((s) => !serviceBroken(status(s))) && <div className="db-card">{rows(items.filter((s) => !serviceBroken(status(s))).sort(order))}</div>}
    </>
  )
  const byAgents = (found: Started[], few = false) => found.length > 0 && (
    <>
      <h3 className="db-list-head service-head">Started by agents <span className="num">{found.length}</span><span className="db-list-says num">{memoryRoom(found.reduce((sum, p) => sum + p.memory, 0))}</span></h3>
      <div className="db-card">
        <StartedRows rows={few ? firstOf(found) : found} onOpen={onOpen} onAsk={(p, from) => asking.ask(askAbout(p), from)} onStop={stopping.ask} />
        {few && firstOf(found).length < found.length && <button type="button" className="service-project" onClick={() => { setFilter('by agents'); listBox.current?.scrollTo(0, 0) }}><b>Show all {found.length}</b></button>}
      </div>
    </>
  )
  // The field and its counts stand from the start, so the list does not move down when it comes.
  const nothing = !list.length && !sites?.length && !started.length && !away.length
  const mine = narrowed ? undefined : own
  const unread = (!all && !error) || (nothing && (mine?.read === 'not yet' || (!narrowed && awaited)))
  // The computers of which nothing is known here, each with why, and those that said that they run nothing.
  const unheard: Array<{ name: string; why: 'off' | keyof typeof UNHEARD; says?: string }> = narrowed ? [] : [
    ...(mine?.read === 'old' ? [{ name: ownName, why: mine.read }] : []),
    ...(mine?.read === 'off' || (mine?.read === 'untold' && !nothing) ? [{ name: ownName, why: mine.read, says: howAway(host?.machine ?? '') }] : []),
    ...untold.map((name) => ({ name: machineName(name), why: 'untold' as const })),
    ...(cutOff ? [] : mute.map(({ name, old }) => ({ name: machineName(name), why: old ? 'old' as const : 'failed' as const }))),
    ...off.map((name) => ({ name: machineName(name), why: 'off' as const, says: howAway(name) })),
    // Beside a list they are left out: it may be the list of one of them.
    ...(nothing ? unplaced : []).flatMap((m) => (m.online === null ? [] : [{ name: machineName(m.name), ...(m.online ? { why: 'old' as const } : { why: 'off' as const, says: howAway(m.name) }) }])),
  ]
  const empty = [...(narrowed || !services || unplaced.length > 0 || (mine && mine.read !== 'read') ? [] : [ownName]), ...without.map(machineName)]
  const only = !empty.length && own?.read !== 'untold' && mine?.read !== 'none' && new Set(unheard.map((u) => u.why)).size === 1 ? unheard[0]!.why : undefined
  const silent = !error && (mine?.read === 'failed' || (nothing && only === 'failed'))
  // "No services" is said of those that answered: of the others, why nothing is known.
  const why = () => {
    if (threadId && (afar || (own && own.read !== 'untold'))) return <Empty icon="service" title="Not listed by thread">{afar ? `On ${machineName(afar)}` : 'On a Mac'} they are all under All.</Empty>
    if (own?.read === 'untold') return <Empty icon="service" title="Not shown for this computer">Services are shown for Linux and Mac.</Empty>
    if (mine?.read === 'none') return <NoAgents icon="service" title="No agent here yet" />
    if (only === 'untold') return <Empty icon="service" title={unheard.length === 1 ? 'Not shown for this computer' : 'Not shown for these computers'}>Services are shown for Linux and Mac.</Empty>
    if (only) return <Empty icon="service" title={only === 'off' ? noneWhileAway('services', unheard.map((u) => u.says ?? '')) : noneSaidYet('services', unheard.length)} />
    if (!empty.length) return unheard.length > 0 && <Empty icon="service" title="No services now" />
    const all = !unheard.length
    return <Empty icon="service" title={all ? 'No services' : `No services on ${empty.length > 2 ? `${empty.length} computers` : empty.join(' and ')}`}>{narrowed ? 'Services this agent runs show here.' : `What runs in the background on ${empty.length > 1 ? 'these computers' : 'this computer'} shows here.`}</Empty>
  }
  return (
    <Panel title="Services" icon="service" count={[...list.filter((s) => s.kind === 'service'), ...(mine?.services ?? [])].filter((s) => s.status === 'running').length} onClose={onClose}>
      {offered && (
        <div className="panel-meta services-tabs">
          <PanelTabs inner label="Services" value={tab} onChange={pick} tabs={[{ id: 'thread', label: 'thread' in offered ? 'This thread' : 'This agent' }, { id: 'all', label: 'All' }]} />
        </div>
      )}
      <div ref={listBox} className="panel-body services-list" {...liveRows}>
        {error && <NotLoaded line={!nothing} reads={load} meanwhile={nothing ? <ServicesUnread /> : null}>{error}</NotLoaded>}
        {silent && <NotLoaded line={!nothing} reads={again} meanwhile={nothing ? <ServicesUnread /> : null}>Couldn't load the services.</NotLoaded>}
        <div className={`services-read now-or-earlier${before || cutOff ? ' earlier' : ''}`} inert={Boolean(before)}>
        {(unread || list.length + started.length + away.length > 0) && (
          <div className="service-find">
            <label className="service-search"><Icon name="search" size={18} /><input dir="auto" {...FINDS} value={query} placeholder="Find a service" aria-label="Find a service" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} /></label>
            <div className="service-counts" role="group" aria-label={`Services: ${[failing && `${failing} failed`, healthy && `${healthy} healthy`].filter(Boolean).join(', ') || 'none running'}`}>
              {FILTERS.filter((f) => counts[f] > 0).map((f) => (
                <button type="button" key={f} className={`filter-chip ${f.replace(' ', '-')}`} aria-pressed={chosen === f} onClick={() => setFilter(chosen === f ? null : f)}><b className="num">{counts[f]}</b> {f}</button>
              ))}
              {unread && UNREAD_COUNTS.map((of) => <span key={of} className="filter-chip" aria-hidden="true"><Unread of={of} /></span>)}
            </div>
          </div>
        )}
        {unread ? <ServicesUnread /> : flat ? (flat.length + startedFound.length + othersFound.length ? <>{card(flat)}{byAgents(startedFound)}{elsewhere}</> : <Empty icon="search" title="No service matches" />) : (
          <>
            {broken(attention)}
            {sites && sites.length > 0 && (
              <>
                <h3 className="db-list-head service-head">Sites <span className="num">{sites.length}</span></h3>
                <div className="db-card">{sites.map((x) => <SiteRow key={`${x.thread}:${x.id}`} site={x} />)}</div>
              </>
            )}
            {services?.length === 0 && !error && nothing && !silent && why()}
            {rest.length > 0 && (
              <>
                <h3 className="db-list-head service-head">
                  {host?.machine ? `On ${machineName(host.machine)}` : 'Running and scheduled'} <span className="num">{rest.length}</span>
                  {total > 0 && <span className="db-list-says num">{host ? `${memoryRoom(total)} of ${wholeMemory(host.memory)}` : memoryRoom(total)}</span>}
                </h3>
                <div className="db-card">
                  {!folded ? rows(rest.sort(order)) : groups.map(({ name, items, memory }) => {
                    const shown = opened[name] ?? list.length <= FEW
                    return (
                      <Fragment key={name}>
                        <button type="button" className="service-project" aria-expanded={shown} onClick={() => fold(name, shown)}>
                          <Icon name="chevron" size={16} /><b dir="auto">{name}</b><span className="num">{items.length}</span>{memory > 0 && <span className="service-memory num">{memoryRoom(memory)}</span>}
                        </button>
                        {shown && <div className="service-project-rows">{rows(items)}</div>}
                      </Fragment>
                    )
                  })}
                </div>
              </>
            )}
            {byAgents(started, true)}
            {elsewhere}
            {!(nothing && only && unheard.length === 1) && unheard.map(({ name, why, says }) => <div key={name} className="service-elsewhere"><h3 className="db-list-head service-head">On {name} <span className="db-list-says">{why === 'off' ? says : UNHEARD[why]}</span></h3></div>)}
          </>
        )}
        </div>
      </div>
      {question.sheet}
      {stopping.sheet}
      {asking.card}
    </Panel>
  )
}

// ---- one service ----
// What an older hub put after "Failed": systemd's own word for it, the same thing said twice.
const SYSTEMD_RESULT = /^(?:failed|exit-code|signal|core-dump|timeout|watchdog|resources|start-limit-hit|dead)$/
const EVENT_TEXT: Record<string, string> = { started: 'Started', stopped: 'Stopped', failed: 'Failed', crashed: 'Crashed', restarted: 'Restarted', version: 'New version', awaits: 'Waits for', appeared: 'First seen', removed: 'Removed', 'unit file changed': 'Unit file changed', 'start requested': 'Start requested', 'stop requested': 'Stop requested', 'restart requested': 'Restart requested', 'clear requested': 'Failure cleared' }

const WEEK = 7 * 86_400_000

/** What the action he took did, and, as the service goes on, whether it lasted. */
function Outcome({ did, service, job }: { did: ServiceOutcome; service: Service; job?: Service }) {
  const of = did.unit === job?.unit ? job : service
  const at = (iso: string) => clockSeconds(iso)
  const run = of === job, ended = run && job?.lastRun && Date.parse(job.lastRun.at) >= did.at - 1000 ? job.lastRun : null
  const bad = ended ? !ended.ok : (did.verb === 'start' || did.verb === 'restart') && serviceBroken(of.status)
  const title = did.verb === 'clear' ? 'Failure cleared.'
    : ended ? (ended.ok ? 'It ran and passed.' : 'It ran and failed.')
      : run ? (did.verb === 'start' ? 'It is running now.' : 'Done.')
        : service.kind === 'timer' ? (did.verb === 'stop' ? 'Schedule paused.' : 'Schedule resumed.')
          : did.verb === 'stop' ? 'Stopped.' : `${did.verb === 'restart' ? 'Restarted' : 'Started'}${bad ? ', but it did not stay up.' : '.'}`
  const times = service.kind === 'timer' ? '' : [
    did.stopped && did.since ? `Stopped ${at(did.stopped)}, up again ${at(did.since)}.` : did.stopped ? `Stopped ${at(did.stopped)}.` : did.since ? `Up since ${at(did.since)}.` : '',
    did.ran ? `It had run for ${lasted(did.ran)}.` : '',
  ].filter(Boolean).join(' ')
  const detail = ended && !ended.ok ? ended.error : times
  return (
    <div className={`service-outcome${bad ? ' bad' : ''}`} role="status">
      <Icon name={bad ? 'warn' : 'check'} size={18} />
      <span><b>{title}</b>{detail && <small dir="auto">{detail}</small>}</span>
    </div>
  )
}

/** The log of a service, or of what a timer runs, on a page of its own. */
function ServiceLog({ unit, threads }: { unit: string; threads: string[] }) {
  const log = useServiceLog(unit), logs = useMemo(() => [log], [log])
  return <div className="panel-body logs-tab"><Logs logs={logs} of={{ threads, from: `From the log of ${short(unit)}`, read: `More of it: journalctl --user -u ${unit} -n 300` }} /></div>
}

type DetailProps = { unit: string; signal: AbortSignal; service?: Service; all: Service[]; clears: boolean; outcome: ServiceOutcome | null; doing: ReadonlySet<string>; done: number; refused: string | null; onControl: (doing: Doing) => void; onBack: () => void; onClose: () => void; onOpen: (id: string) => void }
function ServiceDetail({ unit, signal, service, all, clears, outcome, doing: under, done, refused, onControl, onBack, onClose, onOpen }: DetailProps) {
  const machineName = useMachineName()
  const [events, setEvents] = useState<ServiceEvent[] | null>(null)
  const [cpu, setCpu] = useState<number | null>(null)
  const [sheet, setSheet] = useState<(SheetSpec & { signal: AbortSignal }) | null>(null)
  const [reads, setReads] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const logged = useStore((d) => d.state?.features?.includes(SERVICE_LOG_FEATURE) === true)
  const [reading, setReading] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body, reading)
  const threads = useStore((d) => d.state?.threads)
  const asking = useAskAgent()
  const job = service && jobOf(service, all)
  useLayoutEffect(() => {
    setSheet(null)
    setEvents(null)
    setError(null)
  }, [unit, signal, service?.runs, job?.unit])
  useEffect(() => {
    if (signal.aborted) return
    let live = true
    Promise.all([api.serviceEvents(unit), job ? api.serviceEvents(job.unit) : Promise.resolve({ events: [] })]).then(
      ([a, b]) => {
        if (!live || signal.aborted) return
        setError(null)
        setEvents([...a.events, ...b.events].sort((x, y) => y.at - x.at))
        setCpu(a.usage?.cpu ?? null)
      },
      (e: Error) => { if (live && !signal.aborted) setError(couldNotRead("Couldn't load what it did.", e)) },
    )
    return () => { live = false }
  }, [unit, signal, job?.unit, done, reads])
  // What it takes now, again every 15 s while it is looked at.
  const runs = service?.kind === 'service' && service.status === 'running'
  useEffect(() => {
    if (!runs) return
    let live = true, first = true
    const off = whileSeen(() => {
      if (first) return void (first = false)
      api.serviceEvents(unit).then((a) => { if (live) setCpu(a.usage?.cpu ?? null) }, () => {})
    }, 15_000)
    return () => { live = false; off() }
  }, [unit, runs])
  const presses = service ? doings(service, all, clears) : [], busy = presses.some((d) => under.has(pressOf(d)))
  const act = (doing: Doing, at: SheetAt) => {
    if (!service) return
    const q = question(service, doing.verb, doing.target !== unit)
    setSheet({
      at,
      signal,
      title: q.title,
      confirm: true,
      subtitle: q.subtitle,
      groups: [
        [
          {
            label: q.label,
            icon: q.icon,
            red: q.red,
            // It acts on the hub's machine (the hub itself among its services): never under the keyboard as it opens.
            costly: true,
            run: () => {
              if (signal.aborted) return
              setError(null)
              onControl(doing)
            },
          },
        ],
      ],
    })
  }
  const status = service ? (service.kind === 'timer' ? scheduled(service, all) : service.status) : null
  const up = status === 'running' && service?.kind === 'service' && service.since ? `up ${ageIn(hubNow() - Date.parse(service.since))}` : status && service ? whenOf(service, status, { all, machineName }) : ''
  const crashes = events?.filter((e) => (e.kind === 'crashed' || e.kind === 'failed') && hubNow() - e.at < WEEK).length ?? null
  const version = service?.version ?? job?.version
  const newest = events?.find((e) => e.kind === 'version')
  const memory = (job ?? service)?.memory
  const facts: Array<[string, ReactNode] | false | null | undefined> = !service ? [] : [
    service.kind === 'timer' && ['Next run', service.status === 'stopped' ? 'paused' : service.next ? dateTime(service.next) : 'none'],
    // Each has its place whether the service runs or not, and while it is still read: a start, a stop or an answer moves none.
    (!!memory || service.kind === 'service') && ['Memory', memory ? memoryRoom(memory) : '–'],
    service.kind === 'service' && ['CPU', !runs || (cpu === null && (events !== null || error)) ? '–' : cpu === null ? <Unread of="3%" /> : `${cpu > 0 && cpu < 0.01 ? '<1' : Math.round(cpu * 100)}%`],
    [service.kind === 'timer' ? 'Failed runs, 7 days' : 'Crashes, 7 days', crashes ?? (error ? '–' : <Unread of="0" />)],
    !!version && [newest ? `Version, ${relative(newest.at)}` : 'Version', version],
  ]
  const boot = service && (service.transient ? (/one-off/.test(up) ? '' : 'One-off.') : service.enabled ? 'Starts with the machine.' : service.kind === 'service' && !service.timer ? 'Started by hand.' : '')
  return (
    <Panel
      title={service && !(reading && logged) ? <span className="service-title"><i className={`st ${SERVICE_DOT[status!]}`} role="img" aria-label={SERVICE_LABEL[status!]} /><b title={short(unit)}>{short(unit)}</b><span className="service-meta num">{up}</span></span> : service ? `${short(unit)}: log` : short(unit)}
      back={reading && logged && service ? { label: short(unit), run: () => setReading(false) } : { label: 'All services', run: onBack }}
      onClose={onClose}
    >
      {reading && logged && service ? <ServiceLog key={job?.unit ?? unit} unit={job?.unit ?? unit} threads={service.threads.length ? service.threads : (job?.threads ?? [])} /> : <div ref={body} className="panel-body service-detail">
        {!service ? (
          <Empty icon="service" title="Service removed">Its history is below.</Empty>
        ) : (
          <>
            {outcome && <Outcome did={outcome} service={service} job={job} />}
            {service.kind === 'timer' && (
              <div className="status-rows">
                <div className={`status-row ${scheduleLine(service, job).tone}`}>
                  <i />
                  <span>{scheduleLine(service, job).text}</span>
                </div>
              </div>
            )}
            {service.description && <p className="service-desc" dir="auto">{service.description}</p>}
            <div className="service-actions">
              {presses.map((d) => (
                <button key={d.verb + d.target} type="button" className={`button${d.verb === 'start' ? ' success' : d.icon === 'stop' ? ' soft-danger' : ''}`} disabled={busy || d.disabled} onClick={(e) => act(d, below(e.currentTarget, 'start'))}>
                  <Waits icon={d.icon} on={under.has(pressOf(d))} failed={!!refused}>{d.label}</Waits>
                </button>
              ))}
              <AskButton onAsk={(from) => asking.ask(askOf(service, all, status!), from)} />
            </div>
            <FormError>{refused}</FormError>
            {error && !refused && <NotLoaded line reads={() => setReads((n) => n + 1)} meanwhile={null}>{error}</NotLoaded>}
            <dl className="service-facts num" data-count={facts.filter(Boolean).length}>
              {facts.filter((f): f is [string, ReactNode] => Boolean(f)).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            {boot && <p className="service-boot">{boot}</p>}
            {logged && <button type="button" className="service-agent service-log-row linked-row" onClick={() => setReading(true)}><Icon name="feed" size={16} /><span className="channel-name">Log</span><Icon name="chevron" size={14} /></button>}
            {service.threads.length > 0 && service.threads.map((id, i) => {
              const thread = threads?.find((t) => t.id === id)
              return (
                <Fragment key={id}>
                  {i < 2 && <h3 className="db-list-head service-head">{i === 0 ? 'Agent' : 'Also worked on it'}</h3>}
                  <button type="button" className="service-agent linked-row" data-opens={id} onClick={() => onOpen(id)} title={i === 0 ? 'The agent that last started, restarted or changed this service' : undefined}>
                    <Icon name="thread" size={16} />
                    <span className="channel-name" dir="auto">{thread ? plain(thread.name ?? '') : 'A thread that is not in your list'}</span>
                    <Icon name="chevron" size={14} />
                  </button>
                </Fragment>
              )
            })}
          </>
        )}
        <h3 className="db-list-head service-head">History</h3>
        {events?.length === 0 && <p className="panel-note">Nothing recorded yet.</p>}
        {!events && !error && <Outlines of="history" label="Loading what it did" />}
        {events && events.length > 0 && <ol className="history">
          {historyRows(events).map((e, i) => (
            <li key={i} className={e.kind === 'failed' || e.kind === 'crashed' ? 'bad' : ''}>
              <span className="num">{dateTime(e.at)}</span>
              <span>
                {e.count > 1 ? `${e.count} new versions` : e.kind === 'appeared' && events.some((o) => o.unit === e.unit && o.kind === 'removed' && o.at < e.at) ? 'Seen again' : (EVENT_TEXT[e.kind] ?? e.kind)}
                {e.unit !== unit && e.unit !== service?.runs ? ` (${short(e.unit)})` : ''}
                {e.kind === 'failed' ? (e.detail && !SYSTEMD_RESULT.test(e.detail) ? `: ${inSentence(e.detail)}` : null) : e.kind === 'awaits' ? ` ${machineName(e.detail ?? '')}` : e.detail ? <span className="muted"> · <bdi>{e.detail}</bdi></span> : null}
              </span>
            </li>
          ))}
        </ol>}
      </div>}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
      {asking.card}
    </Panel>
  )
}
