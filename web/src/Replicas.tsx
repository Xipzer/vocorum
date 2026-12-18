import { useEffect, useReducer } from 'react'
import { store, useStore } from './store.ts'
import { replicaAge, replicaLevel } from '../../src/replica-health.ts'

// Age is computed on the hub clock. Share one refresh while either view is open.
const watchers = new Set<() => void>()
let timer: number
const refresh = () => {
  if (document.visibilityState !== 'visible' || store.data.state?.hub_owner === false) return
  for (const redraw of watchers) redraw()
  void store.loadServices().catch(() => {})
}
function watch(redraw: () => void) {
  watchers.add(redraw)
  if (watchers.size === 1) {
    refresh()
    timer = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
  }
  return () => {
    watchers.delete(redraw)
    if (!watchers.size) {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }
}

function age(seconds: number | null) {
  if (seconds === null) return 'No copy reported'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ago`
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
    {Object.entries(replicas).map(([name, copy]) => {
      const seconds = replicaAge(copy, now)
      const level = replicaLevel(seconds, copy.level === 'red')
      const proof = copy.verify
      const label = !proof?.ok ? 'Failed' : copy.cutAt && proof.at < copy.cutAt ? 'Last verified' : 'Verified'
      return <div key={name} className={`replica ${level}`}>
        <span title={copy.cutAt ? new Date(copy.cutAt).toLocaleString() : undefined}>
          <i />{name} · {age(seconds)}{offline && ' · Offline'}{proof?.ok === false && ' · Verification failed'}
        </span>
        {details && <small>{proof ? `${label} ${new Date(proof.at).toLocaleString()} · ${proof.seconds}s` : 'Not verified yet'}</small>}
      </div>
    })}
  </section>
}
