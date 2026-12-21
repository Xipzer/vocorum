import { useEffect, useSyncExternalStore } from 'react'
import { call } from './api.ts'
import { store, useStore } from './store.ts'
import { whileSeen } from './while-seen.ts'

export const MACHINE_LOG_FEATURE = 'machine-log'
export type LogLine = { at: number; level: 'info' | 'warn' | 'error'; text: string }
export type MachineLog = { machine: string; lines: LogLine[] | null; quiet: string | null }

// The feature advertises the route. Only the owner may read it.
const allowed = () => !store.data.pendingAccess && store.data.state?.hub_owner !== false &&
  store.data.state?.features?.includes(MACHINE_LOG_FEATURE) === true
export const useLogAccess = () => useStore(allowed)

// Overview and the Machines panel can both be open. They follow one choice and
// one poll, but each keeps its own expansion and scroll position.
const listeners = new Set<() => void>()
const readers = new Set<symbol>()
let choice: string | undefined
let log: MachineLog | null = null
let stop: (() => void) | undefined

const notify = () => { for (const tell of listeners) tell() }
function publish(next: MachineLog | null) {
  log = next
  if (store.data.pendingAccess) notify()
  else store.whenTold(notify)
}

// While the follow-up Overview is in flight the old fleet may still include
// a withdrawn machine. A newer fleet can also introduce new machines.
let beforeOverview: typeof store.data.machines | undefined
store.onSnapshot(() => { beforeOverview = store.data.machines })
function sync() {
  const fleet = store.data.machines
  const machines = fleet === beforeOverview ? fleet.filter(m => store.data.state?.machines.includes(m.name)) : fleet
  const access = allowed()
  if (!access || (choice && !machines.some(m => m.name === choice))) choice = undefined
  const machine = access && readers.size ? choice ?? machines.find(m => m.online !== false)?.name ?? machines[0]?.name : undefined
  if (machine === log?.machine) return
  stop?.()
  stop = undefined
  if (!machine) return publish(null)

  // Each selection owns its requests, even if a machine leaves and returns
  // under the same name. A slow poll cannot overwrite a newer answer either.
  const current = store.viewerGuard()
  let request: AbortController | undefined
  const read = async () => {
    request?.abort()
    request = new AbortController()
    const { signal } = request
    try {
      const { lines } = await call<{ lines: LogLine[] }>(`/client/machines/${encodeURIComponent(machine)}/log`, { signal })
      if (!signal.aborted && current()) publish({ machine, lines, quiet: null })
    } catch (e) {
      if (signal.aborted || !current()) return
      const { status } = e as { status?: number }
      if (status === 401 || status === 403 || status === 404) {
        stop?.()
        publish({ machine, lines: null, quiet: 'Log unavailable.' })
        return
      }
      // Offline or a timeout: keep the last lines of this machine only.
      const quiet = status === 409 ? 'No log from this machine: it is offline, or its Kimaki does not send the log yet.' : 'The machine did not answer. Trying again.'
      publish({ machine, lines: log?.lines ?? null, quiet })
    }
  }
  publish({ machine, lines: null, quiet: null })
  const unwatch = whileSeen(read, 10_000)
  stop = () => { unwatch(); request?.abort() }
}

// A phone slide can defer subscribers until the next viewer's identical fleet
// is already here. Retire the old readers immediately. The viewer-keyed views
// register their own readers when they mount.
store.onViewerChange(() => {
  readers.clear()
  choice = undefined
  sync()
  notify()
})

store.onMachineSnapshot(removed => {
  if (!allowed() || (choice && removed.has(choice))) choice = undefined
  if (!log || (allowed() && !removed.has(log.machine))) return
  stop?.()
  stop = undefined
  publish(null)
  store.whenTold(sync)
})

export function selectLog(machine: string) {
  choice = machine
  sync()
}

function subscribe(tell: () => void) {
  listeners.add(tell)
  let fleet = store.data.machines, access = allowed()
  const off = store.subscribe(() => {
    if (fleet === store.data.machines && access === allowed()) return
    fleet = store.data.machines
    access = allowed()
    sync()
  })
  const events = store.onEvent(t => {
    if (t === 'ACCESS_CHANGED' || t === 'CHANNEL_PERMISSIONS_UPDATE') sync()
  })
  return () => {
    off()
    events()
    listeners.delete(tell)
    if (!listeners.size) choice = undefined
  }
}

export function useMachineLog(open = true) {
  // The panel keeps a valid choice while looking at Stats, without polling.
  const shown = useSyncExternalStore(subscribe, () => open ? log : null)
  useEffect(() => {
    if (!open) return
    const reader = Symbol()
    readers.add(reader)
    sync()
    return () => { readers.delete(reader); sync() }
  }, [open])
  return shown
}
