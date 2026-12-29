// Today, the first list of Agents: what waits for him, what failed, what is being worked on and what got done since
// midnight, a line each. No model writes it: the first three are the sessions the hub already tells, and what was done
// is what each agent said as its run ended, read off the chats by the hub (src/today.ts).

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { TodayProgress, TodayReply, TodayRun, TodayThread } from '../../src/today-types.ts'
import type { OpenForm } from '../../src/form-types.ts'
import { ApiError, call, type SessionSummary } from './api.ts'
import { backgroundOf, inBackground, shownState } from './background.ts'
import { agentless, NoAgents } from './ConnectComputer.tsx'
import { Empty } from './Empty.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { readFleetAgain, useFleetFailed, useSessionsRead } from './fleet.ts'
import { formAsks } from './open-forms.ts'
import { useAwaySaid } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { lastRead } from './last-read.ts'
import { Outlines } from './Outlines.tsx'
import { useMessageAge, useRunAge } from './message-age.ts'
import { isUnopened, OverviewBody, useNeedsYou, useWaits } from './Overview.tsx'
import type { Jump } from './Panels.tsx'
import { drawn } from './perf.ts'
import { needsAt } from './NeedCard.tsx'
import { failureLine } from './retrying.ts'
import { STATE_WORDS } from './state-words.ts'
import { Said } from './Unheard.tsx'
import { unheardWords } from './unheard.ts'
import { sampledEnds } from './run-clock.ts'
import { useStable } from './stable.ts'
import { useStill } from './StillRows.tsx'
import { nameVersion, readable, snowflakeGt, store, useStore } from './store.ts'
import { RunTime, Tally } from './Tally.tsx'
import { ageIn, plain } from './text.ts'
import { clock } from './time-format.ts'
import { onTimes } from './time-format.ts'
import { whileSeen } from './while-seen.ts'
import { directionOf, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'

export const hasToday = () => store.data.state?.features?.includes('today') === true

const midnight = () => new Date().setHours(0, 0, 0, 0)
const EVERY = 30_000
// A run that ended is in the chat a moment before its state is told.
const AFTER = 800

// ---- what the hub says of the day: one reading for all who look, only while someone does ----
const kept = lastRead<TodayReply>('today', undefined, true)
const tells = new Set<() => void>()
let now: { reply: TodayReply; viewer: number | undefined } | null = null
let failed = false
let out: AbortController | null = null
const tell = () => { for (const f of tells) f() }

async function read() {
  if (!hasToday() || store.data.pendingAccess) return
  out?.abort()
  const mine = (out = new AbortController()), viewer = store.data.viewerVersion
  try {
    const reply = await call<TodayReply>(`/client/today?since=${midnight()}`, { signal: mine.signal })
    if (mine.signal.aborted || viewer !== store.data.viewerVersion) return
    now = { reply, viewer }
    failed = false
    kept.set(reply)
  } catch (e) {
    if (mine.signal.aborted) return
    if (e instanceof ApiError && [401, 403, 404].includes(e.status)) { now = null; kept.drop() }
    failed = true
  } finally {
    if (out === mine) out = null
  }
  tell()
}
let stop: (() => void) | null = null
function watch(f: () => void) {
  tells.add(f)
  if (!stop) {
    let timer: number | undefined
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void read(), AFTER) }
    const off = [
      whileSeen(() => void read(), EVERY),
      // Another day, or midnight somewhere else.
      onTimes(() => void read()),
      store.onEvent((type, data) => { if (type === 'SESSION_STATE' && ['done', 'failed', 'waiting'].includes((data as { state?: string }).state ?? '') && document.visibilityState === 'visible') soon() }),
      // Another viewer, or the hub is back: what was said is asked again.
      store.onSnapshot(soon),
      () => window.clearTimeout(timer),
    ]
    stop = () => off.forEach((f) => f())
  }
  return () => {
    tells.delete(f)
    if (tells.size) return
    stop?.()
    stop = null
    out?.abort()
    out = null
  }
}
const today = () => (now && now.viewer === store.data.viewerVersion && now.reply.since >= midnight() ? now.reply : null)
function useDay() {
  const reply = useSyncExternalStore(watch, today), bad = useSyncExternalStore(watch, () => failed)
  const chats = useStore((d) => d.state)
  // Earlier words are shown of chats he may still read.
  const earlier = useMemo(() => {
    const was = reply ? undefined : kept.get()?.value
    return was && was.since >= midnight() && chats ? { ...was, jobs: {} as TodayReply['jobs'], threads: was.threads.filter((t) => readable(store.channel(t.id))) } : null
  }, [reply, chats])
  return { day: reply ?? earlier, earlier: !reply && !!earlier, failed: bad && !reply }
}

// ---- rows ----
type RowProps = { dot: string; title: string; text: ReactNode; time: ReactNode; tag?: TodayRun['state']; unread?: boolean; opens?: string; onOpen: () => void; more?: { open: boolean; toggle: () => void } }
const Row = memo(function Row({ dot, title, text, time, tag, unread, opens, onOpen, more }: RowProps) {
  drawn('today-row')
  return (
    <div className={`today-row${dot === 'done' ? ' two' : ''}`} data-row-action="" data-unread={unread ? '' : undefined}>
      <button className="today-main" data-opens={opens} onClick={onOpen}>
        <i className={`st ${dot}`} aria-hidden="true" />
        <span className="today-head"><span className="today-title" dir="auto">{title}</span><span className="today-time num">{time}</span></span>
        <span className="today-text" dir={typeof text === 'string' ? directionOf(text) : undefined}>{tag && <span className={`today-tag ${tag}`}>{tag}</span>}{text}</span>
      </button>
      {more && <button className="icon-button today-more" aria-label={`Earlier today in ${title}`} title="Earlier today" aria-expanded={more.open} onClick={more.toggle}><Icon name="down" /></button>}
    </div>
  )
})

type Go = { open: (id: string, at?: string) => void; jump: Jump; form: (form: OpenForm) => void; names: (text: string) => string }
const WaitRow = memo(function WaitRow({ id, at, asks, title, text, form, go }: { id: string; at: string; /** The message that asks. */ asks?: string; title: string; text: string; form?: OpenForm; go: Go }) {
  const time = useMessageAge(at, (t) => ageIn(hubNow() - t))
  return <Row dot="waiting" title={title} text={text} time={time} opens={form ? undefined : id} onOpen={() => (form ? go.form(form) : go.open(id, asks))} />
})
const WorkRow = memo(function WorkRow({ s, job, go }: { s: SessionSummary; job?: TodayProgress; go: Go }) {
  const shown = shownState(s), unheard = shown === 'unheard'
  const run = useRunAge(s, ageIn), beside = s.state !== 'busy', ends = beside && sampledEnds(s)
  const count = job && `${job.label}: ${job.max ? `${job.value} of ${job.max}` : job.value}${job.unit ? ` ${job.unit}` : ''}`
  return <Row dot={shown} title={go.names(s.title)} text={unheard ? <Said state={shown}>{unheardWords(s)}</Said> : count ?? (beside ? <>In the background <Tally of="running" n={backgroundOf(s)} /></> : s.lastStep ? go.names(s.lastStep) : 'Working')} time={unheard ? null : beside ? ends && <RunTime {...ends} aged /> : run} opens={s.id} onOpen={() => go.open(s.id)} />
})
const FailedRow = memo(function FailedRow({ s, go }: { s: SessionSummary; go: Go }) {
  const time = useMessageAge(s.since, (t) => ageIn(hubNow() - t))
  return <Row dot="failed" title={go.names(s.title)} text={go.names(failureLine(s, s.error) ?? 'The run failed')} time={time} opens={s.id} onOpen={() => go.open(s.id, needsAt(s))} />
})
const DoneRow = memo(function DoneRow({ t, unread, go }: { t: TodayThread; unread: boolean; go: Go }) {
  const [runs, setRuns] = useState<TodayRun[] | 'asked' | 'failed' | null>(null)
  const asked = useRef<AbortController | null>(null)
  useEffect(() => () => asked.current?.abort(), [])
  const ask = useCallback(async () => {
    asked.current?.abort()
    const mine = (asked.current = new AbortController())
    setRuns((was) => (Array.isArray(was) ? was : 'asked'))
    try {
      const got = await call<{ runs: TodayRun[] }>(`/client/today/${t.id}?since=${midnight()}`, { signal: mine.signal })
      if (!mine.signal.aborted) setRuns(got.runs)
    } catch { if (!mine.signal.aborted) setRuns('failed') }
  }, [t.id])
  // Open, and it did more since.
  const open = runs !== null
  useEffect(() => { if (open) void ask() }, [t.at])
  const jump = (r: TodayRun) => (r.message_id ? go.jump(t.id, r.message_id) : go.open(t.id))
  const earlier = Array.isArray(runs) ? runs.filter((r) => r.text !== t.text) : []
  return <>
    <Row dot="done" title={go.names(t.title)} text={go.names(t.text)} tag={t.state} time={clock(t.at)} unread={unread} opens={t.id} onOpen={() => jump(t)}
      more={t.runs > 1 ? { open, toggle: () => { if (open) { asked.current?.abort(); setRuns(null) } else void ask() } } : undefined} />
    {open && <div className="today-earlier" role="group" aria-label={`Earlier today in ${go.names(t.title)}`}>
      {runs === 'asked' && <Outlines of="earlier" rows={Math.max(1, t.runs - 1)} label="Loading" />}
      {runs === 'failed' && <NotLoaded line reads={() => void ask()} meanwhile={<Outlines of="earlier" rows={Math.max(1, t.runs - 1)} label="Loading" />}>Couldn&apos;t load the rest.</NotLoaded>}
      {Array.isArray(runs) && !earlier.length && <p className="today-none">Nothing more to show</p>}
      {earlier.map((r) => <button key={`${r.at}${r.message_id ?? ''}`} className="today-main" onClick={() => jump(r)}>
        <span className="today-text" dir={directionOf(go.names(r.text))}>{r.state && <span className={`today-tag ${r.state}`}>{r.state}</span>}{go.names(r.text)}</span><span className="today-time num">{clock(r.at)}</span>
      </button>)}
    </div>}
  </>
})

const Head = ({ children, count, waits }: { children: string; count?: number; /** What is under it waits for an answer. */ waits?: boolean }) => <h3 className="db-list-head" data-waits={waits ? '' : undefined}>{children}{count !== undefined && <> <span className="num">{count}</span></>}</h3>
const SHOWN = 12

export function TodayBody({ onOpen, onForm, onJump }: { onOpen: (id: string, at?: string) => void; onForm: (form: OpenForm) => void; onJump: Jump }) {
  drawn('today')
  const { failed, ...told } = useDay()
  const { sessions, read: how, waits, broken, day, earlier, noDay, noFleet, away } = useStill({ ...useSessionsRead(), ...told, waits: useWaits().rows, broken: useNeedsYou().failed, noDay: failed, noFleet: useFleetFailed(), away: useAwaySaid() })
  const noAgents = useStore(agentless)
  const seen = useStore((d) => d.seen), users = useStore((d) => d.state?.users), named = useStore((d) => nameVersion(d.state))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const names = useCallback((text: string) => plain(text), [users, named])
  const stable = useStable({ open: onOpen, form: onForm, jump: onJump })
  const go = useMemo<Go>(() => ({ ...stable, names }), [stable, names])
  const [all, setAll] = useState(false)

  const working = Object.values(sessions).filter((s) => s.state === 'busy' || inBackground(s)).sort((a, b) => Number(b.state === 'busy') - Number(a.state === 'busy') || a.title.localeCompare(b.title))
  const start = midnight()
  // Finished before today and not opened since: the day's list does not have them, and nothing else says so.
  const before = Object.values(sessions).some((s) => isUnopened(s, seen) && Date.parse(s.since) < start)
  const unread = (id: string) => { const s = sessions[id]; return Boolean(s && s.state === 'done' && snowflakeGt(s.lastMessageId, seen[id])) }
  // While the pointer rests on the list a row that ended does not push away the one he is about to press; what is new lands as it leaves.
  const [holding, setHolding] = useState(false)
  const held = useRef<TodayReply | null>(null)
  if (!holding) held.current = day
  else held.current ??= day
  const done = held.current?.threads ?? []
  const shown = all ? done : done.slice(0, SHOWN)
  const loading = !day && !noDay
  const worksNow = working.every((s) => shownState(s) === 'unheard') ? STATE_WORDS.unheard : 'Working now'
  const nothing = !waits.length && !broken.length && !working.length && !done.length && !before
  if (nothing && how === 'not yet' && !noFleet) return <div className="today"><div className="db-card"><Outlines of="done" label="Loading agents" rows={5} /></div></div>
  if (nothing && noAgents) return <NoAgents icon="robot" />
  return (
    <div className="today" onPointerEnter={(e) => e.pointerType === 'mouse' && setHolding(true)} onPointerLeave={(e) => e.pointerType === 'mouse' && setHolding(false)}>
      {noFleet && <NotLoaded line={!nothing || noDay || loading} reads={readFleetAgain} meanwhile={nothing && !loading && !noDay ? <div className="db-card"><Outlines of="done" label="Loading agents" rows={5} /></div> : null}>Couldn&apos;t load the agents.</NotLoaded>}
      {nothing && !loading && !noDay && <Empty done icon="check" title="Nothing yet today">What your agents finish today shows here.</Empty>}
      <div className={how === 'now' && !away ? undefined : 'earlier'} inert={how !== 'now'}>
        {waits.length > 0 && <section aria-label={STATE_WORDS.waiting}><Head count={waits.length} waits>{STATE_WORDS.waiting}</Head><div className="db-card">
          {waits.map((w) => { const s = w.session, form = w.forms[0], ask = (s?.ask?.text || s?.ask?.before || '').replace(/^Question: */, ''); return <WaitRow key={w.id} id={w.id} asks={s && needsAt(s)} at={s?.since ?? w.at} title={names(s?.title ?? sessions[w.id]?.title ?? store.channel(w.id)?.name ?? form?.title ?? '')} text={names(ask || (form ? sideBySide([form.title, formAsks(form)]) : 'Asks you something'))} form={s ? undefined : form} go={go} /> })}
        </div></section>}
        {broken.length > 0 && <section aria-label="Failed"><Head count={broken.length}>Failed</Head><div className="db-card">{broken.map((s) => <FailedRow key={s.id} s={s} go={go} />)}</div></section>}
        {working.length > 0 && <section aria-label={worksNow}><Head count={working.length}>{worksNow}</Head><div className="db-card">{working.map((s) => <WorkRow key={s.id} s={s} job={day?.jobs[s.id]} go={go} />)}</div></section>}
      </div>
      {(done.length > 0 || loading || noDay) && <section aria-label="Done today" className={earlier || away ? 'earlier' : undefined}>
        <Head count={done.length || undefined}>Done today</Head>
        {noDay && <NotLoaded line reads={() => void read()} meanwhile={done.length ? null : <div className="db-card"><Outlines of="done" rows={4} label="Loading what was done" /></div>}>Couldn&apos;t load what was done.</NotLoaded>}
        {loading ? <div className="db-card"><Outlines of="done" label="Loading what was done" rows={4} /></div> : done.length > 0 && <div className="db-card">{shown.map((t) => <DoneRow key={t.id} t={t} unread={unread(t.id)} go={go} />)}</div>}
        {done.length > SHOWN && <button className="link-button today-all" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${done.length - SHOWN} more`}</button>}
      </section>}
      <OverviewBody only="done" before={start} onOpen={onOpen} onForm={onForm} />
    </div>
  )
}
