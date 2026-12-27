// What a friend's agents did, as both hubs wrote it down (docs/connect.md): all of it, or one job's commands while it works
// and after it.

import { useEffect, useState } from 'react'
import { ApiError } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { inSentence } from '../direction.ts'
import { clock, fromTime } from '../text.ts'
import { Outlines } from '../Outlines.tsx'
import type { Friend } from './connect.ts'
import { workApi, type FriendJob, type RecordLine } from './work.ts'

export const AtWork = () => <span className="working-dots" role="img" aria-label="At work"><i /><i /><i /></span>

/** Of a command, the entry that says how it ended belongs to it (connect-jobs.ts writes both). */
const ENDED = /^(?:Done \((\d+)\)|Stopped$|Ended after half an hour$|Ended: )/
type Told = { at: number; what: string; command: boolean; /** How it ended: null while it runs. */ end: string | null; well: boolean }
export function told(entries: RecordLine[]): Told[] {
  const out: Told[] = [], runs = new Map<string, Told>()
  for (const { at, job, what } of entries) {
    const of = runs.get(job), ended = of && ENDED.exec(what)
    if (ended) {
      of.end = ended[1] === undefined ? what : ended[1] === '0' ? 'Done' : `Failed (${ended[1]})`
      of.well = ended[1] === '0'
      runs.delete(job)
      continue
    }
    const command = what.startsWith('$ '), one: Told = { at, what: command ? what.slice(2) : what, command, end: null, well: false }
    if (command) runs.set(job, one)
    out.push(one)
  }
  return out
}

/** What was done with this friend, or in one job: each command with its time and how it ended. */
export function Record({ friend, job, onClose }: { friend: Friend; job?: Pick<FriendJob, 'id' | 'name' | 'state' | 'commands'>; onClose: () => void }) {
  const [said, setSaid] = useState<Awaited<ReturnType<typeof workApi.record>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const live = job?.state === 'open', rows = told(said?.entries ?? [])
  // While it works each new command is heard of, and the end of one is not: that is asked for.
  const runs = live && rows.some((r) => r.command && r.end === null)
  useEffect(() => { let here = true; workApi.record(friend.user_id, job?.id).then((r) => { if (here) { setSaid(r); setError(null) } }, (e: unknown) => { if (here) setError((e instanceof ApiError && e.message) || 'The hub did not answer. Try again.') }); return () => { here = false } }, [friend.user_id, job?.id, job?.state, job?.commands, again])
  useEffect(() => { if (!runs) return; const t = window.setTimeout(() => setAgain(again + 1), 2_000); return () => window.clearTimeout(t) }, [runs, again])
  return (
    <Dialog title={!job ? 'What was done' : live ? 'What it does' : 'What it did'} sub={job ? `in “${inSentence(job.name)}”` : `with ${inSentence(friend.name)}`} className="friend-agents" onClose={onClose}>
      {!said && !error && <Outlines of="record" label="Reading what was done" />}
      {error && <p role="alert">{error}</p>}
      {said && !said.whole && <p role="alert"><b>An entry was changed or taken out after it was written.</b></p>}
      {said && !rows.length && <p>Nothing yet.</p>}
      {rows.length > 0 && <ol className="friend-record">
        {(job ? rows : [...rows].reverse()).map((r, i) => <li key={i}>
          <time className="num" dateTime={new Date(r.at).toISOString()}>{job ? clock(r.at) : fromTime(r.at)}</time>
          {r.command ? <code>{r.what}</code> : <span dir="auto">{r.what}</span>}
          {r.end !== null ? <small className={r.well ? undefined : 'failed'}>{r.end}</small> : r.command && live && <AtWork />}
        </li>)}
      </ol>}
    </Dialog>
  )
}
/** Opens it from a job's card or line. */
export function WhatItDid({ friend, job }: { friend: Friend; job: FriendJob }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>{job.state === 'open' ? 'What it does' : 'What it did'}</button>
    {open && <Record friend={friend} job={job} onClose={() => setOpen(false)} />}
  </>
}
