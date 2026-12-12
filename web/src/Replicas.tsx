import { useEffect } from 'react'
import { store, useStore } from './store.ts'

// Age is computed on the hub clock. Share one refresh while either view is open.
let watchers = 0
let timer: number
const refresh = () => {
  if (document.visibilityState === 'visible' && store.data.state?.hub_owner !== false) void store.loadServices().catch(() => {})
}
function watch() {
  if (++watchers === 1) {
    refresh()
    timer = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
  }
  return () => {
    if (--watchers === 0) {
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
  const active = !!replicas && Object.keys(replicas).length > 0
  useEffect(() => active ? watch() : undefined, [active])
  if (!active) return null
  return <section className="replicas" aria-label="Hub copies">
    <b>Hub copies</b>
    {Object.entries(replicas).map(([name, copy]) => (
      <div key={name} className={`replica ${copy.level}`}>
        <span title={copy.cutAt ? new Date(copy.cutAt).toLocaleString() : undefined}>
          <i />{name} · {age(copy.ageSeconds)}{copy.verify?.ok === false && ' · Verification failed'}
        </span>
        {details && <small>{copy.verify ? `${copy.verify.ok ? 'Verified' : 'Failed'} ${new Date(copy.verify.at).toLocaleString()} · ${copy.verify.seconds}s` : 'Not verified yet'}</small>}
      </div>
    ))}
  </section>
}
