import { useEffect, useReducer } from 'react'
import { agoIn } from './message-age.ts'
import { store, useStore } from './store.ts'
import { whileSeen } from './while-seen.ts'
import { replicaAge, replicaLevel, type ReplicaSamples, type Stopped } from '../../src/replica-health.ts'

// Age is computed on the hub clock. Share one refresh while either view is open.
const watchers = new Set<() => void>()
let unwatch: () => void
const refresh = () => {
  if (store.data.state?.hub_owner === false) return
  for (const redraw of watchers) redraw()
  void store.loadServices().catch(() => {})
}
function watch(redraw: () => void) {
  watchers.add(redraw)
  if (watchers.size === 1) unwatch = whileSeen(refresh, 30_000)
  return () => {
    watchers.delete(redraw)
    if (!watchers.size) unwatch()
  }
}

function age(seconds: number | null) {
  if (seconds === null) return 'No copy reported'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600 || seconds >= 2 * 86_400) return agoIn(seconds * 1000)
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ago`
}

const why = (stopped: Stopped) => stopped.why === 'limit' ? `Stopped, over its ${Math.round(stopped.bytes / 1e8) / 10} GB limit`
  : { off: 'Switched off', disk: 'Waiting, its disk is full', away: 'Waiting, it does not answer', failed: 'Failing, tried again' }[stopped.why]

function CopyLine({ name, copy, now, offline, details }: { name: string; copy: ReplicaSamples[string]; now: number; offline?: boolean; details: boolean }) {
  const { stopped, verify: proof } = copy
  const seconds = replicaAge(copy, now)
  const level = replicaLevel(seconds, copy.level === 'red', stopped)
  const label = !proof?.ok ? 'Failed' : copy.cutAt && proof.at < copy.cutAt ? 'Last verified' : 'Verified'
  const words = stopped ? [why(stopped), ...(seconds === null ? [] : [`last copy ${agoIn(seconds * 1000)}`])] : [age(seconds)]
  if (offline) words.push('Offline')
  if (proof?.ok === false) words.push('Verification failed')
  return <div className={`replica ${level}`}>
    <span title={copy.cutAt ? new Date(copy.cutAt).toLocaleString() : undefined}>{level !== 'off' && <i />}{[name, ...words].join(' · ')}</span>
    {details && <small>{proof ? `${label} ${new Date(proof.at).toLocaleString()} · ${proof.seconds}s` : 'Not verified yet'}</small>}
  </div>
}

export function Replicas({ details = false }: { details?: boolean }) {
  const replicas = useStore(d => d.replicas)
  const offline = useStore(d => d.eventsClosed && !d.online)
  const [, redraw] = useReducer(n => n + 1, 0)
  const active = !!replicas && Object.keys(replicas).length > 0
  useEffect(() => active ? watch(redraw) : undefined, [active])
  if (!active) return null
  const now = performance.now()
  return <section className="replicas" aria-label="Hub copies">
    <b>Hub copies</b>
    {Object.entries(replicas).map(([name, copy]) => <CopyLine key={name} {...{ name, copy, now, offline, details }} />)}
  </section>
}
