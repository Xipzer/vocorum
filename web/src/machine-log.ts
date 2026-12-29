import { awayNow, howAway, noneWhileAway } from './computer-away.ts'
import { useEffect, useSyncExternalStore } from 'react'
import { call } from './api.ts'
import { onReconnect, whenMissSaid } from './hub-away.ts'
import { joinLines, type LogLine } from './log-lines.ts'
import { store, useStore } from './store.ts'
import { whileSeen } from './while-seen.ts'

export const MACHINE_LOG_FEATURE = 'machine-log'
export type { LogLine }
/** `retry`: no answer came, and this asks again now; it is also asked again by itself. */
export type MachineLog = { machine: string; lines: LogLine[] | null; quiet: string | null; retry?: () => void }
export const NO_ANSWER = 'No answer. Trying again.'

// The feature advertises the route. Only the owner may read it.
const allowed = () => !store.data.pendingAccess && store.data.state?.hub_owner !== false &&
  store.data.state?.features?.includes(MACHINE_LOG_FEATURE) === true
export const useLogAccess = () => useStore(allowed)

const EVERY = 10_000

// One choice of machines and one poll of each. Until he chooses, every machine that is on is read.
const listeners = new Set<() => void>()
const readers = new Set<symbol>()
let choice: string[] | undefined
const reading = new Map<string, { log: MachineLog; stop: () => void }>()
// In the order of the machines, the same array until one of them changed.
let logs: MachineLog[] | null = null
// The lines each machine sent last, for the next time its log is opened. In this page's memory only.
const sent = new Map<string, LogLine[]>()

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
  let request: AbortController | undefined, unsaid = () => {}
  const say = (log: Omit<MachineLog, 'machine'>) => {
    // The same lines again: nothing to draw.
    if (reading.get(machine) !== mine || (log.lines === mine.log.lines && log.quiet === mine.log.quiet)) return
    mine.log = { machine, ...log }
    if (log.lines) sent.set(machine, log.lines)
    else sent.delete(machine)
    publish()
  }
  const look = async () => {
    unsaid()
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
      if (status === 409) say({ lines: mine.log.lines, quiet: awayNow(machine) ? (mine.log.lines ? `${awayNow(machine)}.` : `${noneWhileAway('log', [howAway(machine)])}.`) : 'No log from this computer yet.' })
      else unsaid = whenMissSaid(() => say({ lines: mine.log.lines, quiet: NO_ANSWER, retry: () => void look() }))
    }
  }
  const mine = { log: { machine, lines: sent.get(machine) ?? null, quiet: null } as MachineLog, stop: () => { unwatch(); back(); unsaid(); request?.abort() } }
  reading.set(machine, mine)
  const unwatch = whileSeen(look, EVERY)
  // What was asked while the hub was away is not left for the next round.
  const back = onReconnect(() => void (document.visibilityState === 'visible' && look()))
}

// While the follow-up read of the machines is in flight the old fleet may still include
// a withdrawn machine. A newer fleet can also introduce new machines.
let beforeOverview: typeof store.data.machines | undefined
store.onSnapshot(() => { beforeOverview = store.data.machines })
function sync() {
  // Until the hub has told of its machines only their names are known: each then says itself that no answer came.
  const fleet = store.data.machines.length || store.data.sessionsRead ? store.data.machines : (store.data.state?.machines ?? []).map((name): { name: string; online?: boolean } => ({ name }))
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
  sent.clear()
  choice = undefined
  sync()
  notify()
})

store.onMachineSnapshot(removed => {
  if (allowed()) for (const name of removed) sent.delete(name)
  else sent.clear()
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

/** The logs read now. */
export function useMachineLogs(open: boolean) {
  // The panel keeps a valid choice while looking at Stats, without polling.
  const shown = useSyncExternalStore(subscribe, () => open ? logs : null)
  useEffect(() => {
    if (!open) return
    const reader = Symbol()
    readers.add(reader)
    sync()
    return () => { readers.delete(reader); sync() }
  }, [open])
  return shown
}
