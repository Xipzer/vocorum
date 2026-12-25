// The hub and the signed desktop app have independent updaters. The window has one update
// in progress, even when Settings closes. Only the native updater can offer a restart.
import { useEffect, useSyncExternalStore } from 'react'
import { api, ApiError, type HubUpdate } from './api.ts'
import { busy, onBusyChange } from './busy.ts'
import { appInfo, invoke, native } from './native.ts'
import { store, useStore } from './store.ts'
import { appSaid, failureText } from './failure.ts'

// iPadOS can identify itself as desktop Safari.
export const desktopUpdates = native && !/iPhone|iPad|Android/.test(navigator.userAgent) && !(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
type Offer = { version: string; notes?: string }
type Updates = {
  hub: HubUpdate | null
  app: Offer | null
  checking: boolean
  installing: 'hub' | 'app' | null
  hubError: string | null
  /** It is an install that hubError tells of, not a look for a new version. */
  notInstalled?: boolean
  appError: string | null
}
let state: Updates = { hub: null, app: null, checking: false, installing: null, hubError: null, appError: null }
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function set(patch: Partial<Updates>) {
  state = { ...state, ...patch }
  for (const notify of listeners) notify()
}
const owner = () => store.data.state?.hub_owner === true
const errorText = (e: unknown) => (typeof e === 'string' ? appSaid(e) ?? failureText(undefined) : failureText(e))
export const pending = (hub: HubUpdate | null) => hub?.checked?.supported && !hub.checked.blocked ? hub.checked.available : []
// Whether a pending version of the hub is for its owner to install: one that updates itself installs its
// own, except a version that failed (the hub's Updates.next).
export const hubAsks = (hub: HubUpdate | null) => pending(hub).length > 0 &&
  (hub?.mode !== 'auto' || (hub.run?.status === 'failed' && hub.checked?.supported === true && hub.run.to === hub.checked.target))
export const hubRunning = (s: Updates) => s.installing === 'hub' || s.hub?.run?.status === 'running'
// The hub's pending versions go before this app's only when the owner installs them: a hub on automatic
// updates installs its own, and on a busy hub one is nearly always pending, so holding the app for it
// held it for good. A restarting hub holds the app either way (it serves the app's download).
export const hubGoesFirst = (s: Updates) => hubRunning(s) || (s.hub?.mode !== 'auto' && pending(s.hub).length > 0)
// A run the page has not heard confirmed for this long (its updater died while the hub does not
// answer) no longer holds a person's own Restart to update; the hub's own record ends it sooner.
// Counted on the page's monotonic clock, as every wait below: a wall clock that steps (a time sync)
// neither ends one early nor stretches it.
const RUN_GRACE = 90_000
let heard = -Infinity
export const runHolds = (s: Updates) => hubRunning(s) && performance.now() - heard < RUN_GRACE
// What is installing as the page and the title bar's dialog show it, and as each of their buttons asks: a hub run past
// the grace is over. The hub refuses a second run by itself, if the first is alive after all.
export const installingNow = (s: Updates) => s.installing === 'hub' && !runHolds(s) ? null : s.installing
// What a person's own Restart to update waits for, on the page and in the title bar's dialog.
export const holdsApp = (s: Updates) => runHolds(s) || (s.hub?.mode !== 'auto' && pending(s.hub).length > 0)
export const appWaitsForHub = () => owner() && holdsApp(state)
// The automatic install also waits until the hub has answered.
export const hubFirst = () => owner() && (!state.hub || Boolean(state.hubError) || hubGoesFirst(state))
export const interruption = () => busy.has('call') ? 'Finish your call before updating.' : busy.has('recording') ? 'Finish recording before updating.' : busy.has('upload') ? 'Wait for the upload to finish.' : busy.has('shell') ? 'End the shell before updating.' : null
export const useInterruption = () => useSyncExternalStore(onBusyChange, interruption)

// The old run can still be on disk between the install request and the updater starting.
let requested: { at: number; previous: number | undefined } | null = null
let poll: number | undefined
let revision = 0
let loading = false
function receive(hub: HubUpdate) {
  if (!owner()) return
  revision++
  heard = performance.now()
  const wasRunning = hubRunning(state)
  const run = hub.run
  let error: string | null = null
  if (requested && run?.started_at === requested.previous && run?.status !== 'running') {
    if (performance.now() - requested.at < 60_000) return
    error = 'The update did not start. Try again in a minute.'
  }
  requested = null
  const running = run?.status === 'running'
  const completed = !running && !error && ((wasRunning && run?.status === 'done') || (pending(state.hub).length > 0 && !pending(hub).length))
  set({ hub, hubError: error, notInstalled: Boolean(error), installing: running ? 'hub' : state.installing === 'hub' ? null : state.installing,
    // The old offer is from the previous hub. Never let it become the next action.
    ...(completed && desktopUpdates && { app: null, appError: null }) })
  if (!running) window.clearTimeout(poll)
  else schedulePoll()
  // The first successful answer after restart may come from the reconnect or the poll. The
  // normal fresh.ts path picks up new screens without interrupting a call, upload or recording.
  if (completed && desktopUpdates) void checkUpdates(false)
}
function schedulePoll() {
  window.clearTimeout(poll)
  poll = window.setTimeout(() => void refreshHub().finally(() => {
    if (owner() && hubRunning(state)) schedulePoll()
  }), 2000)
}
async function refreshHub() {
  if (!owner() || loading) return
  loading = true
  const before = revision
  try {
    const next = await api.hubUpdate()
    if (before === revision) receive(next)
  } catch (e) {
    // The hub is expected to be unreachable while it restarts; the page looks again at the grace.
    if (before === revision && !hubRunning(state)) set({ hubError: errorText(e), notInstalled: false })
    else if (before === revision) set({})
  } finally { loading = false }
}
export const updatesNow = () => state
export function useUpdates() {
  const allowed = useStore(d => d.state?.hub_owner === true)
  const updates = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    if (allowed && !state.hub && !state.hubError) void refreshHub()
  }, [allowed])
  return allowed ? updates : { ...updates, hub: null, hubError: null, installing: updates.installing === 'hub' ? null : updates.installing }
}
export async function changeHub(save: () => Promise<HubUpdate>) {
  if (owner()) receive(await save())
}

// app/info signals a pending version. The native check also supplies its release notes and
// withdraws an old offer if it is no longer signed and available for this installation.
let appRevision = 0
export async function checkDesktop() {
  const id = ++appRevision
  try {
    const app = await invoke<Offer | null>('check_app_update')
    if (id === appRevision) set({ app, appError: null })
    return app
  } catch (e) {
    if (id === appRevision) set({ app: null, appError: errorText(e) })
    throw e
  }
}
async function syncReady() {
  const id = appRevision
  const info = await appInfo().catch(() => null)
  if (!info || id !== appRevision || state.checking || state.installing) return
  if ((info.update ?? null) !== (state.app?.version ?? null)) set({ app: info.update ? { version: info.update } : null, appError: null })
}

export async function checkUpdates(includeHub = true) {
  if (state.checking || installingNow(state)) return
  // What went wrong stands until there is an answer: gone at the press, it came back a moment later and all under it leapt twice.
  set({ checking: true })
  const hub = state.hub
  const checkHub = async () => {
    if (!includeHub || !owner()) return
    const before = revision
    try {
      const result = !hub || hub.checked?.supported === false || hub.mode === 'off' ? await api.hubUpdate() : await api.hubUpdateCheck()
      if (before === revision) receive(result)
    } catch (e) { if (before === revision) set({ hubError: errorText(e), notInstalled: false }) }
  }
  await Promise.allSettled([checkHub(), ...(desktopUpdates ? [checkDesktop()] : [])])
  set({ checking: false })
}

export async function installHub() {
  if (!owner() || state.checking || installingNow(state) || busy.size || !pending(state.hub).length) return
  requested = { at: performance.now(), previous: state.hub?.run?.started_at }
  heard = performance.now()
  set({ installing: 'hub', hubError: null })
  try {
    if (!(await api.hubUpdateInstall()).started) throw new Error('The update did not start. Try again.')
    schedulePoll()
  } catch (e) {
    requested = null
    set({ installing: null })
    const summary = e instanceof ApiError && e.status === 409 ? (e.body as { summary?: HubUpdate } | undefined)?.summary : undefined
    if (summary) receive(summary)
    if (!summary || pending(summary).length) set({ hubError: errorText(e), notInstalled: true })
  }
}

export async function installDesktop(quiet = false) {
  // A hub run past the grace no longer counts as an install in progress for a person's own press.
  const installing = quiet ? state.installing : installingNow(state)
  if (!desktopUpdates || !state.app || state.checking || installing || busy.size || (quiet ? hubFirst() : appWaitsForHub())) return
  set({ installing: 'app', appError: null })
  try {
    await invoke('install_app_update', quiet ? { quiet: true } : undefined)
  } catch (e) {
    set({ installing: null, appError: errorText(e) })
    throw e
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('vocorum-hub-update', e => receive((e as CustomEvent<HubUpdate>).detail))
  store.onEvent(type => {
    if (type !== 'RESYNC') return
    if (owner()) void refreshHub()
    else if (state.hub) set({ hub: null, hubError: null })
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && owner()) void refreshHub()
  })
}

// Update while away only when opted in, and recheck both activity and ordering after IPC.
if (desktopUpdates) {
  const away = 5 * 60_000
  // performance.now in the listener too (not the event's timeStamp): the check below reads the same clock.
  let touched = performance.now()
  for (const input of ['pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(input, () => { touched = performance.now() }, { capture: true, passive: true })
  window.addEventListener('vocorum-update', syncReady)
  void syncReady()
  window.setInterval(async () => {
    if (!state.app || busy.size || hubFirst() || performance.now() - touched < away) return
    if (!await invoke<boolean>('auto_update').catch(() => false) || performance.now() - touched < away) return
    touched = performance.now()
    void installDesktop(true).catch(() => {})
  }, 60_000)
}
