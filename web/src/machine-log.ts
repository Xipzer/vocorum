import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import { call } from './api.ts'
import { joinLines, type LogLine } from './log-lines.ts'
import { store, useStore } from './store.ts'
import { whileSeen } from './while-seen.ts'

export const MACHINE_LOG_FEATURE = 'machine-log'
export type { LogLine }
export type MachineLog = { machine: string; lines: LogLine[] | null; quiet: string | null }

// The feature advertises the route. Only the owner may read it.
const allowed = () => !store.data.pendingAccess && store.data.state?.hub_owner !== false &&
  store.data.state?.features?.includes(MACHINE_LOG_FEATURE) === true
export const useLogAccess = () => useStore(allowed)

const EVERY = 10_000

// Overview and the Machines panel can both be open. They follow one choice of machines and one poll of each, but
// each keeps its own expansion, search and scroll position. Until he chooses, every machine that is on is read.
const listeners = new Set<() => void>()
const readers = new Set<symbol>()
// The readers whose lines are on the screen. On the Dashboard the log is the last thing of a long page.
const watching = new Set<symbol>()
let choice: string[] | undefined
const reading = new Map<string, { log: MachineLog; seen: () => void; stop: () => void }>()
// In the order of the machines, the same array until one of them changed.
let logs: MachineLog[] | null = null

const notify = () => { for (const tell of listeners) tell() }
function publish() {
  const order = store.data.machines.map(m => m.name), at = (l: MachineLog) => (order.indexOf(l.machine) + order.length + 1) % (order.length + 1)
  logs = reading.size ? [...reading.values()].map(r => r.log).sort((a, b) => at(a) - at(b)) : null
  if (store.data.pendingAccess) notify()
  else store.whenTold(notify)
}

function read(machine: string) {
  // Each selection owns its requests, even if a machine leaves and returns
  // under the same name. A slow poll cannot overwrite a newer answer either.
  const current = store.viewerGuard()
  let request: AbortController | undefined
  const say = (log: Omit<MachineLog, 'machine'>) => {
    // The same lines again: nothing to draw.
    if (reading.get(machine) !== mine || (log.lines === mine.log.lines && log.quiet === mine.log.quiet)) return
    mine.log = { machine, ...log }
    publish()
  }
  let asked = -Infinity
  const look = async () => {
    if (!watching.size) return
    asked = performance.now()
    request?.abort()
    request = new AbortController()
    const { signal } = request
    try {
      const { lines } = await call<{ lines: LogLine[] }>(`/client/machines/${encodeURIComponent(machine)}/log`, { signal })
      if (!signal.aborted && current()) say({ lines: joinLines(mine.log.lines ?? [], lines), quiet: null })
    } catch (e) {
      if (signal.aborted || !current()) return
      const { status } = e as { status?: number }
      if (status === 401 || status === 403 || status === 404) {
        mine.stop()
        return say({ lines: null, quiet: 'Log unavailable.' })
      }
      // Offline or a timeout: keep the last lines of this machine only.
      say({ lines: mine.log.lines, quiet: status === 409 ? 'No log: offline, or its Kimaki does not send one yet.' : 'No answer. Trying again.' })
    }
  }
  const mine = { log: { machine, lines: null, quiet: null } as MachineLog, seen: () => { if (performance.now() - asked >= EVERY) void look() }, stop: () => { unwatch(); request?.abort() } }
  reading.set(machine, mine)
  const unwatch = whileSeen(look, EVERY)
}

// While the follow-up Overview is in flight the old fleet may still include
// a withdrawn machine. A newer fleet can also introduce new machines.
let beforeOverview: typeof store.data.machines | undefined
store.onSnapshot(() => { beforeOverview = store.data.machines })
function sync() {
  const fleet = store.data.machines
  const machines = fleet === beforeOverview ? fleet.filter(m => store.data.state?.machines.includes(m.name)) : fleet
  const access = allowed()
  choice = access ? choice?.filter(name => machines.some(m => m.name === name)) : undefined
  if (!choice?.length) choice = undefined
  const on = machines.filter(m => m.online !== false)
  const wanted = new Set(access && readers.size ? choice ?? (on.length ? on : machines.slice(0, 1)).map(m => m.name) : [])
  const gone = [...reading].filter(([name]) => !wanted.has(name)), fresh = [...wanted].filter(name => !reading.has(name))
  if (!gone.length && !fresh.length) return
  for (const [name, r] of gone) { r.stop(); reading.delete(name) }
  for (const name of fresh) read(name)
  publish()
}

// A phone slide can defer subscribers until the next viewer's identical fleet
// is already here. Retire the old readers immediately. The viewer-keyed views
// register their own readers when they mount.
store.onViewerChange(() => {
  readers.clear()
  watching.clear()
  choice = undefined
  sync()
  notify()
})

store.onMachineSnapshot(removed => {
  choice = allowed() ? choice?.filter(name => !removed.has(name)) : undefined
  const out = [...reading].filter(([name]) => !allowed() || removed.has(name))
  if (!out.length) return
  for (const [name, r] of out) { r.stop(); reading.delete(name) }
  publish()
  store.whenTold(sync)
})

/** These machines' logs, together. */
export function selectLogs(machines: string[]) {
  choice = machines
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

/** The logs read now. With `at` they are asked for only while that element is on the screen, or nearly. */
export function useMachineLogs(open = true, at?: RefObject<HTMLElement | null>) {
  // The panel keeps a valid choice while looking at Stats, without polling.
  const shown = useSyncExternalStore(subscribe, () => open ? logs : null)
  useEffect(() => {
    if (!open) return
    const reader = Symbol()
    readers.add(reader)
    const see = (seen: boolean) => {
      if (seen === watching.has(reader)) return
      if (!seen) return void watching.delete(reader)
      watching.add(reader)
      if (watching.size === 1) for (const r of reading.values()) r.seen()
    }
    const el = at?.current
    // Read a little before it comes into view.
    const eye = el ? new IntersectionObserver((entries) => see(entries.at(-1)!.isIntersecting), { scrollMargin: '300px 0px' } as IntersectionObserverInit) : null
    if (eye) eye.observe(el!)
    else watching.add(reader)
    sync()
    return () => { eye?.disconnect(); readers.delete(reader); watching.delete(reader); sync() }
  }, [open])
  return shown
}
