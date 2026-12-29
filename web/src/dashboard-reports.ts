import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ApiError, call } from './api.ts'
import { hubNow } from './hub-clock.ts'
import { lastRead } from './last-read.ts'
import { asOf, changesAt, placed, type PlanAccount } from './plans.ts'
import { store, useStore } from './store.ts'
import { whileSeen } from './while-seen.ts'

// A Machines tab, the Usage page and a menu may be open together. Share one report and its
// refreshes until the last reader leaves. Both routes are owner-only even on
// hubs which advertise their features to everyone.
function ownerReport<Reply, Value>(name: string, feature: string, path: string, trigger: number | 'USAGE_PLANS',
  empty: Value, merge: (previous: Value, reply: Reply) => Value,
  without: (value: Value, removed: ReadonlySet<string>) => Value,
  canAct?: () => boolean) {
  const readers = new Set<() => void>()
  const guards = new Set<() => void>()
  let value = empty
  // What it last said, also to an earlier start of the app: shown, as from earlier, until it says something now.
  const kept = lastRead<Value>(name)
  const shown = () => (value === empty ? kept.get()?.value ?? empty : value)
  let actionable = false
  // Asked, and neither answered nor refused yet; the first drawing comes just before it asks. `failed` with it: no
  // answer came, and there is nothing to show.
  let asking = false
  let failed = false
  // When the hub last answered, and whether it has been out of reach or silent since: what is shown is then from that moment.
  let said = 0
  let behind = false
  const fallBehind = () => { if (value !== empty && !behind) { behind = true; notify() } }
  let again: (() => void) | undefined
  let disconnect: (() => void) | undefined
  const notify = () => { for (const tell of readers) tell() }
  const publish = (next: Value) => {
    value = next
    // Retire queued choices and feedback before a slide can hide a change.
    for (const check of guards) check()
    if (store.data.pendingAccess) notify()
    else store.whenTold(notify)
  }
  // Which of the hub's answers allows it, while one does.
  const access = () => {
    const { state, pendingAccess } = store.data
    return !pendingAccess && state?.hub_owner !== false && state?.features?.includes(feature) ? store.snapshot : undefined
  }

  function connect() {
    let allowedBy: number | undefined
    let grant = canAct?.()
    let unwatch: (() => void) | undefined
    let request: AbortController | undefined
    const stop = (next = empty) => {
      asking = failed = false
      unwatch?.()
      unwatch = undefined
      request?.abort()
      request = undefined
      publish(next)
    }
    // `pressed`: his Retry. A look by itself leaves the word of the failure where it is until an answer comes.
    const read = async (pressed = false) => {
      if (access() === undefined) return
      if (value === empty && (!request || (pressed && failed))) { asking = true; failed = false; notify() }
      request?.abort()
      request = new AbortController()
      const { signal } = request
      try {
        const reply = await call<Reply>(path, { signal })
        if (!signal.aborted && access() !== undefined) {
          actionable = !!canAct?.()
          asking = failed = behind = false
          said = hubNow()
          const next = merge(shown(), reply)
          kept.set(next)
          publish(next)
        }
      } catch (error) {
        // A transient failure leaves this viewer's last sample intact. A
        // refusal clears it and waits for a new authorised state snapshot.
        if (!signal.aborted && error instanceof ApiError && [401, 403, 404].includes(error.status)) { kept.drop(); stop() }
        else if (!signal.aborted && value === empty) { failed = true; notify() }
        else if (!signal.aborted) fallBehind()
      }
    }
    again = () => void read(true)
    // The hub no longer offers it: what it said goes too. While his access is only checked again, it stays.
    const withdrawn = () => { if (access() === undefined && store.data.state && !store.data.pendingAccess && kept.get()) kept.drop() }
    const sync = () => {
      const next = access()
      if (!store.data.online) fallBehind()
      withdrawn()
      if (next === allowedBy) return
      allowedBy = next
      if (allowedBy === undefined) return stop()
      if (!unwatch) unwatch = whileSeen(() => void read(), typeof trigger === 'number' ? trigger : 60_000)
      else if (typeof trigger !== 'number') void read()
    }
    const off = store.subscribe(sync)
    const snapshots = store.onMachineSnapshot(removed => {
      const allowed = access() !== undefined
      withdrawn()
      const previous = grant
      grant = canAct?.()
      // Losing actions alone leaves the report readable. A reply from the
      // previous grant must not supply the choices for a new one.
      if (grant !== previous) actionable = false
      const before = removed.size ? kept.get() : undefined
      if (before) kept.set(without(before.value, removed), before.at)
      if ((value === empty && !request) || (allowed && !removed.size && grant === previous)) return
      // A bulk reply can contain the previous registration. Retire the read
      // now and keep the other machines' samples until the next report.
      allowedBy = undefined
      stop(!allowed ? empty : removed.size ? without(value, removed) : value)
    })
    const events = store.onEvent(type => {
      if (type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') sync()
      if (type === trigger && request) void read()
    })
    sync()
    return () => { off(); events(); snapshots(); stop() }
  }

  // A phone slide can hold normal store notifications across the handoff.
  // Clear immediately; the new viewer's keyed dashboard subscribes on mount.
  store.onViewerChange(() => {
    disconnect?.()
    disconnect = undefined
    notify()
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
  return {
    useReport() { return useSyncExternalStore(subscribe, () => access() !== undefined ? shown() : empty) },
    /** When what is shown was said, while it is from earlier or the hub is out of reach; undefined once the hub answers. */
    useEarlier() { return useSyncExternalStore(subscribe, () => (access() === undefined ? undefined : value === empty ? kept.get()?.at : behind ? said : undefined)) },
    useFailed() { return useSyncExternalStore(subscribe, () => failed && access() !== undefined) },
    again: () => again?.(),
    useAsking() { return useSyncExternalStore(subscribe, () => (asking || !disconnect) && access() !== undefined) },
    current: () => actionable && access() !== undefined && canAct?.() ? value : empty,
    guard(check: () => void, signal: AbortSignal) {
      guards.add(check)
      signal.addEventListener('abort', () => guards.delete(check), { once: true })
    },
  }
}

// Of the reply whose accounts are shown: the computers that never told theirs.
let silentPlans: string[] | undefined
export const usePlansSilent = () => { usePlanReport(); return silentPlans }
export const PLAN_ACCOUNT_FEATURE = 'plan-account'
const { useReport: usePlanReport, useEarlier: usePlansEarlier, useAsking: usePlansAsked, useFailed: usePlansFailed, again: readPlansAgain, current: actionAccounts, guard: guardAccountAction } = ownerReport<{ accounts: PlanAccount[]; silent?: string[] }, PlanAccount[] | null>(
  // Told of every report. What changes without one, as a day that turns or a computer that goes, is seen within a minute.
  'plans', 'plan-usage', '/client/usage/plans', 'USAGE_PLANS', null, (_, reply) => { silentPlans = reply.silent; return reply.accounts },
  (accounts, removed) => accounts?.filter(a => !a.machines.some(name => removed.has(name))) ?? null,
  () => store.data.state?.hub_owner === true && !!store.data.state.features?.includes(PLAN_ACCOUNT_FEATURE))
export { usePlansEarlier, actionAccounts, guardAccountAction, usePlansAsked, usePlansFailed, readPlansAgain }

/** The computers in the order Machines lists them. */
export const useFleetOrder = () => useStore((d) => (d.machines.length ? d.machines.map((m) => m.name) : (d.state?.machines ?? [])), (a, b) => a.length === b.length && a.every((name, i) => name === b[i]))

/** The accounts as they stand now: a report is older than the moment one of its limits resets. */
export const usePlans = () => useStanding(usePlanReport())
/** Any report of them, by the hub's clock, and again the moment that says something else. */
export function useStanding(report: PlanAccount[] | null) {
  const [turn, setTurn] = useState(0), fleet = useFleetOrder()
  const accounts = useMemo(() => report && placed(asOf(report, hubNow()), fleet), [report, turn, fleet])
  useEffect(() => {
    const now = hubNow(), next = report && changesAt(report, now)
    if (!next) return
    // Looked at again within a day: a timer cannot hold a month.
    const timer = window.setTimeout(() => setTurn(turn + 1), Math.min(next - now, 86_400_000))
    return () => window.clearTimeout(timer)
  }, [report, turn])
  return accounts
}

export const MACHINE_LIVE_FEATURE = 'machine-stats'
export type MachineLive = { name: string; cpu: number[]; mem: { used: number; total: number }; disk: { used: number; total: number }; at: number }
export type Machine = MachineLive & { load: number[] }

// Keep the last two minutes of distinct samples, in hub timestamp order. After a longer pause the line begins anew.
const PAUSE_MS = 30_000
export const { useReport: useMachineLive, useEarlier: useMachinesEarlier, useAsking: useMachinesAsked, useFailed: useMachinesFailed, again: readMachinesAgain } = ownerReport<{ machines: MachineLive[] }, Record<string, Machine>>(
  'machines-live', MACHINE_LIVE_FEATURE, '/client/machines/live', 10_000, {}, (previous, { machines }) =>
    Object.fromEntries(machines.map(m => {
      const before = previous[m.name]
      if (before && before.at >= m.at) return [m.name, before]
      const mean = m.cpu.length ? m.cpu.reduce((a, b) => a + b, 0) / m.cpu.length : 0
      return [m.name, { ...m, load: [...(before && m.at - before.at <= PAUSE_MS ? before.load : []), mean].slice(-12) }]
    })),
  (samples, removed) => Object.fromEntries(Object.entries(samples).filter(([name]) => !removed.has(name))))
