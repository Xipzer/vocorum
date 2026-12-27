// A thread's model and reasoning from the channel list: a right-click's Model and Reasoning
// submenus (Discord's nested menus, opening to the right), and for many threads one dialog that
// sets both. Every change is the bot's own /model (models.ts).

import { because, couldNotRead } from './failure.ts'
import { useEffect, useMemo, useState } from 'react'
import { Outlines } from './Outlines.tsx'
import { api, botAnswered, type ThreadModel } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { selection } from './bulk.ts'
import { catalogueGuard, choiceName, commonLevels, commonModels, inUse, knownLevels, knownModels, latestModels, levelsFor, menuModels, modelCategories, openedGuard, notePick, reasoningFor, switchesDirect, switchMany, switchModel, type Level, type ModelChoice } from './models.ts'
import { ProviderMark, modelName } from './providers.tsx'
import { sessionActions, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { plain } from './text.ts'
import { accessName } from './model-order.ts'
import { FormError } from './ErrorNote.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { Waits } from './WaitRing.tsx'

const levelName = (value: string | undefined) => (!value || value === 'none' || value === 'default' ? 'Default' : value.charAt(0).toUpperCase() + value.slice(1))

// In the chat itself the bot's own answer says it, and stays.
const said = (threadId: string, text: string) => { if (!store.sees(threadId)) store.notice(text) }
const unchanged = (what: string) => (e: unknown) => void store.fail(because(`${what} not changed.`, e))
const failed = unchanged('Model')

// A new model keeps the thread's level when it has one of that name.
async function pickModel(threadId: string, choice: ModelChoice, effort: string | undefined, valid: () => boolean) {
  const viewer = store.viewerGuard()
  if (!valid()) throw new Error('The thread changed. Open Model again.')
  const levels = await levelsFor(threadId, choice.value)
  if (!valid()) throw new Error('The thread changed. Open Model again.')
  const variant = effort && levels.some((l) => l.value === effort) ? effort : 'none'
  if (!levels.some((l) => l.value === variant)) throw new Error('Reasoning levels unavailable. Open Model again.')
  await switchModel(threadId, { model: choice.value, variant })
  if (!viewer()) return
  notePick(choice.value)
  said(threadId, `${choice.name}${variant !== 'none' ? ` (${variant})` : ''} from the next step`)
}

async function modelSpec(threadId: string, model: ThreadModel | undefined, openSheet: (spec: SheetSpec) => void, fresh = menuModels(threadId, model)): Promise<SheetSpec> {
  const viewer = catalogueGuard([threadId])
  const list = await fresh
  if (!viewer()) throw new Error('The account changed.')
  // Its machine is away: the hub answers with no model at all.
  if (!list.length) throw new Error()
  return listSpec(threadId, model, openSheet, list, null)
}

// The Model sheet from a list: the bot's own, or the last one it gave (`fresh` then is the list on
// its way, and a pick waits for it to vouch for the model: access can change between two lists).
function listSpec(threadId: string, model: ThreadModel | undefined, openSheet: (spec: SheetSpec) => void, list: ModelChoice[], fresh: Promise<ModelChoice[]> | null): SheetSpec {
  const viewer = openedGuard([threadId])
  model = store.data.sessions[threadId]?.model ?? model
  const valid = () => {
    const live = store.data.sessions[threadId]?.model
    return viewer() && switchesDirect(threadId) && live?.id === model?.id && live?.provider === model?.provider && live?.effort === model?.effort
  }
  const now = inUse(list, model)
  const categories = modelCategories(list, now?.provider)
  const category = (label: string, entries: ModelChoice[], icon?: 'clock' | 'star'): SheetAction => {
    const menu = (): SheetSpec => {
      const rows = entries.map((m): SheetAction => ({
        label: choiceName(m, entries),
        sub: accessName(m),
        art: <ProviderMark model={m} size={18} />,
        radio: true,
        checked: m.value === now?.value,
        run: () => void (m.value === now?.value ? undefined : vouched(m, fresh).then((sure) => pickModel(threadId, sure, model?.effort, valid)).catch(failed)),
      }))
      return { title: label, groups: icon ? [rows] : [rows.filter((_, i) => entries[i]!.access !== 'api'), rows.filter((_, i) => entries[i]!.access === 'api')] }
    }
    return { label, icon, art: icon ? undefined : <ProviderMark model={entries[0]!} size={18} decorative />,
      more: menu, chevron: true, run: () => { if (viewer()) openSheet(menu()) } }
  }
  return {
    title: 'Model',
    groups: [
      categories.filter(c => c.icon).map(c => category(c.label, c.rows, c.icon)),
      categories.filter(c => !c.icon).map(c => category(c.label, c.rows)),
      [{ label: 'Browse Models', icon: 'search', leads: true, run: () => { if (valid()) openBulkModel([threadId]) } }],
    ],
  }
}

export async function vouched(m: ModelChoice, fresh: Promise<ModelChoice[]> | null) {
  if (!fresh) return m
  const now = (await latestModels(fresh)).find((o) => o.value === m.value)
  if (!now || now.access !== m.access) throw new Error(`${m.name} changed. Open Model again.`)
  return now
}

// The thread's model as the app knows it, ticked: what a Model sheet shows before the bot answers.
function nowRow(model: ThreadModel | undefined): SheetAction[] {
  return model ? [{ label: modelName(model), sub: model.effort && model.effort !== 'default' ? levelName(model.effort) : undefined, art: <ProviderMark model={model} size={18} />, radio: true, checked: true, run: () => {} }] : []
}
export const waiting = (label: string): SheetAction[] => [{ label, loading: true, disabled: true, run: () => {} }]
export const unavailable = (title: string, rows: SheetAction[], e: unknown): SheetSpec => ({ title, groups: [rows, [{ label: couldNotRead("Couldn't load.", e), failed: true, run: () => {} }]] })

/** A thread's Model sheet, open at once on the model the app knows; the bot's list fills it in
 *  place (his bot is on another machine: waiting for it before the sheet, he gave up). */
export function modelSheet(threadId: string, model: ThreadModel | undefined, openSheet: (spec: SheetSpec) => void): SheetSpec {
  model = store.data.sessions[threadId]?.model ?? model
  const known = knownModels(threadId), fresh = menuModels(threadId, model)
  const later = modelSpec(threadId, model, openSheet, fresh).catch((e) => unavailable('Model', nowRow(model), e))
  return { ...(known?.length ? listSpec(threadId, model, openSheet, known, fresh) : { title: 'Model', groups: [nowRow(model), waiting('Loading models')] }), later, again: () => modelSheet(threadId, model, openSheet) }
}

type Reasoning = Awaited<ReturnType<typeof reasoningFor>>

/** A thread's Reasoning sheet, open at once on the levels the bot last gave for its model, or on the
 *  level the app knows; the bot's levels fill it in place. */
export function levelSheet(threadId: string, model: ThreadModel | undefined): SheetSpec {
  model = store.data.sessions[threadId]?.model ?? model
  const list = knownModels(threadId), choice = list && model?.provider ? inUse(list, model) : null
  const levels = choice && knownLevels(threadId, choice.value)
  const fresh = reasoningFor(threadId, model)
  const known: SheetAction[] = [{ label: levelName(model?.effort), radio: true, checked: true, run: () => {} }]
  const later = fresh.then((r) => levelSpec(threadId, r, null)).catch((e) => unavailable('Reasoning', known, e))
  if (!levels) return { title: 'Reasoning', groups: [known, waiting('Loading levels')], later, again: () => levelSheet(threadId, model) }
  const shown = model
  const matches = (live?: ThreadModel) => live?.id === shown?.id && live?.provider === shown?.provider
  return { ...levelSpec(threadId, { model, choice, levels, matches }, fresh), later, again: () => levelSheet(threadId, model) }
}

// The Reasoning sheet from a model's levels: the bot's own, or the last it gave (`fresh` then is the
// answer on its way, and a pick waits for it to vouch for the level).
function levelSpec(threadId: string, { model, choice, levels, matches }: Reasoning, fresh: Promise<Reasoning> | null): SheetSpec {
  const current = model?.effort && model.effort !== 'default' ? model.effort : 'none'
  const pick = async (value: string) => {
    const sure = fresh ? await fresh : { choice, levels, matches }
    if (fresh && (sure.choice?.value !== choice?.value || !sure.levels.some((l) => l.value === value))) throw new Error('The levels changed. Open Reasoning again.')
    const live = store.data.sessions[threadId]?.model
    if (!sure.matches(live)) throw new Error('The model changed. Pick a level again.')
    if (levelName(live?.effort) !== levelName(value)) await switchModel(threadId, { model: sure.choice?.value, variant: value }).then(() => said(threadId, `${levelName(value)} reasoning from the next step`))
  }
  return {
    title: 'Reasoning',
    groups: [
      levels.length > 1
        ? levels.map((l) => ({
            label: levelName(l.value),
            radio: true,
            checked: l.value === current,
            run: () => void pick(l.value).catch(unchanged('Reasoning')),
          }))
        : [{ label: levels.length ? `${choice?.name ?? (model ? modelName(model) : 'This model')} has no levels` : 'Reasoning levels unavailable', disabled: true, run: () => {} }],
    ],
  }
}

/** A thread menu's Model and Reasoning: submenus on desktop, a sheet of their own on phones. */
export function modelActions(threadId: string, model: ThreadModel | undefined, openSheet: (spec: SheetSpec) => void): SheetAction[] {
  const named = model ? `${modelName(model)}${model.effort && model.effort !== 'default' ? ` · ${levelName(model.effort)}` : ''}` : undefined
  if (!switchesDirect(threadId)) {
    // An older bot: its /model menu, in the thread.
    const has = (name: string) => store.commandsFor(threadId).some((c) => c.name === name)
    const run = (name: string) => () => {
      sessionActions.openThread?.(threadId)
      void botAnswered(api.command(threadId, name, [])).catch(failed)
    }
    return [
      ...(has('model') ? [{ label: 'Change Model', icon: 'model' as const, sub: named, run: run('model') }] : []),
      ...(has('model-variant') ? [{ label: 'Change Reasoning', icon: 'bulb' as const, run: run('model-variant') }] : []),
    ]
  }
  return [
    { label: 'Model', icon: 'model', sub: model ? modelName(model) : undefined, more: () => modelSheet(threadId, model, openSheet), run: () => openSheet(modelSheet(threadId, model, openSheet)) },
    { label: 'Reasoning', icon: 'bulb', sub: model ? levelName(model.effort) : undefined, more: () => levelSheet(threadId, model), run: () => openSheet(levelSheet(threadId, model)) },
  ]
}

// --- Many threads: one dialog for the model and its level.

const host: { open?: (ids: string[]) => void } = {}
export const openBulkModel = (ids: string[]) => host.open?.(ids)

export function BulkModelHost() {
  const [ids, setIds] = useState<string[] | null>(null)
  useEffect(() => {
    host.open = setIds
    return () => void (host.open = undefined)
  }, [])
  return ids ? <BulkModelDialog key={ids.join()} ids={ids} onClose={() => setIds(null)} /> : null
}

function BulkModelDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [viewer] = useState(() => store.viewerGuard())
  const [guards] = useState(() => new Map(ids.map(id => [id, openedGuard([id])])))
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const ready = ids.filter(switchesDirect)
  const behind = ids.length - ready.length
  const sessions = useStore(d => d.sessions)
  const [list, setList] = useState<ModelChoice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reads, setReads] = useState(0)
  const [pick, setPick] = useState<{ model: string; level: string; levels?: Level[]; error?: string } | null>(null)
  const [done, setDone] = useState<number | null>(null)
  const [total, setTotal] = useState(0)
  const [failures, setFailures] = useState<Array<{ id: string; error?: string }>>([])
  const targets = failures.length ? failures.map(f => f.id) : ready
  const current = () => targets.length > 0 && targets.every(id => guards.get(id)?.())
  const available = useStore(current)

  // What the threads run now, most first: the starting pick, and the line over the list.
  const now = useMemo(() => {
    const counts = new Map<string, { model: ThreadModel; n: number }>()
    for (const id of ready) {
      const m = sessions[id]?.model
      if (!m) continue
      const key = `${m.provider ?? ''}/${m.id}#${m.effort ?? ''}`
      counts.set(key, { model: m, n: (counts.get(key)?.n ?? 0) + 1 })
    }
    return [...counts.values()].sort((a, b) => b.n - a.n)
  }, [ready.join(), sessions])

  useEffect(() => {
    if (!ready.length || !available || failures.length || done !== null) return
    let active = true
    setList(null)
    setError(null)
    setPick(null)
    const load = () => current() && void commonModels(ready, query.trim()).then(models => {
      if (active && current()) setList(models)
    }, e => {
      if (active && viewer()) setError(couldNotRead("Couldn't load the models.", e))
    })
    const timer = window.setTimeout(load, query ? 180 : 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [ready.join(), query, available, reads])

  // Each click (including Retry) owns its level choices. A late answer must
  // never replace the next pick, even when switching from A to B and back.
  const choose = async (model: string) => {
    const request = { model, level: 'none' }
    setPick(request)
    try {
      const levels = await commonLevels(ready, model)
      if (!levels.length) throw new Error('No shared reasoning levels available.')
      const usual = now.find(x => x.model.effort && x.model.effort !== 'default')?.model.effort
      const level = levels.find(l => l.value === usual)?.value ?? levels.find(l => l.value === 'none')?.value ?? levels[0]!.value
      setPick(current => current === request ? { model, levels, level } : current)
    } catch (e) {
      const error = couldNotRead("Couldn't load the reasoning levels.", e)
      setPick(current => current === request ? { ...request, error } : current)
    }
  }

  const busy = done !== null
  // A retry targets only failed threads. Keep the same choice as the ones
  // that already succeeded until this batch is finished or cancelled.
  const locked = busy || failures.length > 0
  // A switch may itself change the active route. Keep an in-progress
  // batch's own receipts, but retire a stale browser before confirmation.
  useEffect(() => { if (!available && !busy) onClose() }, [available, busy, onClose])
  const title = `Change model for ${ready.length} ${ready.length === 1 ? 'thread' : 'threads'}`
  const chosen = list?.find(m => m.value === pick?.model)
  const categories = list && !query.trim() ? modelCategories(list, now[0]?.model.provider) : []
  const shown = categories.find(c => c.label === category)?.rows ?? list
  const canApply = !busy && chosen && pick?.levels?.some(l => l.value === pick.level)
  const apply = async (close: () => void) => {
    if (!current() || !canApply || !chosen || !pick) return
    const { level } = pick
    // Try again: only the ones that did not change.
    setFailures([])
    setTotal(targets.length)
    setDone(0)
    const outcomes = await switchMany(targets, { model: chosen.value, variant: level }, setDone)
    if (!viewer()) return close()
    const bad = outcomes.filter((o) => !o.ok)
    if (!bad.length) {
      selection.clear()
      store.notice(`${ready.length} ${ready.length === 1 ? 'thread' : 'threads'} on ${chosen.name}${level !== 'none' ? ` (${level})` : ''} from their next step`)
      return close()
    }
    setFailures(bad)
    setDone(null)
  }
  const name = (id: string) => plain(store.data.state?.threads.find((t) => t.id === id)?.name ?? id)

  return (
    <Dialog
      title={title}
      sub={now.length ? `Now: ${now.map((x) => `${x.n} on ${modelName(x.model)}${x.model.effort && x.model.effort !== 'default' ? ` ${x.model.effort}` : ''}`).join(', ')}` : undefined}
      className="bulk-model"
      onClose={onClose}
      onSubmit={(close) => void apply(close)}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="button success" disabled={!canApply}>
            <Waits on={busy} failed={failures.length > 0} part={total > 1 ? (done ?? 0) / total : undefined}>{failures.length ? 'Try again' : ready.length === 1 ? 'Change' : `Change ${ready.length}`}</Waits>
          </button>
        </>
      )}
    >
      {behind > 0 && <p className="field-description">{behind} {behind === 1 ? 'thread is' : 'threads are'} left out: {behind === 1 ? 'its bot' : 'their bot'} can only change models from its own menu.</p>}
      {error && <NotLoaded line reads={() => setReads(n => n + 1)} meanwhile={list ? null : <Outlines of="model" label="Loading models" />}>{error}</NotLoaded>}
      <div className="field">
      <div className="field-label" id="bulk-model-list">Model</div>
      <input dir="auto" type="search" className="input" placeholder="Search by model or provider" aria-label="Search models" value={query} disabled={locked}
        onChange={e => { setPick(null); setCategory(''); setList(null); setQuery(e.target.value) }} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
      {categories.length > 1 && <select className="input" aria-label="Model category" disabled={locked} value={category}
        onChange={e => { setPick(null); setCategory(e.target.value) }}>
        <option value="">All models</option>
        {categories.map(c => <option key={c.label}>{c.label}</option>)}
      </select>}
      <div className="bulk-model-list" role="radiogroup" aria-labelledby="bulk-model-list">
        {!list && !error && <Outlines of="model" label="Loading models" />}
        {list?.length === 0 && <div className="bulk-model-loading">No matching models</div>}
        {shown?.map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={pick?.model === m.value} className={`bulk-model-row${pick?.model === m.value ? ' on' : ''}`} onClick={() => { if (pick?.model !== m.value) void choose(m.value) }} disabled={locked}>
            <ProviderMark model={m} size={18} />
            <span className="bulk-model-name">{choiceName(m, shown)}</span>
            {accessName(m) && <span className="bulk-model-maker">{accessName(m)}</span>}
            {pick?.model === m.value ? <Icon name="check" size={16} className="bulk-model-tick" /> : <span className="bulk-model-tick" aria-hidden />}
          </button>
        ))}
      </div>
      </div>
      <div className="field">
      <div className="field-label" id="bulk-model-level">Reasoning</div>
      <div className="bulk-levels" role="radiogroup" aria-labelledby="bulk-model-level">
        {!pick && <span className="field-description">Pick a model first.</span>}
        {pick && !pick.levels && !pick.error && <Outlines of="level" label="Loading reasoning levels" />}
        {pick?.error && <NotLoaded line retry={() => void choose(pick.model)}>{pick.error}</NotLoaded>}
        {pick?.levels?.map((l) => (
          <button key={l.value} type="button" role="radio" aria-checked={pick.level === l.value} className={`button bulk-level${pick.level === l.value ? ' on' : ''}`} onClick={() => setPick({ ...pick, level: l.value })} disabled={locked}>
            {levelName(l.value)}
          </button>
        ))}
      </div>
      </div>
      {failures.length > 0 && (
        <div className="bulk-failed" role="alert">
          {failures.length} not changed:
          <ul>{failures.map((f) => <li key={f.id}>{name(f.id)}{f.error ? `: ${f.error}` : ''}</li>)}</ul>
        </div>
      )}
    </Dialog>
  )
}
