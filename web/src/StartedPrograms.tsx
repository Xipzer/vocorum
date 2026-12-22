// What agents started by hand and that still runs: a preview server, a watcher, a download (src/started-programs.ts).
// Several of one name from one thread are one row. What a closed thread left behind stands first, in amber. Nothing is
// stopped from here: the agent that started it is asked.

import { useEffect, useMemo, useState } from 'react'
import { api, type StartedProgram } from './api.ts'
import type { Ask } from './AskAgent.tsx'
import { HoldRow } from './HoldRow.tsx'
import { room, lasted } from './service-words.ts'
import { store, useStore } from './store.ts'
import { plain } from './text.ts'
import { whileSeen } from './while-seen.ts'

/** `thread` is null where he has none to open. */
export type Started = { key: string; name: string; count: number; age: number; memory: number; ports: number[]; thread: string | null; from: string; closed: boolean }
const LOOK_MS = 30_000
// Enough to see what is left behind; the filter shows them all.
const FIRST = 5
/** The first few, or all where only one would be left out. */
export const firstOf = (rows: Started[]) => rows.length > FIRST + 1 ? rows.slice(0, FIRST) : rows

/** Null until the hub has said, and for a hub that does not know. */
export function useStartedPrograms(): Started[] | null {
  const known = useStore((d) => d.state?.hub_owner !== false && d.state?.features?.includes('started-programs') === true)
  const threads = useStore((d) => d.state?.threads)
  const [programs, setPrograms] = useState<StartedProgram[] | null>(null)
  useEffect(() => {
    if (!known) return setPrograms(null)
    const viewer = store.viewerGuard()
    let live = true
    // Beside the services: when it is not read, what was there stands, and the next look tries again.
    const off = whileSeen(() => void api.startedPrograms().then((r) => { if (live && viewer()) setPrograms(r.programs) }, () => {}), LOOK_MS)
    return () => { live = false; off() }
  }, [known])
  return useMemo(() => {
    if (!programs) return null
    const rows = new Map<string, Started>()
    for (const p of programs) {
      const key = `${p.thread} ${p.name}`, row = rows.get(key), thread = threads?.find((t) => t.id === p.thread)
      rows.set(key, {
        key, name: p.name, thread: thread?.id ?? null, count: (row?.count ?? 0) + 1, age: Math.max(row?.age ?? 0, p.age), memory: (row?.memory ?? 0) + p.memory,
        ports: [...(row?.ports ?? []), ...(p.port ? [p.port] : [])], from: thread ? plain(thread.name ?? '') : p.thread ? 'A thread that is not in your list' : 'No thread of this hub', closed: thread?.thread_metadata?.archived === true,
      })
    }
    return [...rows.values()].sort((a, b) => Number(b.closed) - Number(a.closed) || b.age - a.age)
  }, [programs, threads])
}

export function askAbout(p: Started): Ask {
  const many = p.count > 1, it = many ? 'them' : 'it'
  // A closed thread is not written to, so another agent reads this.
  const whose = !p.thread ? '' : p.closed ? `, started in “${p.from}”,` : ' from this thread'
  return {
    threads: p.thread ? [p.thread] : [],
    text: `${many ? `${p.count} × ${p.name}` : p.name}${p.ports.length ? ` on port ${p.ports.join(', ')}` : ''}${whose} still ${many ? 'run' : 'runs'} after ${lasted(p.age * 1000)}. If nothing needs ${it} any more, stop ${it}.`,
  }
}

export function StartedRows({ rows, onOpen, onAsk }: { rows: Started[]; onOpen: (thread: string) => void; onAsk: (p: Started, from: Element) => void }) {
  return rows.map((p) => (
    <HoldRow key={p.key} className="service-hold" label={p.name} actions={[{ id: 'ask', label: 'Ask agent', name: `Ask agent about ${p.name}`, icon: 'robot', run: (row) => onAsk(p, row) }]}>
      <button type="button" className="service-row started" disabled={!p.thread} onClick={() => p.thread && onOpen(p.thread)}>
        <span className="service-line">
          <i className={`st ${p.closed ? 'left' : 'ok'}`} role="img" aria-label={p.closed ? 'Left running' : 'Running'} />
          <b>{p.name}</b>
          <span className="service-meta num">{[p.count > 1 && `${p.count}×`, p.ports.length > 0 && `port ${p.ports.join(', ')}`, lasted(p.age * 1000)].filter(Boolean).join(' · ')}</span>
          <span className="service-memory num">{room(p.memory)}</span>
        </span>
        <span className="service-from">{p.closed && 'Closed thread · '}{p.from}</span>
      </button>
    </HoldRow>
  ))
}
