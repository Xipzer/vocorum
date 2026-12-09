// A long job's live card (jobs.ts): drawn in the place of the bot's text bar for it in the chat,
// and as one line above the message box while it runs. Both are the Board's progress block in
// look (label, how far, the bar, a detail line), with how fresh it is: "updated 20 s ago" while
// it runs, amber "Stalled" when the hub stopped hearing from it, then Done or Failed and why.

import { useEffect, useState } from 'react'
import { Icon } from './icons.tsx'
import { amount, live, percent, type Job } from './jobs.ts'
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

/** What the card's last line says about the job's state and freshness. */
function freshness(j: Job) {
  switch (j.state) {
    case 'running':
      return j.max === null && j.value === null ? `Running for ${since(j.started_at)} · updated ${since(j.updated_at)} ago` : `Updated ${since(j.updated_at)} ago`
    case 'stalled':
      return `Stalled · last update ${at(j.updated_at)}`
    case 'done':
      return j.ended_at ? `Done at ${at(j.ended_at)} · took ${span(j.ended_at - j.started_at)}` : 'Done'
    case 'failed':
      return `Failed${j.ended_at ? ` at ${at(j.ended_at)}` : ''}`
  }
}
function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

function Bar({ job }: { job: Job }) {
  const p = percent(job)
  if (p === null) return null
  return (
    <div className="bb-track job-track" role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={job.max ?? undefined} aria-valuenow={job.value ?? undefined}>
      <i style={{ width: `${job.state === 'done' ? 100 : p}%` }} />
    </div>
  )
}

/** The job's card in the chat, in the place of the bot's message for it. */
export function JobCard({ job }: { job: Job }) {
  useTick(live(job))
  return (
    <div className={`job-card ${job.state}`} role="group" aria-label={job.label}>
      <div className="bb-bar-head">
        <span className="job-label">{job.label}</span>
        <span className="num">{amount(job)}</span>
      </div>
      <Bar job={job} />
      {job.detail && <div className="job-detail">{job.detail}</div>}
      {job.state === 'failed' && job.error && <div className="job-error">{job.error}</div>}
      <div className="job-fresh num">
        {job.state === 'stalled' && <Icon name="warn" size={14} />}
        {freshness(job)}
      </div>
    </div>
  )
}

/** The running and stalled jobs of a thread, one line each, above its message box. A click goes to the card. */
export function JobLines({ jobs, onJump }: { jobs: Job[]; onJump?: (messageId: string) => void }) {
  const running = jobs.filter(live)
  useTick(running.length > 0)
  if (!running.length) return null
  return (
    <>
      {running.map((j) => {
        const p = percent(j)
        const words = [j.label, amount(j) || `running for ${since(j.started_at)}`, j.state === 'stalled' ? `stalled since ${at(j.updated_at)}` : null].filter(Boolean).join(' · ')
        return (
          <button key={j.id} type="button" className={`job-line ${j.state}`} disabled={!j.message_id || !onJump} onClick={() => j.message_id && onJump?.(j.message_id)} title={j.message_id ? 'Show the card' : undefined}>
            {j.state === 'stalled' ? <Icon name="warn" size={14} /> : <i className="job-ring" style={{ '--p': `${p ?? 0}%` } as React.CSSProperties} aria-hidden="true" />}
            <span className="num">{words}</span>
          </button>
        )
      })}
    </>
  )
}
