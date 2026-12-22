// Live progress in history and the Waiting panel. Terminal outcomes stay in history.
// A job is drawn in three sizes from the same parts: its card, its row in Jobs, and one line once it
// ended. Name says what it is (whole on a card and an open row, cut with its tip on one line), Bar how
// far, and lastLine what is known without a number; tests/job-layout holds every state in each.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { HoldRow } from './HoldRow.tsx'
import { useDesktop } from './viewport.ts'
import { amount, hasCancelStatus, measured, part, useJobCancel, waits, type Job, type Progress } from './jobs.ts'
import { clock } from './text.ts'

/** Seconds or minutes since a hub-clock time, as the card says it. */
const since = (at: number) => span(Date.now() - at)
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
      return j.ended_at ? `Done at ${at(j.ended_at)} · took ${span(j.ended_at - j.started_at)}` : 'Done'
    case 'failed':
      return `${j.cancel?.state === 'cancelled' ? 'Cancelled' : 'Failed'}${j.ended_at ? ` at ${at(j.ended_at)}` : ''}`
  }
}
function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

function Bar({ job }: { job: Progress }) {
  const p = part(job) ?? (job.state === 'done' ? 100 : null)
  const counted = measured(job)
  if (p === null || (p === 0 && !counted && job.state !== 'failed')) return null
  const fill = { '--job-at': `${p}%` } as React.CSSProperties
  return (
    <div className="bb-track job-track" role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={counted ? job.max! : 100} aria-valuenow={counted ? job.value! : p}>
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
      onClick={send}>{pending ? 'Cancelling…' : online ? 'Cancel' : 'Offline'}</button>}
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
  return <span className="bb-bar-head">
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

type Outcome = Progress & { state: 'done' | 'failed'; error: string | null; stamp: string | null; cancel?: Job['cancel'] }

function readMeter(body: string) {
  const meter = /^(-?\d+(?:\.\d+)?) of (\d+(?:\.\d+)?)(?: (.{1,16}?))? · \d{1,3}% [▰▱]{10}(?: · (.*))?$/.exec(body)
  if (!meter || !Number.isFinite(Number(meter[1])) || !Number.isFinite(Number(meter[2])) || Number(meter[2]) <= 0) return null
  return { value: Number(meter[1]), max: Number(meter[2]), unit: meter[3] ?? null, detail: meter[4] ?? null }
}

// Only recognise whole bot reports. These are snapshots of this message, never
// inserted into the thread list or associated with another run by its title.
export function jobMessage(job: Job | null, text: string) {
  if (job) return <JobCard job={job} />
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

// A retry can move the job id to another message. Decode the old bot's timed
// report and its compact successor only when the structured job is absent.
export function legacyOutcome(text: string): Outcome | null {
  const match = /^([✓✗]) \*\*([^\n]{1,80}?)\*\* · (?:([^\n]*?) · )?(done|failed)(?: (in|after) (\d+s|\d+m \d+s|\d+h \d+m))?(?:: ([\s\S]+))?$/.exec(text)
  if (!match) return null
  const [, sign, label, body, state, prep, duration, error] = match
  const failed = sign === '✗'
  if (failed !== (state === 'failed') || (!failed && error) || (body && !duration) || (prep && prep !== (failed ? 'after' : 'in'))) return null
  const meter = body && readMeter(body)
  return {
    label: label!, state: failed ? 'failed' : 'done', error: error ?? null,
    ...(meter || { value: null, max: null, unit: null, detail: body ?? null }),
    stamp: (failed ? 'Failed' : 'Done') + (duration ? ` ${prep} ${duration}` : ''),
  }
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

function JobMeter({ job }: { job: Job }) {
  const { value, max, unit } = job
  if (value === null || max === null || max <= 0) {
    return <span className="num">{value ? `${value}${unit ? ` ${unit}` : ' done'}` : lastLine(job)}</span>
  }
  const left = Number(Math.max(0, max - value).toPrecision(12))
  return <span className="job-meter num">
    <span className="bb-track job-track" aria-hidden="true"><i style={{ width: `${part(job)}%` }} /></span>
    <span>{value} done · {left} left</span>
  </span>
}

// A job can outlive thousands of messages. Only an explicit Jump moves the
// chat, whether or not its card is loaded. The row only opens and closes in place.
function JobLine({ job, onJump }: { job: Job; onJump?: (messageId: string) => void }) {
  useTick(!measured(job) && !job.value)
  const labelId = useId()
  const reportId = useId()
  const [expanded, setExpanded] = useState(false)
  // The report stays drawn while it folds away, then leaves the tree.
  const [leaving, setLeaving] = useState(false)
  const fold = useRef<HTMLDivElement>(null)
  const id = job.message_id
  const toggle = () => {
    const moving = expanded && fold.current !== null && parseFloat(getComputedStyle(fold.current).transitionDuration) > 0
    setLeaving(moving)
    setExpanded(v => !v)
  }
  const settle = (e: React.TransitionEvent) => { if (e.target === e.currentTarget && !expanded) setLeaving(false) }
  // The report lies under the row's button, not in it: its words can be selected and read on
  // their own, and the button's name stays the job and how far it is.
  const line = (
    <div className={`job-entry ${job.state}`}>
      <button type="button" className={`job-line ${job.state}`} aria-expanded={expanded} aria-controls={reportId} onClick={toggle}>
        <span className="job-line-title"><Name job={job} id={labelId} />{job.state === 'stalled' ? <span>Stalled</span> : waits(job) && job.value !== null && <span>Waiting</span>}</span>
        <JobMeter job={job} />
      </button>
      <div ref={fold} id={reportId} className="job-fold" data-open={expanded || undefined} role="group" aria-labelledby={labelId}
        // A fold cut short (the panel put away mid-way) ends without transitionend.
        onTransitionEnd={settle} onTransitionCancel={settle}>
        <div className="job-fold-clip">
          {(expanded || leaving) && <div className="job-report">
            <span className="num">{measured(job) && `${amount(job)} · `}Updated {at(job.updated_at)}</span>
            {job.detail && <span className="job-detail">{job.detail}</span>}
          </div>}
        </div>
      </div>
    </div>
  )
  const target = id && onJump ? <div className="job-target">
    {line}
    <button type="button" className="job-jump" aria-label="Jump to job in chat" aria-describedby={labelId} onClick={() => onJump(id)}>Jump</button>
  </div> : line
  return <div className="job-row">{hasCancelStatus(job) ? <CancelJob job={job}>{target}</CancelJob> : target}</div>
}

export function JobLines({ jobs, onJump }: { jobs: Job[]; onJump?: (messageId: string) => void }) {
  return (
    <section className="waiting-jobs" aria-label="Jobs">
      <div className="queue-head"><span className="queue-title">Jobs</span><span className="queue-total num">{jobs.length}</span></div>
      <div className="queue-rows" data-autofocus tabIndex={-1}>
        {jobs.map(j => <JobLine key={`${j.id}:${j.run_id ?? j.started_at}`} job={j} onJump={onJump} />)}
      </div>
    </section>
  )
}
