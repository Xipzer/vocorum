// Live progress in history and the Waiting panel. Terminal outcomes stay in history.
// A job is drawn in three sizes from the same parts: its card, its row in Jobs, and one line once it
// ended. Name says what it is (whole on a card and an open row, cut with its tip on one line), Bar how
// far, and lastLine what is known without a number; tests/job-layout holds every state in each.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'
import { duration } from '../../src/duration.ts'
import { Icon } from './icons.tsx'
import { HoldRow } from './HoldRow.tsx'
import { useDesktop } from './viewport.ts'
import { amount, hasCancelStatus, measured, part, timeLeft, useJobCancel, waits, type Job, type Progress } from './jobs.ts'
import { clock, foldEnded } from './text.ts'
import { historicalJobText, legacyOutcome, readMeter, type Outcome } from './job-outcome.ts'
import type { BackgroundItem, Message } from './api.ts'
import { mayStopBackground, stopBackground, useThreadBackground } from './background.ts'
import { FormError } from './ErrorNote.tsx'
import { LoadingRows } from './LoadingRows.tsx'
import { handling } from './perf.ts'
import { below, Sheet, type SheetSpec } from './Sheet.tsx'
import { Waits } from './WaitRing.tsx'
export { legacyOutcome } from './job-outcome.ts'

/** Seconds or minutes since a hub-clock time, as the card says it. */
const since = (at: number) => duration(Date.now() - at)
/** Redrawn each second while `on`, for the ages it shows. */
function useTick(on: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [on])
}
const at = (ms: number) => clock(new Date(ms).toISOString())

// A running job with no number at all: its clock is its sign of life (a job with a max has its track).
const clocked = (j: Progress) => !measured(j) && !j.value
/** The card's last line: nothing while a job with a number runs and reports. */
function lastLine(j: Job) {
  switch (j.state) {
    case 'running':
      if (waits(j)) return `Waiting for ${since(j.started_at)}`
      return clocked(j) ? `Running for ${since(j.started_at)}` : null
    // What is known is that nothing came since, not that the job stopped.
    case 'stalled':
      return `No update since ${at(j.updated_at)}`
    case 'done':
      return j.ended_at ? `Done at ${at(j.ended_at)} · took ${duration(j.ended_at - j.started_at)}` : 'Done'
    case 'failed':
      return `${j.cancel?.state === 'cancelled' ? 'Cancelled' : 'Failed'}${j.ended_at ? ` at ${at(j.ended_at)}` : ''}`
  }
}
function Bar({ job }: { job: Progress }) {
  const p = part(job) ?? (job.state === 'done' ? 100 : null)
  const counted = measured(job)
  if (p === null || (p === 0 && !counted && job.state !== 'failed')) return null
  const fill = { '--job-at': `${p}%` } as React.CSSProperties
  return (
    <div className="job-track" role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={counted ? job.max! : 100} aria-valuenow={counted ? job.value! : p}>
      <i style={fill} />
    </div>
  )
}

// The card's left edge (card-edges.css): a stalled job is stale, its outline stays neutral.
const EDGE = { running: 'running', stalled: 'stale', done: 'done', failed: 'failed' } as const satisfies Record<Job['state'], string>

/** The job's card in the chat, in the place of the bot's message for it. */
export function JobCard({ job }: { job: Job }) {
  // The only words that change by themselves are a numberless or waiting job's clock.
  useTick(job.state === 'running' && (clocked(job) || waits(job)))
  const last = lastLine(job)
  if (job.state === 'failed' || job.state === 'done') {
    return <JobOutcome {...job} state={job.state} stamp={last} />
  }
  return <ActiveJob job={job} stamp={last}>{hasCancelStatus(job) && <CancelJob job={job} />}</ActiveJob>
}

function CancelJob({ job, children }: { job: Job; children?: ReactNode }) {
  const action = useJobCancel(job)
  const desktop = useDesktop()
  if (!action) return children ?? null
  const { online, request, send } = action
  const failed = job.cancel?.state === 'failed'
  const pending = job.cancel?.state === 'requested' || request === 'sending'
  const error = failed ? job.cancel?.error || 'Cancellation failed' : request === 'failed' ? 'Cancellation not confirmed' : null
  const control = <div className="job-cancel" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {error && <span role="alert" className="job-error">{error}</span>}
    {!failed && <button type="button" className="job-stop" disabled={!online || pending}
      aria-label={`${pending ? 'Cancellation requested for' : 'Cancel'} ${job.label}${online ? '' : ' (offline)'}`}
      onClick={send}>{online || pending ? <Waits on={pending} failed={!!error}>Cancel</Waits> : 'Offline'}</button>}
  </div>
  // Only an available list action goes in the menu a hold opens. Keep the history
  // card, progress of a cancellation and any refusal or retry in plain view.
  if (children && !desktop && online && !pending && !error) {
    return <HoldRow key={job.thread_id} className="job-hold" label={job.label} title={job.label} actions={[{ id: 'cancel', label: 'Cancel Job', name: `Cancel ${job.label}`, icon: 'stop', tone: 'destructive', costly: true, quick: true, confirm: { title: 'Cancel this job?', label: 'Cancel Job' }, run: send }]}>{children}</HoldRow>
  }
  return <>{children}{control}</>
}

function ActiveJob({ job, stamp, children }: { job: Progress; stamp: string | null; children?: React.ReactNode }) {
  return (
    <div className={`job-card ${job.state}`} data-edge={EDGE[job.state]} role="group" aria-label={job.label}>
      <ProgressHead job={job} />
      <ProgressBody job={job} stamp={stamp} />
      {children}
    </div>
  )
}

const Name = ({ job, id }: { job: Progress; id?: string }) => <span className="job-label" id={id} title={job.label}>{job.label}</span>

function ProgressHead({ job }: { job: Progress }) {
  const far = amount(job)
  return <span className="job-bar-head">
    <Name job={job} />
    {far && <span className="num">{far}</span>}
  </span>
}

function ProgressBody({ job, stamp }: { job: Progress; stamp: string | null }) {
  return <>
    <Bar job={job} />
    {job.detail && <div className="job-detail">{job.detail}</div>}
    {stamp && <div className="job-fresh num">
      {job.state === 'stalled' && <Icon name="warn" size={14} />}
      {stamp}
    </div>}
  </>
}

// Only recognise whole bot reports. These are snapshots of this message, never
// inserted into the thread list or associated with another run by its title.
export function jobMessage(job: Job | null, message: Pick<Message, 'content' | 'components'>) {
  if (job) return <JobCard job={job} />
  const text = historicalJobText(message)
  if (!text) return null
  const outcome = legacyOutcome(text)
  if (outcome) return <JobOutcome {...outcome} />
  const match = /^(⚠ )?\*\*([^\n]{1,80}?)\*\* · ([^\n]+)$/.exec(text)
  if (!match) return null
  const [, warning, label, body] = match
  const tail = / · stalled, last update <t:(\d{1,11}):t> \(<t:\1:R>\)$/.exec(body!)
  if (Boolean(warning) !== Boolean(tail)) return null
  const ended = / · ended as stale, last update <t:(\d{1,11}):R>$/.exec(body!)
  const suffix = tail ?? ended ?? / · updated <t:(\d{1,11}):R>$/.exec(body!)
  const meter = readMeter(body!.slice(0, suffix?.index))
  if (!meter) return null
  if (ended) return <JobOutcome {...meter} label={label!} state="failed" error="Ended as stale" stamp={`Last update ${at(Number(ended[1]) * 1000)}`} />
  return <ActiveJob job={{ ...meter, label: label!, state: tail ? 'stalled' : 'running' }} stamp={tail ? `No update since ${at(Number(tail[1]) * 1000)}` : null} />
}

export function JobOutcome(job: Outcome) {
  const { state, error, stamp } = job
  const cancelled = job.cancel?.state === 'cancelled'
  const failed = state === 'failed' && !cancelled
  const short = failed && error?.trim().split('\n')[0]
  return (
    <details className={`job-card job-outcome ${state}`} data-edge={EDGE[state]}>
      <summary>
        <Icon name="down" size={14} />
        <ProgressHead job={job} />
        <span className="job-state">{cancelled ? 'Cancelled' : failed ? 'Failed' : 'Done'}</span>
        {short && <span className="job-error" title={short}>{short}</span>}
      </summary>
      <div className="job-report">
        <ProgressBody job={job} stamp={stamp} />
        {failed && error && <div className="job-detail job-error">{error}</div>}
      </div>
    </details>
  )
}

function JobMeter({ job, open }: { job: Job; open: boolean }) {
  const { value, max, unit } = job
  if (value === null || max === null || max <= 0) {
    // With no number at all its age is what is known, in the column of the others'.
    if (job.state === 'running' && clocked(job) && !waits(job)) return <span className="work-age num">{ageOf(job.started_at)}</span>
    return <span className="job-meter num">{value ? `${value}${unit ? ` ${unit}` : ' done'}` : lastLine(job)}</span>
  }
  const left = Number(Math.max(0, max - value).toPrecision(12))
  const time = timeLeft(job)
  return <span className="job-meter num">
    <span className="job-track" aria-hidden="true"><i style={{ width: `${part(job)}%` }} /></span>
    {/* Opened, its report says how far: here it stays for the row's spoken name. */}
    <span className={open ? 'visually-hidden' : undefined}>{time ? `${value.toLocaleString()} of ${max.toLocaleString()} · ${time}` : `${value.toLocaleString()} done · ${left.toLocaleString()} left`}</span>
  </span>
}

/** An opened row near the list's foot comes up whole, with what can be done with it. */
const whole = (el: Element) => el.closest('.job-entry')?.scrollIntoView({ block: 'nearest' })
/** A row that opens in place: its button, and under it, not in it, its report, whose words can be selected and read on
 *  their own while the button's name stays what the row is. `open` is where it is going. */
function OpensInPlace({ state, open, onToggle, labelId, head, children }: { state: string; open: boolean; onToggle: () => void; labelId: string; head: ReactNode; children: ReactNode }) {
  const reportId = useId()
  // The report stays drawn while it folds away, then leaves the tree.
  const [leaving, setLeaving] = useState(false)
  const fold = useRef<HTMLDivElement>(null)
  const was = useRef(open)
  if (was.current !== open) {
    was.current = open
    const moving = !open && fold.current !== null && parseFloat(getComputedStyle(fold.current).transitionDuration) > 0
    if (moving !== leaving) setLeaving(moving)
  }
  const settle = (e: React.TransitionEvent) => {
    if (!foldEnded(e)) return
    if (open) whole(e.currentTarget)
    else setLeaving(false)
  }
  return (
    <div className={`job-entry ${state}`}>
      <button type="button" className={`job-line ${state}`} aria-expanded={open} aria-controls={reportId} onClick={onToggle}>{head}</button>
      <div ref={fold} id={reportId} className="job-fold" data-open={open || undefined} role="group" aria-labelledby={labelId}
        // A fold cut short (the panel put away mid-way) ends without transitionend.
        onTransitionEnd={settle} onTransitionCancel={settle}>
        <div className="job-fold-clip">{(open || leaving) && children}</div>
      </div>
    </div>
  )
}

/** The command, whole, and under it the end of what it printed, held at its end as a terminal is, unless he has scrolled up in it. */
function Output({ opened }: { opened: { command?: string; text: string } | undefined }) {
  const box = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  const told = opened !== undefined
  useLayoutEffect(() => { if (told && box.current) whole(box.current) }, [told])
  useLayoutEffect(() => { if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight }, [opened?.text])
  if (!opened) return <div className="work-output" aria-busy="true" />
  return <div className="work-output">
    {opened.command && <pre className="work-command" tabIndex={0} aria-label="Command">$ {opened.command}</pre>}
    {opened.text && <pre ref={box} tabIndex={0} aria-label="Output" onScroll={handling('scroll', (e: UIEvent<HTMLElement>) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8 })}>{opened.text}</pre>}
  </div>
}

// Nothing came from it for so long: that is said in place of its last line, and it steps back behind what works.
const QUIET_MS = 10 * 60_000
const isQuiet = (item: BackgroundItem) => Date.now() - (item.lineAt ?? item.startedAt) > QUIET_MS
/** The order of the list: what works first, then what is quiet, the newest first in each. Once a row stands it keeps its
 *  place while the list is open, however its state changes; one that begins comes on top. */
function useOrder(items: BackgroundItem[]) {
  const places = useRef(new Map<string, number>())
  const began = items.filter((item) => !places.current.has(item.id)).sort((a, b) => Number(isQuiet(b)) - Number(isQuiet(a)) || a.startedAt - b.startedAt)
  for (const item of began) places.current.set(item.id, -places.current.size)
  return [...items].sort((a, b) => places.current.get(a.id)! - places.current.get(b.id)!)
}
/** A background shell or subagent (background.ts), drawn as a job is. */
function WorkLine({ thread, item, open, opened, onToggle, onStopped }: { thread: string; item: BackgroundItem; open: boolean; opened: { command?: string; text: string } | undefined; onToggle: () => void; onStopped: () => void }) {
  useTick(true)
  const labelId = useId()
  const quiet = isQuiet(item), age = ageOf(item.startedAt), silent = item.lineAt === undefined ? age : ageOf(item.lineAt)
  const [asks, setAsks] = useState<SheetSpec | null>(null)
  const [stopping, setStopping] = useState<'sent' | 'failed' | null>(null)
  const stop = async () => {
    setStopping('sent')
    try {
      await stopBackground(thread, item.id)
      onStopped()
    } catch { setStopping('failed') }
  }
  return <div className="job-row work-row" data-work={item.kind} data-quiet={quiet || undefined}>
    <OpensInPlace state="running" open={open} onToggle={onToggle} labelId={labelId} head={<>
      <span className="job-line-title"><span className="job-label" id={labelId} title={item.title}>{item.title}</span>{item.kind === 'task' && <span className="queue-label">agent</span>}</span>
      {/* Its latest line; opened, that is the last of its output. Long silent, that line is old ("done", and it still goes
          on): how long is said, or nothing where its own time says it. */}
      {quiet ? silent !== age && <span className="work-line">Nothing new for {silent}</span> : !open && item.line && <span className="work-line num">{item.line}</span>}
      <span className="work-age num">{age}</span>
    </>}>
      <div className="job-report">
        <Output opened={opened} />
        {mayStopBackground() && <div className="work-foot">
          {stopping === 'failed' && <span role="alert" className="job-error">Not stopped. Try again.</span>}
          <button type="button" className="job-stop" aria-label={`Stop ${item.title}`} disabled={stopping === 'sent'}
            onClick={(e) => setAsks({ title: `Stop “${item.title}”?`, confirm: true, at: below(e.currentTarget), groups: [[{ label: 'Stop', icon: 'stop', red: true, costly: true, run: () => void stop() }]] })}><Waits on={stopping === 'sent'} failed={stopping === 'failed'}>Stop</Waits></button>
        </div>}
      </div>
    </OpensInPlace>
    {asks && <Sheet spec={asks} onClose={() => setAsks(null)} />}
  </div>
}
const ageOf = (at: number) => duration(Date.now() - at, 'minute')

// A job can outlive thousands of messages. Only an explicit Jump moves the
// chat, whether or not its card is loaded. The row only opens and closes in place.
function JobLine({ job, onJump, open, opened, onToggle }: { job: Job; onJump?: (messageId: string) => void; open: boolean; /** What the shell it runs in printed, where that is known. */ opened?: { command?: string; text: string } | null; onToggle: () => void }) {
  useTick(true)
  const labelId = useId()
  const id = job.message_id
  const line = <OpensInPlace state={job.state} open={open} onToggle={onToggle} labelId={labelId} head={<>
    <span className="job-line-title"><Name job={job} id={labelId} />{job.state === 'stalled' ? <span>Stalled</span> : waits(job) && job.value !== null && <span>Waiting</span>}</span>
    <JobMeter job={job} open={open} />
  </>}>
    <div className="job-report">
      <span className="num">{measured(job) && `${amount(job)} · `}Updated {at(job.updated_at)}</span>
      {job.detail && <span className="job-detail">{job.detail}</span>}
      {opened !== null && <Output opened={opened} />}
    </div>
  </OpensInPlace>
  const target = id && onJump ? <div className="job-target">
    {line}
    <button type="button" className="job-jump" aria-label="Jump to job in chat" aria-describedby={labelId} onClick={() => onJump(id)}>Jump</button>
  </div> : line
  return <div className="job-row">{hasCancelStatus(job) ? <CancelJob job={job}>{target}</CancelJob> : target}</div>
}

/** What goes on in a thread, in the panel over the message box: its jobs, and the shells and subagents that go on beside
 *  the agent. A shell that reports to a job is that job's row. */
export function WorkLines({ thread, jobs, alone, onTotal, onJump }: { thread: string; jobs: Job[]; /** Nothing else is in the panel: its count, just under, says what it is. */ alone: boolean; /** How many they are, once told which shells report to a job. */ onTotal: (total: number) => void; onJump?: (messageId: string) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const { count, items, opened, failed, again } = useThreadBackground(thread, true, shellOf(open))
  const own = new Map(items?.flatMap((item) => (item.job ? [[item.job, item] as const] : [])))
  const others = useOrder(items?.filter((item) => !item.job || !jobs.some((j) => j.id === item.job)) ?? [])
  const toggle = (id: string) => setOpen((was) => (was === id ? null : id))
  const total = items ? jobs.length + others.length : runningCount(jobs, count)
  useEffect(() => { if (items) onTotal(total) }, [items, total, onTotal])
  return (
    <section className="waiting-jobs" aria-label="Running">
      {!alone && <div className="queue-head"><span className="queue-title">Running</span><span className="queue-total num">{total}</span></div>}
      <div className="queue-rows" data-autofocus tabIndex={-1}>
        {jobs.map((j) => {
          const shell = own.get(j.id), key = shell?.id ?? `job ${j.id}`
          return <JobLine key={`${j.id}:${j.run_id ?? j.started_at}`} job={j} onJump={onJump} open={open === key} opened={shell ? (opened?.id === shell.id ? opened : undefined) : null} onToggle={() => toggle(key)} />
        })}
        {others.map((item) => <WorkLine key={item.id} thread={thread} item={item} open={open === item.id} opened={opened?.id === item.id ? opened : undefined} onToggle={() => toggle(item.id)} onStopped={again} />)}
        {!items && (failed ? <FormError retry={again}>{'The machine did not say what runs.'}</FormError>
          : <LoadingRows label="Loading what runs" className="work-loading" rows={Array.from({ length: Math.min(8, Math.max(1, total - jobs.length)) }, (_, i) => ({ name: 150 + (i % 3) * 40, lines: ['60%'] }))} />)}
      </div>
    </section>
  )
}
const shellOf = (open: string | null) => (open?.startsWith('job ') ? null : open)
/** How many the count at the panel's foot says before the list was opened. Jobs run in shells of the same thread as a rule, so the two are not added up. */
export const runningCount = (jobs: Job[], background: number) => Math.max(jobs.length, background)
