// What runs as a service on the owner's other machines, and on the hub's own where that is a Mac, as each machine's own bot
// says it: to look at, what is broken first. Nothing is started or stopped from here; an agent can be asked about one.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiError, type MachineService, type MachineSummary, type ServicesHost } from './api.ts'
import type { Ask } from './AskAgent.tsx'
import { useFleet } from './fleet.ts'
import { HoldRow } from './HoldRow.tsx'
import { lastRead } from './last-read.ts'
import { room, SERVICE_DOT, SERVICE_LABEL, serviceBroken, short } from './service-words.ts'
import { store, useStore } from './store.ts'
import { ageIn } from './time-format.ts'
import { whileSeen } from './while-seen.ts'

export const MACHINE_SERVICES_FEATURE = 'machine-services'
/** `earlier`: what this device read before; the machine has not said it yet since the list was opened, or no longer answers. */
export type ElsewhereServices = { machine: string; services: MachineService[]; earlier: boolean }
/** The hub's own computer, where the hub does not read its services itself. `none`: no agent is there to tell them; `failed`: it
 *  did not answer; `old`: its Kimaki does not tell them yet; `untold`: nobody can tell them there, as on Windows. */
export type OwnServices = { read: 'read' | 'not yet' | 'failed' | 'old' | 'untold' | 'off' | 'none'; services: MachineService[] }
const elsewhereRead = lastRead<Record<string, MachineService[]>>('elsewhere')
export const LOOK_MS = 30_000
const STALE_MS = 75_000
const knows = (d: typeof store.data) => d.state?.hub_owner !== false && d.state?.features?.includes(MACHINE_SERVICES_FEATURE) === true
// What is broken and a few more; the rest behind one press.
const FIRST = 5
const NOBODY: MachineSummary[] = []

/** The machines that are the hub's own computer, and the others. Until the hub has said which it is on, none is another one,
 *  where it lists its own services: they would be there twice. */
function useSides(host: ServicesHost | undefined) {
  const known = useStore(knows)
  const { machines, read } = useFleet()
  const names = (host?.here ?? (host?.machine ? [host.machine] : [])).map((name) => name.toLowerCase())
  return {
    known, read,
    here: names.flatMap((name) => machines.find((m) => m.name.toLowerCase() === name) ?? []),
    others: known && (names.length || host?.told === 'agent' || host?.told === null) ? machines.filter((m) => !names.includes(m.name.toLowerCase())) : NOBODY,
  }
}

/** What each other machine that is on says it runs, and the hub's own computer where its agent tells that. `untold`: those
 *  that cannot tell; `mute`: those that gave no answer, or have an older Kimaki that never does (`old`); `none`: those that run
 *  nothing; `asking`: one of them has not answered yet. */
export function useOtherServices(host: ServicesHost | undefined): { others: ElsewhereServices[]; untold: string[]; mute: Array<{ name: string; old: boolean }>; none: string[]; asking: boolean; again: () => void; own?: OwnServices } {
  const { known, read, here, others } = useSides(host)
  const byAgent = known && host?.told === 'agent'
  // Each agent on it says the same.
  const asked = byAgent ? here.find((m) => m.online !== false) : undefined
  const key = [...(asked ? [asked] : []), ...others.filter((m) => m.online !== false)].map((m) => m.name).join('\n')
  const [found, setFound] = useState<Record<string, MachineService[]>>({}), [failed, setFailed] = useState<Record<string, 'failed' | 'untold' | 'old'>>({})
  const [reads, setReads] = useState(0), again = useCallback(() => { setFailed({}); setReads((n) => n + 1) }, [])
  const before = known ? elsewhereRead.get()?.value : undefined
  useEffect(() => {
    if (!key) return
    const viewer = store.viewerGuard()
    let live = true
    const said = new Map<string, number>()
    const off = whileSeen(() => {
      for (const name of key.split('\n')) api.machineServices(name).then(
        ({ services }) => {
          if (!live || !viewer()) return
          // Of the machines he still has; one taken out goes from the device too.
          const kept = Object.entries(elsewhereRead.get()?.value ?? {}).filter(([other]) => store.data.state?.machines?.includes(other))
          elsewhereRead.set({ ...Object.fromEntries(kept), [name]: services })
          said.set(name, performance.now())
          setFound((was) => ({ ...was, [name]: services }))
          setFailed(({ [name]: _, ...was }) => was)
        },
        // No answer this time: what was there stands, and is of earlier once it is no longer fresh.
        (e: unknown) => {
          if (!live || performance.now() - (said.get(name) ?? -Infinity) <= STALE_MS) return
          setFound(({ [name]: _, ...was }) => was)
          setFailed((was) => ({ ...was, [name]: !(e instanceof ApiError) ? 'failed' : e.reason === 'cannot_tell' ? 'untold' : e.status === 409 ? 'old' : 'failed' }))
        },
      )
    }, LOOK_MS)
    return () => { live = false; off() }
  }, [key, reads])
  const own = asked?.name, rest = key.split('\n').filter((name) => name && name !== own), unknown = rest.filter((name) => !(found[name] ?? before?.[name])?.length)
  return {
    again,
    untold: unknown.filter((name) => failed[name] === 'untold'),
    mute: unknown.flatMap((name) => (failed[name] === 'failed' || failed[name] === 'old' ? [{ name, old: failed[name] === 'old' }] : [])),
    none: unknown.filter((name) => found[name]),
    asking: unknown.some((name) => !found[name] && !failed[name]),
    others: useMemo(() => key.split('\n').flatMap((name) => {
      const services = found[name] ?? before?.[name]
      return services?.length ? [{ machine: name === own ? host?.machine ?? name : name, services, earlier: !found[name] }] : []
    }), [key, found, before, own, host?.machine]),
    ...(known && host?.told === null && { own: { services: [], read: 'untold' } satisfies OwnServices }),
    ...(byAgent && { own: {
      services: (own && (found[own] ?? before?.[own])) || [],
      read: !own ? (read === 'not yet' ? 'not yet' : here.length ? 'off' : 'none') : found[own] || before?.[own]?.length ? 'read' : failed[own] ? (failed[own] === 'old' ? 'old' : 'failed') : 'not yet',
    } satisfies OwnServices }),
  }
}

/** The machines while the hub reads its own computer itself and none has said that it is on it: each may be that one. */
export const useUnplaced = (host: ServicesHost | undefined): MachineSummary[] => {
  const { machines, read } = useFleet(), known = useStore(knows)
  return known && read !== 'not yet' && host?.told === 'hub' && !host.machine && !host.here?.length ? machines : NOBODY
}

/** The other machines that are off: nothing is known of what they run until they are back. */
export const useMachinesOff = (host: ServicesHost | undefined): string[] => useSides(host).others.filter((m) => m.online === false).map((m) => m.name)

const whenOf = (s: MachineService) => s.status === 'restarting' ? (s.restarts > 1 ? `crashed ${s.restarts} times` : 'keeps crashing') : s.status === 'running' && s.since ? ageIn(Date.now() - Date.parse(s.since)) : SERVICE_LABEL[s.status].toLowerCase()

export function askAboutOther(s: MachineService, machine: string): Ask {
  const why = s.error ? `: ${s.error}` : ''
  return { threads: [], text: serviceBroken(s.status) ? `${short(s.unit)} on ${machine} ${s.status === 'failed' ? 'failed' : 'keeps crashing'}${why}. Find the cause and fix it.` : `About ${short(s.unit)} on ${machine}: ` }
}

const rank = (s: MachineService) => serviceBroken(s.status) ? 0 : s.status === 'stopped' ? 2 : 1

export function OtherServices({ name, services, earlier, all, onAsk }: { name: string; services: MachineService[]; earlier: boolean; /** A search or a filter is on: every match shows. */ all: boolean; onAsk: (s: MachineService, from: Element) => void }) {
  const [open, setOpen] = useState(false)
  const sorted = [...services].sort((a, b) => rank(a) - rank(b) || (b.memory ?? 0) - (a.memory ?? 0) || a.unit.localeCompare(b.unit))
  const few = Math.max(FIRST, services.filter((s) => serviceBroken(s.status)).length)
  const rows = all || open || services.length <= few + 1 ? sorted : sorted.slice(0, few)
  const memory = services.reduce((sum, s) => sum + (s.memory ?? 0), 0)
  return (
    <div className={`service-elsewhere now-or-earlier${earlier ? ' earlier' : ''}`} inert={earlier}>
      <h3 className="db-list-head service-head">On {name} <span className="num">{services.length}</span>{memory > 0 && <span className="db-list-says num">{room(memory)}</span>}</h3>
      <div className="db-card">
        {rows.map((s) => (
          <HoldRow key={s.unit} className="service-hold" label={short(s.unit)} actions={[{ id: 'ask', label: 'Ask Agent', name: `Ask agent about ${short(s.unit)}`, icon: 'robot', run: (row) => onAsk(s, row) }]}>
            <div className="service-row">
              <span className="service-line">
                <i className={`st ${SERVICE_DOT[s.status]}`} role="img" aria-label={SERVICE_LABEL[s.status]} />
                <b>{short(s.unit)}</b>
                <span className="service-meta num">{whenOf(s)}</span>
                <span className="service-about" dir="auto">{s.description}</span>
                {s.memory ? <span className="service-memory num">{room(s.memory)}</span> : null}
              </span>
              {s.error && serviceBroken(s.status) && <span className="service-why" dir="auto">{s.error}</span>}
            </div>
          </HoldRow>
        ))}
        {rows.length < services.length && <button type="button" className="service-project" onClick={() => setOpen(true)}><b>Show all {services.length}</b></button>}
      </div>
    </div>
  )
}
