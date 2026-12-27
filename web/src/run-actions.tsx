import { api, ApiError, botAnswered, type SessionSummary } from './api.ts'
import { catalogueGuard, choiceName, commonModels, inUse, levelsFor, notePick, openedGuard, reasoningFor, switchModel, switchesDirect, type ModelChoice } from './models.ts'
import { ProviderMark } from './providers.tsx'
import { accessName } from './model-order.ts'
import { orNotDone, STOP_WAIT_MS, whenHubAnswers } from './hub-away.ts'
import { openBulkModel } from './ModelMenus.tsx'
import type { SheetAction } from './Sheet.tsx'
import { store } from './store.ts'
import { worksNow } from './working.ts'

export type RunAction = 'Model' | 'Reasoning' | 'Stop'
export type Apply = (run: SessionSummary) => Promise<void>
// A run by its start. From a lost connection until the sessions are read again it is the start as last read: `since`
// moves with every step, and what he had selected would be other runs.
export const runKey = (s: SessionSummary) => `${s.id}:${s.runStartedAt ?? s.runWas ?? s.since}`
export const levelName = (value?: string) => !value || value === 'none' || value === 'default' ? 'Default' : value.charAt(0).toUpperCase() + value.slice(1)

// Agents freezes its list under the pointer. Never send a stale selection to a replacement run.
function current(s: SessionSummary) {
  const live = store.data.sessions[s.id]
  if (!live || live.state !== 'busy' || runKey(s) !== runKey(live)) throw new Error('This run has ended.')
  return live
}

/** Once the run's start is read again after a lost connection: a Stop is never sent to the run that took its place.
 *  By the clock on the wall, as in hub-away.ts: a phone that slept through the wait wakes with its timer unspent. */
const read = (id: string, until: number) => new Promise<void>((resolve, reject) => {
  const known = () => {
    const s = store.data.sessions[id]
    if (s?.runWas !== undefined && s.runStartedAt == null) return
    off()
    window.clearTimeout(timer)
    Date.now() < until ? resolve() : reject(away())
  }
  const away = () => new ApiError(0, "Can't reach the hub.")
  // By the event too: he may have gone on to another window, and a page nobody sees is told of it only later.
  const offs = [store.subscribe(known), store.onEvent(known)], off = () => offs.forEach((end) => end())
  const timer = window.setTimeout(() => { off(); reject(away()) }, Math.max(0, until - Date.now()))
  known()
})

export const supportsStop = (s: SessionSummary) => store.commandsFor(s.id).some(c => c.name === 'abort')
/** Not of a run the app only opened on: no hub said that it goes on. Where the line went meanwhile, a Stop waits for it (stopRun). */
export const offersStop = (s: SessionSummary) => !s.kept && supportsStop(s)

export const stopRun: Apply = async s => {
  if (!supportsStop(s)) throw new Error('This bot does not support /abort.')
  const until = Date.now() + STOP_WAIT_MS
  await orNotDone(whenHubAnswers(() => read(s.id, until).then(() => botAnswered(api.command(current(s).id, 'abort', []))), { until }), 'The run did not stop.')
}

/** Stop, where no list shows how it went: a run that did not stop goes on, and he can try again while it does. */
export const stopOrSay = (s: SessionSummary): void => void stopRun(s).catch((error) => {
  const runs = store.data.sessions[s.id]?.state === 'busy'
  store.fail(error, { chat: s.id, ...(runs && { action: { label: 'Try again', run: () => stopOrSay(s) } }) })
})

/** Stop, as every menu of a thread has it: in a group of its own, away from what leaves or deletes the thread. */
export const stopAction = (s: SessionSummary | undefined): SheetAction[] =>
  s && worksNow(s.id) && offersStop(s) ? [{ label: 'Stop the Run', icon: 'stop', red: true, still: () => worksNow(s.id), run: () => stopOrSay(s) }] : []

// Each session retains its own reasoning level when the target supports it. Changing only
// reasoning must likewise leave each thread on its own model, even across machines.
export async function choices(kind: 'Model' | 'Reasoning', runs: SessionSummary[], apply: (action: Apply) => void): Promise<SheetAction[]> {
  if (runs.some(s => !switchesDirect(s.id))) throw new Error('A selected bot requires /model in the thread.')
  if (kind === 'Model') {
    const ids = runs.map(s => s.id)
    const available = catalogueGuard(ids), opened = openedGuard(ids)
    const guards = new Map(ids.map(id => [id, openedGuard([id])]))
    const catalogues = new Map<string, ModelChoice[]>()
    let noted = false
    const list = await commonModels(ids, '', catalogues)
    if (!available()) throw new Error('The catalogue changed. Open Model again.')
    if (!list.length) throw new Error('No models available for this selection.')
    const selected = runs.map(s => inUse(catalogues.get(s.id)!, current(s).model)?.value)
    const rows = list.map((m): SheetAction => ({
      label: choiceName(m, list), sub: accessName(m), art: <ProviderMark model={m} size={18} />, radio: true, checked: selected.every(value => value === m.value),
      run: () => apply(async s => {
        const valid = guards.get(s.id)!
        if (!valid()) throw new Error('The catalogue changed. Open Model again.')
        const viewer = store.viewerGuard()
        const live = current(s)
        if (inUse(catalogues.get(s.id)!, live.model)?.value === m.value) return
        const effort = live.model?.effort
        const variant = levelName(effort) !== 'Default' && (await levelsFor(s.id, m.value)).some(l => l.value === effort) ? effort : 'none'
        if (!valid() || current(s).model !== live.model) throw new Error('The model changed. Open Model again.')
        await switchModel(current(s).id, { model: m.value, variant })
        if (!noted && viewer()) { noted = true; notePick(m.value) }
      }),
    }))
    return [{ label: 'Browse Models', icon: 'search', leads: true, run: () => { if (opened()) openBulkModel(ids) } }, ...rows]
  }
  const available = await Promise.all(runs.map(async s => {
    return { id: s.id, ...await reasoningFor(s.id, current(s).model) }
  }))
  const shared = available[0]!.levels.filter(l => available.every(a => a.levels.some(v => v.value === l.value)))
  if (!shared.length) throw new Error('No shared reasoning levels available.')
  return shared.map(l => ({
    label: levelName(l.value), radio: true, checked: runs.every(s => levelName(current(s).model?.effort) === levelName(l.value)),
    run: () => apply(async s => {
      const { matches, choice } = available.find(a => a.id === s.id)!
      const live = current(s)
      if (!matches(live.model)) throw new Error('The model changed. Pick a level again.')
      if (levelName(live.model?.effort) !== levelName(l.value)) await switchModel(s.id, { model: choice?.value, variant: l.value })
    }),
  }))
}
