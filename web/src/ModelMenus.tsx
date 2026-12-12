// A thread's model and reasoning from the channel list: a right-click's Model and Reasoning
// submenus (Discord's nested menus, opening to the right), and for many threads one dialog that
// sets both. Every change is the bot's own /model (models.ts).

import { useEffect, useMemo, useState } from 'react'
import { api, type ThreadModel } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { selection } from './bulk.ts'
import { commonModels, levelsFor, modelsFor, switchesDirect, switchMany, switchModel, type Level, type ModelChoice } from './models.ts'
import { ProviderMark, modelName } from './providers.tsx'
import { sessionActions, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { store } from './store.ts'
import { plain } from './text.ts'

const levelName = (value: string | undefined) => (!value || value === 'none' || value === 'default' ? 'Default' : value.charAt(0).toUpperCase() + value.slice(1))

// The list's entry for what the thread runs now: by its provider when known, else by the model id.
const inUse = (list: ModelChoice[], model: ThreadModel | undefined) =>
  model ? (list.find((m) => m.id === model.id && (!model.provider || m.provider === model.provider)) ?? null) : null

const said = (text: string) => store.notice(text)
const failed = (e: unknown) => store.notice(`Model not changed: ${e instanceof Error ? e.message : String(e)}`)

// A new model keeps the thread's level when it has one of that name.
async function pickModel(threadId: string, choice: ModelChoice, effort: string | undefined) {
  const levels = await levelsFor(threadId, choice.value).catch(() => [] as Level[])
  const variant = effort && levels.some((l) => l.value === effort) ? effort : 'none'
  await switchModel(threadId, { model: choice.value, variant })
  said(`${choice.name}${variant !== 'none' ? ` (${variant})` : ''} from the next step`)
}

async function modelSpec(threadId: string, model: ThreadModel | undefined): Promise<SheetSpec> {
  const list = await modelsFor(threadId)
  const now = inUse(list, model)
  return {
    title: 'Model',
    groups: [
      list.map((m) => ({
        label: m.name,
        art: <ProviderMark model={m} size={18} />,
        radio: true,
        checked: m.value === now?.value,
        run: () => void (m.value === now?.value ? undefined : pickModel(threadId, m, model?.effort).catch(failed)),
      })),
    ],
  }
}

async function levelSpec(threadId: string, model: ThreadModel | undefined): Promise<SheetSpec | null> {
  const list = await modelsFor(threadId)
  const now = inUse(list, model)
  if (!now) return { title: 'Reasoning', groups: [[{ label: 'No model known yet', disabled: true, run: () => {} }]] }
  const levels = await levelsFor(threadId, now.value)
  const current = model?.effort && model.effort !== 'default' ? model.effort : 'none'
  return {
    title: 'Reasoning',
    groups: [
      levels.length > 1
        ? levels.map((l) => ({
            label: levelName(l.value),
            radio: true,
            checked: l.value === current,
            run: () => void (l.value === current ? undefined : switchModel(threadId, { model: now.value, variant: l.value }).then(() => said(`${levelName(l.value)} reasoning from the next step`), failed)),
          }))
        : [{ label: `${now.name} has no levels`, disabled: true, run: () => {} }],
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
      void api.command(threadId, name, []).catch(failed)
    }
    return [
      ...(has('model') ? [{ label: 'Change model', icon: 'bolt' as const, sub: named, run: run('model') }] : []),
      ...(has('model-variant') ? [{ label: 'Change reasoning', icon: 'bulb' as const, run: run('model-variant') }] : []),
    ]
  }
  return [
    { label: 'Model', icon: 'bolt', sub: model ? modelName(model) : undefined, more: () => modelSpec(threadId, model), run: () => void modelSpec(threadId, model).then(openSheet, failed) },
    { label: 'Reasoning', icon: 'bulb', sub: model ? levelName(model.effort) : undefined, more: () => levelSpec(threadId, model), run: () => void levelSpec(threadId, model).then((s) => s && openSheet(s), failed) },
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
  const ready = ids.filter(switchesDirect)
  const behind = ids.length - ready.length
  const sessions = store.data.sessions
  const [list, setList] = useState<ModelChoice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [levels, setLevels] = useState<Level[] | null>(null)
  const [level, setLevel] = useState<string>('none')
  const [done, setDone] = useState<number | null>(null)
  const [total, setTotal] = useState(0)
  const [failures, setFailures] = useState<Array<{ id: string; error?: string }>>([])

  // What the threads run now, most first: the starting pick, and the line over the list.
  const now = useMemo(() => {
    const counts = new Map<string, { model: ThreadModel; n: number }>()
    for (const id of ready) {
      const m = sessions[id]?.model
      if (!m) continue
      const key = `${m.id}#${m.effort ?? ''}`
      counts.set(key, { model: m, n: (counts.get(key)?.n ?? 0) + 1 })
    }
    return [...counts.values()].sort((a, b) => b.n - a.n)
  }, [ready.join(), sessions])

  useEffect(() => {
    if (!ready.length) return
    commonModels(ready).then(setList, (e) => setError(e instanceof Error ? e.message : String(e)))
  }, [ready.join()])
  useEffect(() => {
    if (!pick || !ready[0]) return
    setLevels(null)
    levelsFor(ready[0], pick).then((l) => {
      setLevels(l)
      // Keep the level most of them run at, when the new model has it.
      const usual = now.find((x) => x.model.effort && x.model.effort !== 'default')?.model.effort
      setLevel(usual && l.some((x) => x.value === usual) ? usual : 'none')
    }, () => setLevels([]))
  }, [pick])

  const busy = done !== null
  const title = `Change model for ${ready.length} ${ready.length === 1 ? 'thread' : 'threads'}`
  const chosen = list?.find((m) => m.value === pick)
  const apply = async (close: () => void) => {
    if (!chosen || busy) return
    // Try again: only the ones that did not change.
    const targets = failures.length ? failures.map((f) => f.id) : ready
    setFailures([])
    setTotal(targets.length)
    setDone(0)
    const outcomes = await switchMany(targets, { model: chosen.value, variant: level }, setDone)
    const bad = outcomes.filter((o) => !o.ok)
    if (!bad.length) {
      selection.clear()
      said(`${ready.length} ${ready.length === 1 ? 'thread' : 'threads'} on ${chosen.name}${level !== 'none' ? ` (${level})` : ''} from their next step`)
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
          <button type="button" className="button medium" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="button medium success" disabled={!chosen || busy || !levels}>
            {busy ? `Changing ${done} of ${total}…` : failures.length ? 'Try again' : ready.length === 1 ? 'Change' : `Change ${ready.length}`}
          </button>
        </>
      )}
    >
      {behind > 0 && <p className="field-description">{behind} {behind === 1 ? 'thread is' : 'threads are'} left out: {behind === 1 ? 'its bot' : 'their bot'} can only change models from its own menu.</p>}
      {error && <div className="error">Could not load the models: {error}</div>}
      <div className="field">
      <div className="field-label" id="bulk-model-list">Model</div>
      <div className="bulk-model-list" role="radiogroup" aria-labelledby="bulk-model-list">
        {!list && !error && <div className="bulk-model-loading">Loading models…</div>}
        {list?.map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={pick === m.value} className={`bulk-model-row${pick === m.value ? ' on' : ''}`} onClick={() => setPick(m.value)} disabled={busy}>
            <ProviderMark model={m} size={18} />
            <span className="bulk-model-name">{m.name}</span>
            {m.maker && <span className="bulk-model-maker">{m.maker}</span>}
            {pick === m.value ? <Icon name="check" size={16} className="bulk-model-tick" /> : <span className="bulk-model-tick" aria-hidden />}
          </button>
        ))}
      </div>
      </div>
      <div className="field">
      <div className="field-label" id="bulk-model-level">Reasoning</div>
      <div className="bulk-levels" role="radiogroup" aria-labelledby="bulk-model-level">
        {!pick && <span className="field-description">Pick a model first.</span>}
        {pick && !levels && <span className="field-description">Loading…</span>}
        {pick && levels?.length === 0 && <span className="field-description">Default only.</span>}
        {levels?.map((l) => (
          <button key={l.value} type="button" role="radio" aria-checked={level === l.value} className={`bulk-level${level === l.value ? ' on' : ''}`} onClick={() => setLevel(l.value)} disabled={busy}>
            {levelName(l.value)}
          </button>
        ))}
      </div>
      </div>
      {failures.length > 0 && (
        <div className="error" role="alert">
          {failures.length} not changed:
          <ul>{failures.map((f) => <li key={f.id}>{name(f.id)}{f.error ? `: ${f.error}` : ''}</li>)}</ul>
        </div>
      )}
    </Dialog>
  )
}
