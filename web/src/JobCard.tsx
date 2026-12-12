// A long job's live card (jobs.ts): drawn in the place of the bot's text bar for it in the chat,
// and as one line above the message box while it runs. Both are the Board's progress block in
// look (label, how far, the bar, a detail line). A card that is live does not say how fresh it is:
// while its reports come, the bar moves between them at the job's own pace and there is no age line.
// Its last line is for what a moving bar cannot say: amber "No update since" when the hub stopped
// hearing from it, then Done or Failed with when and why; a job with no number has its clock there.
// The two never say the same thing at once: while a job's card is whole on screen, its line above
// the box is only its mark and its name; how far and since when come back once the card is out of view.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Icon } from './icons.tsx'
import { amount, glide, live, part, percent, type Job } from './jobs.ts'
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

// The jobs whose card is whole on screen now, said by each card itself.
const shown = new Set<string>()
const watchers = new Set<() => void>()
let version = 0
function setShown(id: string, whole: boolean) {
  if (whole === shown.has(id)) return
  if (whole) shown.add(id)
  else shown.delete(id)
  version++
  for (const w of watchers) w()
}
const useShown = () => useSyncExternalStore((l) => (watchers.add(l), () => void watchers.delete(l)), () => version)

/** The card's last line: nothing while a job with a number runs and reports. */
function lastLine(j: Job) {
  switch (j.state) {
    case 'running':
      return j.value === null ? `Running for ${since(j.started_at)}` : null
    // What is known is that nothing came since, not that the job stopped.
    case 'stalled':
      return `No update since ${at(j.updated_at)}`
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
  const p = part(job)
  if (p === null) return null
  const over = glide(job)
  const fill = { '--job-at': `${job.state === 'done' ? 100 : p}%`, ...(over === null ? null : { '--job-glide': `${over}ms` }) } as React.CSSProperties
  return (
    <div className="bb-track job-track" role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={job.max ?? undefined} aria-valuenow={job.value ?? undefined}>
      <i style={fill} />
    </div>
  )
}

/** The job's card in the chat, in the place of the bot's message for it. */
export function JobCard({ job }: { job: Job }) {
  // The only words that change by themselves are a numberless job's clock.
  useTick(job.state === 'running' && job.value === null)
  const last = lastLine(job)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const seen = new IntersectionObserver(([entry]) => setShown(job.id, (entry?.intersectionRatio ?? 0) >= 0.99), { threshold: [0, 0.99, 1] })
    seen.observe(el)
    return () => { seen.disconnect(); setShown(job.id, false) }
  }, [job.id])
  return (
    <div ref={box} className={`job-card ${job.state}`} role="group" aria-label={job.label}>
      <div className="bb-bar-head">
        <span className="job-label">{job.label}</span>
        <span className="num">{amount(job)}</span>
      </div>
      <Bar job={job} />
      {job.detail && <div className="job-detail">{job.detail}</div>}
      {job.state === 'failed' && job.error && <div className="job-error">{job.error}</div>}
      {last && (
        <div className="job-fresh num">
          {job.state === 'stalled' && <Icon name="warn" size={14} />}
          {last}
        </div>
      )}
    </div>
  )
}

/** The running and stalled jobs of a thread above its message box. A click goes to the card.
 *  The line above the box is the agent's (item 89): `beside` is for a line that has the agent's
 *  words on it (working, typing, asleep). Those stay whole and the jobs give way: each is only its
 *  mark at the line's end, its percent beside it where it has one, and its words are its name and
 *  its tooltip. Without the agent's words the jobs have the line, one each, in words. The two
 *  are the same height (65-job-card.css), so going between them moves nothing. */
export function JobLines({ jobs, onJump, beside = false }: { jobs: Job[]; onJump?: (messageId: string) => void; beside?: boolean }) {
  const running = jobs.filter(live)
  useTick(running.some((j) => j.value === null))
  useShown()
  if (!running.length) return null
  return (
    <>
      {running.map((j) => {
        const p = percent(j)
        const all = [j.label, amount(j) || `running for ${since(j.started_at)}`, j.state === 'stalled' ? `no update since ${at(j.updated_at)}` : null].filter(Boolean).join(' · ')
        const words = beside ? (p === null ? null : `${p}%`) : shown.has(j.id) ? j.label : all
        const says = beside ? { 'aria-label': all, title: all, 'data-tip-wide': '' } : { title: j.message_id ? 'Show the card' : undefined }
        return (
          <button key={j.id} type="button" className={`job-line ${j.state}${beside ? ' beside' : ''}`} disabled={!j.message_id || !onJump} onClick={() => j.message_id && onJump?.(j.message_id)} {...says}>
            {j.state === 'stalled' ? <Icon name="warn" size={14} /> : <i className="job-ring" style={{ '--p': `${p ?? 0}%` } as React.CSSProperties} aria-hidden="true" />}
            {words && <span className="num">{words}</span>}
          </button>
        )
      })}
    </>
  )
}
