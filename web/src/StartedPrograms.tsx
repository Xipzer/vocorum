// What agents started by hand and that still runs: a preview server, a watcher, a download (src/started-programs.ts).
// Several of one name from one thread are one row. What a closed thread left behind stands first, in amber. One can be
// stopped, once he has been told what it is and whose, or its agent asked.

import { useEffect, useMemo, useState } from 'react'
import { api, type StartedProgram } from './api.ts'
import type { Ask } from './AskAgent.tsx'
import { lasted } from './expected.ts'
import { because } from './failure.ts'
import { HoldRow } from './HoldRow.tsx'
import { room } from './service-words.ts'
import { lastRead } from './last-read.ts'
import { below, Sheet, type SheetAt } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { ageIn, plain } from './text.ts'
import { whileSeen } from './while-seen.ts'
import { Led } from './Led.tsx'
import { inSentence } from './direction.ts'

/** `thread` is null where he has none to open. */
export type Started = { key: string; name: string; count: number; age: number; memory: number; ports: number[]; thread: string | null; from: string; closed: boolean; /** What to stop, or null where that is not for the app. */ ids: string[] | null }
const LOOK_MS = 30_000
// Enough to see what is left behind; the filter shows them all.
const FIRST = 5
/** The first few, or all where only one would be left out. */
export const firstOf = (rows: Started[]) => rows.length > FIRST + 1 ? rows.slice(0, FIRST) : rows

const programsRead = lastRead<StartedProgram[]>('programs')
/** Null until the hub has said, and for a hub that does not know. `told`: the list as it is after a stop. */
export function useStartedPrograms(): { rows: Started[] | null; told: (programs: StartedProgram[]) => void } {
  const known = useStore((d) => d.state?.hub_owner !== false && d.state?.features?.includes('started-programs') === true)
  const threads = useStore((d) => d.state?.threads)
  // From earlier they are to be read only: Stop is for what runs now.
  const [programs, setPrograms] = useState<StartedProgram[] | null>(() => programsRead.get()?.value.map((p) => ({ ...p, stops: false })) ?? null)
  useEffect(() => {
    if (!known) return setPrograms(null)
    const viewer = store.viewerGuard()
    let live = true
    // Beside the services: when it is not read, what was there stands, and the next look tries again.
    const off = whileSeen(() => void api.startedPrograms().then((r) => { if (live && viewer()) { programsRead.set(r.programs); setPrograms(r.programs) } }, () => {}), LOOK_MS)
    return () => { live = false; off() }
  }, [known])
  const rows = useMemo(() => {
    if (!programs) return null
    const rows = new Map<string, Started>()
    for (const p of programs) {
      const key = `${p.thread} ${p.name}`, row = rows.get(key), thread = threads?.find((t) => t.id === p.thread)
      rows.set(key, {
        key, name: p.name, thread: thread?.id ?? null, count: (row?.count ?? 0) + 1, age: Math.max(row?.age ?? 0, p.age), memory: (row?.memory ?? 0) + p.memory,
        ports: [...(row?.ports ?? []), ...(p.port ? [p.port] : [])], from: thread ? plain(thread.name ?? '') : p.thread ? 'A thread that is not in your list' : 'No thread of this hub', closed: thread?.thread_metadata?.archived === true,
        ids: p.stops && row?.ids !== null ? [...(row?.ids ?? []), p.id] : null,
      })
    }
    return [...rows.values()].sort((a, b) => Number(b.closed) - Number(a.closed) || b.age - a.age)
  }, [programs, threads])
  return { rows, told: (next) => { programsRead.set(next); setPrograms(next) } }
}

export function askAbout(p: Started): Ask {
  const many = p.count > 1, it = many ? 'them' : 'it'
  // A closed thread is not written to, so another agent reads this.
  const whose = !p.thread ? '' : p.closed ? `, started in “${inSentence(p.from)}”,` : ' from this thread'
  return {
    threads: p.thread ? [p.thread] : [],
    text: `${many ? `${p.count} × ${p.name}` : p.name}${p.ports.length ? ` on port ${p.ports.join(', ')}` : ''}${whose} still ${many ? 'run' : 'runs'} after ${lasted(p.age * 1000)}. If nothing needs ${it} any more, stop ${it}.`,
  }
}

const called = (p: Started) => (p.count > 1 ? `${p.count} × ${p.name}` : p.name)

/** Stop asks first: what it is, whose, and for how long it has run. */
export function useStopStarted(told: (programs: StartedProgram[]) => void) {
  const [asked, setAsked] = useState<{ p: Started; at: SheetAt } | null>(null)
  const stop = (p: Started) => void api.stopPrograms(p.ids!).then(({ results, programs }) => {
    told(programs)
    const left = results.filter((r) => r === 'left' || r === 'refused').length
    if (left) store.fail(`${called({ ...p, count: left })} did not stop.`)
    else store.notice(`${called(p)} stopped.`)
  }, (e: unknown) => store.fail(because(`${called(p)} did not stop.`, e)))
  const p = asked?.p
  return {
    ask: (what: Started, from: Element) => setAsked({ p: what, at: below(from) }),
    sheet: asked && p && <Sheet opening={asked} onClose={() => setAsked(null)} spec={{
      at: asked.at, title: `Stop ${called(p)}?`, confirm: true,
      subtitle: `${p.thread || p.closed ? `Started in “${p.from}”` : p.from}${p.closed ? ', closed since' : ''}. Up for ${lasted(p.age * 1000)}${p.ports.length ? `, on port ${p.ports.join(', ')}` : ''}.`,
      groups: [[{ label: 'Stop', icon: 'stop', red: true, costly: true, run: () => stop(p) }]],
    }} />,
  }
}

export function StartedRows({ rows, onOpen, onAsk, onStop }: { rows: Started[]; onOpen: (thread: string) => void; onAsk: (p: Started, from: Element) => void; onStop: (p: Started, from: Element) => void }) {
  return rows.map((p) => (
    <HoldRow key={p.key} className="service-hold" label={p.name} actions={[p.ids && { id: 'stop', label: 'Stop', name: `Stop ${p.name}`, icon: 'stop', tone: 'destructive', costly: true, run: (row) => onStop(p, row) }, { id: 'ask', label: 'Ask Agent', name: `Ask agent about ${p.name}`, icon: 'robot', run: (row) => onAsk(p, row) }]}>
      <button type="button" className="service-row started" data-opens={p.thread || undefined} disabled={!p.thread} onClick={() => p.thread && onOpen(p.thread)}>
        <span className="service-line">
          <i className={`st ${p.closed ? 'left' : 'ok'}`} role="img" aria-label={p.closed ? 'Left running' : 'Running'} />
          <b dir="auto">{p.name}</b>
          <span className="service-meta num">{[p.count > 1 && `${p.count}×`, p.ports.length > 0 && `port ${p.ports.join(', ')}`, ageIn(p.age * 1000)].filter(Boolean).join(' · ')}</span>
          <span className="service-memory num">{room(p.memory)}</span>
        </span>
        <span className="service-from"><Led lead={p.closed && 'Closed thread · '} text={p.from} /></span>
      </button>
    </HoldRow>
  ))
}
