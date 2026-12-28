// To the person an update of Vocorum is one thing. Underneath, the hub, the screens it hands out and the signed desktop app
// each have their own way to a new version. One press does all of it, one part after the other, and goes on by itself over a
// restart of the hub, a reload of this page and one of the app (update-press.ts). The window has one update in progress,
// even when Settings closes.
import { useEffect, useSyncExternalStore } from 'react'
import { api, ApiError, type HubUpdate } from './api.ts'
import { busy, onBusyChange } from './busy.ts'
import { changesOf } from './changelog.ts'
import { appSaid, failureText, UPDATE_CANCELLED } from './failure.ts'
import { moveTo, otherScreens, typing } from './fresh.ts'
import { inputOwner } from './input-owner.ts'
import { knownDevices } from './known.ts'
import { appInfo, invoke, native } from './native.ts'
import { store, useStore } from './store.ts'
import { cameBack, keepPress, keptPress, moveOn, placeNow, standing, type UpdatePress } from './update-press.ts'

// iPadOS can identify itself as desktop Safari.
export const desktopUpdates = native && !/iPhone|iPad|Android/.test(navigator.userAgent) && !(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
type Offer = { version: string; notes?: string }
export type Updates = {
  hub: HubUpdate | null
  app: Offer | null
  checking: boolean
  /** His press, until all of it is done, and what it waits for, in words. */
  press: UpdatePress | null
  waits: string | null
  /** When the last one was done, if it brought something new (wall time, ms). */
  updated: number | null
  /** The app installs by itself, with nobody there. */
  alone: boolean
  /** How many places show all this now: its page, the title bar's dialog. */
  seen: number
  hubError: string | null
  /** It is an install that hubError tells of, not a look for a new version. */
  notInstalled?: boolean
  appError: string | null
}
let state: Updates = { hub: cameBack?.hub ?? null, app: null, checking: false, press: keptPress(), waits: null, updated: null, alone: false, seen: 0, hubError: null, appError: null }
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
const whose = () => (store.data.state ? inputOwner(store.data.state) : null)
// An app's own words name the button of its menu, up to 0.2.115 by another name. Here it is the one beside them.
const errorText = (e: unknown, instead?: string) => (typeof e === 'string' && e !== UPDATE_CANCELLED ? appSaid(e)?.replace(/ Choose (Restart to update|Update now) to try again\.$/, '') ?? failureText(undefined, instead) : failureText(e, instead))
export const pending = (hub: HubUpdate | null) => hub?.checked?.supported && !hub.checked.blocked ? hub.checked.available : []
/** Whether the hub's last update failed and its version still waits: one put in another way, or no longer offered, is past. */
export const updateFailed = (hub: HubUpdate | null) => hub?.run?.status === 'failed' && hub.checked?.supported === true && hub.run.to === hub.checked.target
// Whether a pending version of the hub is for its owner to install: one that updates itself installs its
// own, except a version that failed (the hub's Updates.next).
export const hubAsks = (hub: HubUpdate | null) => pending(hub).length > 0 &&
  (hub?.mode !== 'auto' || updateFailed(hub))
/** Whether there is something to install: the hub's, or this app's own once it is known that the hub has nothing. */
export const offered = (s: Updates) => pending(s.hub).length > 0 || (s.app !== null && !s.hubError && (s.hub !== null || !owner()))
const hubRunning = (s: Updates) => s.hub?.run?.status === 'running'
// The automatic install of the app waits until the hub has answered, and for a pending version of the hub that its owner
// installs: a hub on automatic updates installs its own, and on a busy hub one is nearly always pending, so holding the app
// for it held it for good. A restarting hub holds the app either way (it serves the app's download).
const hubFirst = () => owner() && (!state.hub || Boolean(state.hubError) || hubRunning(state) || (state.hub.mode !== 'auto' && pending(state.hub).length > 0))

// A hub the page has not heard for this long (its updater died while it does not answer) holds no button any more; the
// hub's own record ends a run sooner. Counted on the page's monotonic clock, as every wait below: a wall clock that steps
// (a time sync) neither ends one early nor stretches it.
const RUN_GRACE = 90_000
let heard = state.press ? performance.now() : -Infinity
const silent = () => performance.now() - heard >= RUN_GRACE

// What is under way, by the names the hub's updater gives its steps and ours after them: in words, and from where to where the
// bar goes meanwhile (percent). 'app' stands in for the restart when only the app is new.
const SCREENS = 85, APP = desktopUpdates ? 92 : 100
const PARTS: Record<string, [says: string, from: number, to: number]> = {
  start: ['Starting.', 0, 3],
  backup: ['Backing up.', 3, 15],
  download: ['Getting the new version.', 15, 25],
  build: ['Installing.', 25, 50],
  check: ['Trying the new version.', 50, 65],
  restart: ['Restarting.', 65, SCREENS],
  app: ['Installing.', 65, SCREENS],
  rollback: ['Going back to the version before.', 65, SCREENS],
  screens: ['Loading the new version.', SCREENS, APP],
  desktop: ['Installing on this computer.', APP, 100],
}
const ofHub = (step: string) => step !== 'screens' && step !== 'desktop'
// How much of an update that began at `first` is behind it.
const share = (at: number, first: number) => Math.max(0, (at - first) / (100 - first) * 100)

export type Under = { says: string; at: number; to: number }
/** The update that is under way now, his or one that began by itself: what happens, how far the whole of it is (percent), and
 *  where the bar goes until the next part begins, which it never quite reaches. */
export function under(s: Updates): Under | null {
  const press = s.press && s.press.step !== 'look' && !(silent() && (ofHub(s.press.step) || (owner() && !s.hub))) ? s.press : null
  const step = press?.step ?? (hubRunning(s) && !silent() ? s.hub!.run!.step : s.alone ? 'desktop' : null)
  if (!step) return null
  const [says, from, to] = PARTS[step] ?? ['Updating.', 0, 0], first = press?.first ?? (step === 'desktop' ? from : 0)
  const at = Math.max(press?.share ?? 0, share(from, first))
  return { says: s.waits ?? says, at, to: Math.max(at, share(from + (to - from) * 0.9, first)) }
}

// --- what the hub says

// The version the hub runs, and since when this page knows it, or the one before it that ended for the update: what a new
// version still has to come with is waited for once, not again on each page. The wall clock says only how long ago that was
// as this page began.
let version = cameBack?.version ? { ...cameBack.version, at: performance.now() - Math.abs(Date.now() - cameBack.version.at) } : { commit: '', at: 0 }
// Whether the app was asked since the hub last changed: its own update comes from there.
let appKnown = false
let poll: number | undefined
let revision = 0
let loading = false
// Who waits for the hub, or for what holds an update up (`turn`).
const turns = new Set<() => void>()
const stir = () => { for (const go of turns) go() }
function receive(hub: HubUpdate) {
  if (!owner()) return
  revision++
  heard = performance.now()
  const commit = hub.checked?.supported ? hub.checked.current.commit : ''
  if (commit !== version.commit) version = { commit, at: heard }
  const running = hub.run?.status === 'running'
  // One that is put off takes its run back: what the hub tells then is the run before it.
  const completed = !running && ((hubRunning(state) && hub.run?.status === 'done' && hub.run.started_at >= state.hub!.run!.started_at) || (pending(state.hub).length > 0 && !pending(hub).length))
  if (completed) appKnown = false
  set({ hub, hubError: null,
    // The old offer is from the previous hub. Never let it become the next action.
    ...(completed && desktopUpdates && { app: null, appError: null }) })
  if (state.press) keepPress(state.press)
  schedulePoll()
  // The first successful answer after restart may come from the reconnect or the poll. The
  // normal fresh.ts path picks up new screens without interrupting a call, upload or recording.
  if (completed && desktopUpdates && !state.press) void checkUpdates(false)
  stir()
}
// The hub says by itself when an update begins and how it ended, not its steps.
const asks = () => owner() && (hubRunning(state) || (state.press !== null && state.press.step !== 'look' && ofHub(state.press.step)))
function schedulePoll() {
  window.clearTimeout(poll)
  if (asks()) poll = window.setTimeout(() => void refreshHub().finally(schedulePoll), 2000)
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
    if (before === revision) set(asks() && (state.hub || !silent()) ? {} : { hubError: errorText(e), notInstalled: false })
  } finally { loading = false }
}
export function useUpdates(): Updates {
  const allowed = useStore(d => d.state?.hub_owner === true)
  const who = useStore(d => d.state && inputOwner(d.state))
  const updates = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    if (allowed && !state.hub && !state.hubError) void refreshHub()
  }, [allowed])
  const press = who && updates.press?.owner !== who ? null : updates.press
  return allowed ? { ...updates, press } : { ...updates, press, hub: null, hubError: null }
}
/** Whether the update that is under way is in sight. */
export const useUpdateSeen = () => useSyncExternalStore(subscribe, () => state.seen > 0 && under(state) !== null)
export async function changeHub(save: () => Promise<HubUpdate>) {
  if (owner()) receive(await save())
}

// app/info signals a pending version. The native check also supplies its release notes and
// withdraws an old offer if it is no longer signed and available for this installation.
let appRevision = 0
async function checkDesktop() {
  const id = ++appRevision
  try {
    const app = await invoke<Offer | null>('check_app_update')
    if (id !== appRevision) return
    appKnown = true
    set({ app, appError: null })
  } catch (e) {
    if (id === appRevision) set({ app: null, appError: errorText(e, 'Couldn’t check for updates.') })
    throw e
  }
}
async function syncReady() {
  const id = appRevision
  const info = await appInfo().catch(() => null)
  if (!info || id !== appRevision || state.checking || state.press || state.alone) return
  if ((info.update ?? null) !== (state.app?.version ?? null)) set({ app: info.update ? { version: info.update } : null, appError: null })
}

export async function checkUpdates(includeHub = true) {
  if (state.checking || under(state)) return
  // What went wrong stands until there is an answer: gone at the press, it came back a moment later and all under it leapt twice.
  set({ checking: true })
  const checkHub = async () => {
    if (!includeHub || !owner()) return
    const before = revision
    try {
      const hub = state.hub ?? await api.hubUpdate()
      const result = hub.checked?.supported === false || hub.mode === 'off' ? await api.hubUpdate() : await api.hubUpdateCheck()
      if (before === revision) receive(result)
    } catch (e) { if (before === revision) set({ hubError: errorText(e), notInstalled: false }) }
  }
  await Promise.allSettled([checkHub(), ...(desktopUpdates ? [checkDesktop()] : [])])
  set({ checking: false })
}

// --- one press

const HELD_UP = { call: 'Waits for your call to end.', recording: 'Waits for your recording to end.', upload: 'Waits for the upload to finish.', shell: 'Waits for the shell to end.' }
const heldUp = () => { for (const kind of busy) return HELD_UP[kind]; return null }
// A hub that has just changed: its screens are signed, and the app's version fetched, within so long, or they come later by themselves.
const SOON = 60_000

// Until the hub said something, or something that held the update up is over, but no longer than so.
const turn = (ms: number) => new Promise<void>((resolve) => {
  const go = () => {
    window.clearTimeout(timer)
    turns.delete(go)
    resolve()
  }
  const timer = window.setTimeout(go, ms)
  turns.add(go)
})

function change(patch: Partial<UpdatePress>) {
  const press = { ...state.press!, ...patch }
  keepPress(press)
  set({ press, waits: null })
}
// The page ends for the update: the next one opens where he is now. `entry`: what the address's entry in the history holds.
function keepPlace(entry: unknown = null) {
  const { back, drawn } = placeNow()
  change({ share: Math.max(state.press!.share, drawn ?? 0), back: { ...back, hub: state.hub, devices: knownDevices.get('') ?? null, version: { ...version, at: Date.now() - (performance.now() - version.at) }, state: entry } })
}
/** One more place shows it, until what this returns is called. */
export function showsUpdate() {
  set({ seen: state.seen + 1 })
  return () => {
    set({ seen: state.seen - 1 })
    // He went elsewhere while the app installs its own version: it does not open on Updates again.
    if (state.press?.back) change({ back: { ...state.press.back, in: null } })
  }
}
// The bar only goes on, also where the hub begins a part again.
function begin(step: string) {
  const press = state.press!
  if (press.step === step && !state.waits) return
  const from = PARTS[step]?.[1] ?? 0, first = press.step === 'look' ? from : press.first
  change({ step, first, share: Math.max(press.share, share(from, first)) })
}
// What stands in the way is said, and the bar stands where it is.
function wait(words: string | null) {
  if (state.press!.step === 'look') begin('start')
  if (words && words !== state.waits) set({ waits: words })
}

// `on`: what it gives, while this is still the press that is under way.
type On = <T>(what: Promise<T>) => Promise<T>
// Why a walk ends where the page says it already: the hub's record of what failed, or what the check could not do.
const SAID = Symbol('said')

async function throughHub(on: On) {
  if (!owner()) return
  let asked: number | null = null, refused = null as { why: unknown } | null
  for (; ; await on(turn(2000))) {
    if (!state.hub) await on(refreshHub())
    const { hub } = state, run = hub?.run
    const ours = run && run.started_at !== state.press!.run
    if (run?.status === 'running') {
      asked = performance.now()
      begin(run.step)
    } else if (ours && run.status === 'failed') throw SAID
    else if (hub && (ours || !pending(hub).length)) {
      // It may have been over before the page heard of a step.
      if (ours && state.press!.step === 'start') begin('restart')
      return
    }
    else if (refused) throw refused.why
    else if (hub?.waits) {
      asked = performance.now()
      if (hub.waits === 'call') wait(heldUp() ?? 'Waits for a call to end.')
    } else if (asked === null && heldUp()) wait(heldUp())
    else if (hub && asked === null) {
      asked = performance.now()
      begin('start')
      askHub().catch((why: unknown) => { refused = { why }; stir() })
    } else if (asked !== null && performance.now() - asked > 60_000) throw new Error('The update did not start. Try again in a minute.')
    schedulePoll()
  }
}
// It may hold the press up until a call is over, or know by now that there is nothing left to install.
async function askHub() {
  try {
    if (!(await api.hubUpdateInstall()).started) throw new Error('The update did not start. Try again.')
  } catch (e) {
    const summary = e instanceof ApiError && e.status === 409 ? (e.body as { summary?: HubUpdate } | undefined)?.summary : undefined
    if (summary) receive(summary)
    if (!summary || (pending(summary).length && !summary.waits)) throw e
  }
}

// An app fetches new screens as it hears of them. Those the hub has out, or on their way, are waited for; what stands ready
// is taken, and this page ends.
async function throughScreens(on: On) {
  for (; ; await on(turn(500))) {
    const ready = await on(otherScreens(true)), { screens, ui } = state.hub?.reach ?? {}
    const shell = native && screens && screens !== 'none' && performance.now() - version.at < SOON ? (await on(appInfo().catch(() => null)))?.ui : undefined
    if (shell && (screens === 'coming' || ((shell.running ?? shell.builtin) !== ui?.seq && ready !== `ui:${ui?.seq}`))) {
      begin('screens')
      if (screens === 'coming') await on(refreshHub())
    } else if (!ready) return
    else if (busy.size || typing()) wait(heldUp())
    else {
      begin('screens')
      // An app that does not take them after all takes them later.
      return on(moveTo(ready, () => {
        keepPlace(history.state)
        moveOn()
      }).catch(() => {}))
    }
  }
}

// The app installs its own version and starts again.
async function throughApp(on: On) {
  if (!desktopUpdates) return
  for (const until = performance.now() + SOON; !state.app && !appKnown;) {
    try {
      await on(checkDesktop())
    } catch (e) {
      if (performance.now() > until) throw e
      await on(turn(2000))
    }
  }
  if (!state.app) return
  if (state.app.version === state.press!.app) throw new Error('The update didn’t install.')
  for (; busy.size || typing(); await on(turn(1000))) wait(heldUp())
  begin('desktop')
  change({ app: state.app.version })
  keepPlace()
  // Its bar goes on until the app ends, which no page hears of: the app that comes back goes on from there.
  const keeps = window.setInterval(() => { if (state.press) keepPress({ ...state.press, share: Math.max(state.press.share, placeNow().drawn ?? 0) }) }, 200)
  // It answers only when it did not.
  try { await on(invoke('install_app_update')) } finally { window.clearInterval(keeps) }
}

let walk = 0
async function go() {
  const id = ++walk
  const over = () => id !== walk || !state.press
  const on: On = async (what) => {
    const answer = await what
    if (over()) throw SAID
    return answer
  }
  let failed = false, ofApp = false
  try {
    if (standing) await on(standing)
    if (state.press!.step === 'look') {
      await on(checkUpdates())
      if (state.hubError || (state.appError && !offered(state))) throw SAID
      change({ news: news(), run: state.hub?.run?.started_at ?? null })
    }
    await throughHub(on)
    await throughScreens(on)
    ofApp = true
    await throughApp(on)
  } catch (e) {
    if (over()) return
    failed = true
    // An answer that is still on its way was asked for before this, and would wipe it out.
    revision++
    if (e !== SAID) set(ofApp ? { appError: errorText(e, 'The update didn’t install.') } : { hubError: errorText(e), notInstalled: true })
  }
  // What was gone as he pressed was installed by another.
  const did = !failed && state.press!.step !== 'look' && state.press!.step !== 'start'
  keepPress(null)
  set({ press: null, waits: null, ...(did && { updated: Date.now() }) })
  // Nor is the hub asked once more for a press that is over: that answer takes the words of what went wrong away.
  schedulePoll()
}
const news = () => changesOf(pending(state.hub), state.app)

/** His press on an update, or on a check for one: all of it, now. `said`: the words the button keeps meanwhile. */
export function pressUpdate(said = offered(state) ? 'Update now' : 'Check now') {
  if (state.checking || under(state)) return
  const known = offered(state), first = !known ? 'look' : pending(state.hub).length ? 'start' : 'desktop'
  const press: UpdatePress = {
    owner: whose(), at: Date.now(), said, offered: known, news: known ? news() : [], step: first, first: PARTS[first]?.[1] ?? 0, share: 0,
    run: state.hub?.run?.started_at ?? null, app: null, back: null,
  }
  heard = performance.now()
  keepPress(press)
  // A run still in the record is one that nobody confirms any more: it holds nothing up.
  set({ press, waits: null, ...(hubRunning(state) && { hub: { ...state.hub!, run: null } }), ...(known && { hubError: null, appError: null }) })
  // An app fetches what it hears of from here on at once, however this press ends.
  if (native) void otherScreens(true)
  void go()
}
// One from before this page goes on as soon as it is known whose page this is.
function resume() {
  const { press } = state, who = whose()
  if (!press || walk || (press.owner && !who)) return
  if (press.owner === who) return void go()
  keepPress(null)
  set({ press: null })
}
export const updatesNow = () => state

if (typeof window !== 'undefined') {
  window.addEventListener('vocorum-hub-update', e => receive((e as CustomEvent<HubUpdate>).detail))
  store.onEvent((type, d: { update?: boolean } | null) => {
    // Its last word before it is away.
    if (type === 'HUB_RESTARTING' && d?.update && hubRunning(state)) receive({ ...state.hub!, run: { ...state.hub!.run!, step: 'restart' } })
    if (type !== 'RESYNC') return
    if (owner()) void refreshHub()
    else if (state.hub) set({ hub: null, hubError: null })
  })
  store.onViewerChange(() => {
    if (!state.press || state.press.owner === whose()) return
    keepPress(null)
    set({ press: null, waits: null })
  })
  store.subscribe(resume)
  resume()
  onBusyChange(stir)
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
    const may = () => state.app && !state.press && !state.checking && !state.alone && !busy.size && !hubFirst() && performance.now() - touched >= away
    if (!may() || !await invoke<boolean>('auto_update').catch(() => false) || !may()) return
    touched = performance.now()
    set({ alone: true, appError: null })
    await invoke('install_app_update', { quiet: true }).catch((e) => set({ appError: errorText(e, 'The update didn’t install.') }))
    set({ alone: false })
  }, 60_000)
}
