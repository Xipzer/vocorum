import { useSyncExternalStore } from 'react'
import { ApiError, call } from './api.ts'
import type { PlanAccount } from './plans.ts'
import { store } from './store.ts'

// Overview and a Machines tab may be open together. Share one report and its
// refreshes until the last reader leaves. Both routes are owner-only even on
// hubs which advertise their features to everyone.
function ownerReport<Reply, Value>(feature: string, path: string, trigger: number | 'USAGE_PLANS',
  empty: Value, merge: (previous: Value, reply: Reply) => Value) {
  const readers = new Set<() => void>()
  let value = empty
  let disconnect: (() => void) | undefined
  const publish = (next: Value) => {
    value = next
    for (const tell of readers) tell()
  }
  const access = () => {
    const { state, pendingAccess } = store.data
    return !pendingAccess && state?.hub_owner !== false && state?.features?.includes(feature) ? state.features : undefined
  }

  function connect() {
    let features: string[] | undefined
    let timer: number | undefined
    let request: AbortController | undefined
    const stop = () => {
      window.clearInterval(timer)
      request?.abort()
      request = undefined
      publish(empty)
    }
    const read = async () => {
      if (!access()) return
      request?.abort()
      request = new AbortController()
      const { signal } = request
      try {
        const reply = await call<Reply>(path, { signal })
        if (!signal.aborted && access()) publish(merge(value, reply))
      } catch (error) {
        // A transient failure leaves this viewer's last sample intact. A
        // refusal clears it and waits for a new authorised state snapshot.
        if (!signal.aborted && error instanceof ApiError && [401, 403, 404].includes(error.status)) stop()
      }
    }
    const sync = () => {
      const next = access()
      if (next === features) return
      features = next
      if (!features) return stop()
      if (typeof trigger === 'number') {
        if (request) return
        timer = window.setInterval(read, trigger)
      }
      void read()
    }
    const off = store.subscribe(sync)
    const events = store.onEvent(type => {
      if (type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') sync()
      if (type === trigger && request) void read()
    })
    sync()
    return () => { off(); events(); stop() }
  }

  // A phone slide can hold normal store notifications across the handoff.
  // Clear immediately; the new viewer's keyed dashboard subscribes on mount.
  store.onViewerChange(() => {
    disconnect?.()
    disconnect = undefined
    readers.clear()
  })
  const subscribe = (tell: () => void) => {
    readers.add(tell)
    disconnect ??= connect()
    return () => {
      readers.delete(tell)
      if (!readers.size) {
        disconnect?.()
        disconnect = undefined
      }
    }
  }
  return function useReport() {
    return useSyncExternalStore(subscribe, () => access() ? value : empty)
  }
}

export const usePlans = ownerReport<{ accounts: PlanAccount[] }, PlanAccount[] | null>(
  'plan-usage', '/client/usage/plans', 'USAGE_PLANS', null, (_, reply) => reply.accounts)

export const MACHINE_LIVE_FEATURE = 'machine-stats'
export type MachineLive = { name: string; cpu: number[]; mem: { used: number; total: number }; disk: { used: number; total: number }; at: number }
export type Machine = MachineLive & { load: number[] }

// Keep the last two minutes of distinct samples, in hub timestamp order.
export const useMachineLive = ownerReport<{ machines: MachineLive[] }, Record<string, Machine>>(
  MACHINE_LIVE_FEATURE, '/client/machines/live', 10_000, {}, (previous, { machines }) =>
    Object.fromEntries(machines.map(m => {
      const before = previous[m.name]
      if (before && before.at >= m.at) return [m.name, before]
      const mean = m.cpu.length ? m.cpu.reduce((a, b) => a + b, 0) / m.cpu.length : 0
      return [m.name, { ...m, load: [...(before?.load ?? []), mean].slice(-12) }]
    })))
