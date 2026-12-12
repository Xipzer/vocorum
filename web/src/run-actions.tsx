import { api, type SessionSummary } from './api.ts'
import { commonModels, levelsFor, modelsFor, switchModel, switchesDirect, type ModelChoice } from './models.ts'
import { ProviderMark } from './providers.tsx'
import type { SheetAction } from './Sheet.tsx'
import { store } from './store.ts'

export type RunAction = 'Model' | 'Reasoning' | 'Stop' | 'Kill'
export type Apply = (run: SessionSummary) => Promise<void>
export const runKey = (s: SessionSummary) => `${s.id}:${s.runStartedAt ?? s.since}`
export const levelName = (value?: string) => !value || value === 'none' || value === 'default' ? 'Default' : value.charAt(0).toUpperCase() + value.slice(1)

// Overview freezes its list under the pointer. Never send a stale selection to a replacement run.
function current(s: SessionSummary) {
  const live = store.data.sessions[s.id]
  if (!live || live.state !== 'busy' || runKey(s) !== runKey(live)) throw new Error('This run has ended.')
  return live
}

export const supports = (s: SessionSummary, command: 'abort' | 'kill') => store.commandsFor(s.id).some(c => c.name === command)

export const endRun = (command: 'abort' | 'kill'): Apply => async s => {
  if (!supports(s, command)) throw new Error(`This bot does not support /${command}.`)
  const result = await api.command(current(s).id, command, [])
  if (!result.acknowledged) throw new Error('The bot did not answer.')
}

const matches = (s: SessionSummary, m: ModelChoice) => s.model?.id === m.id && (!s.model.provider || s.model.provider === m.provider)

// Each session retains its own reasoning level when the target supports it. Changing only
// reasoning must likewise leave each thread on its own model, even across machines.
export async function choices(kind: 'Model' | 'Reasoning', runs: SessionSummary[], apply: (action: Apply) => void): Promise<SheetAction[]> {
  if (runs.some(s => !switchesDirect(s.id))) throw new Error('A selected bot requires /model in the thread.')
  if (kind === 'Model') {
    const list = await commonModels(runs.map(s => s.id))
    if (!list.length) throw new Error('No models available for this selection.')
    return list.map(m => ({
      label: m.name, art: <ProviderMark model={m} size={18} />, radio: true, checked: runs.every(s => matches(s, m)),
      run: () => apply(async s => {
        const live = current(s)
        if (matches(live, m)) return
        const effort = live.model?.effort
        const variant = levelName(effort) !== 'Default' && (await levelsFor(s.id, m.value)).some(l => l.value === effort) ? effort : 'none'
        await switchModel(current(s).id, { model: m.value, variant })
      }),
    }))
  }
  const available = await Promise.all(runs.map(async s => {
    const model = (await modelsFor(s.id)).find(m => matches(s, m))
    if (!model) throw new Error('Current model unavailable. Choose a model first.')
    return { id: s.id, model, levels: await levelsFor(s.id, model.value) }
  }))
  const shared = available[0]!.levels.filter(l => available.every(a => a.levels.some(v => v.value === l.value)))
  if (!shared.length) throw new Error('No shared reasoning levels available.')
  return shared.map(l => ({
    label: levelName(l.value), radio: true, checked: runs.every(s => levelName(s.model?.effort) === levelName(l.value)),
    run: () => apply(async s => {
      const model = available.find(a => a.id === s.id)!.model
      const live = current(s)
      if (!matches(live, model)) throw new Error('The model changed. Pick a level again.')
      if (levelName(live.model?.effort) !== levelName(l.value)) await switchModel(s.id, { model: model.value, variant: l.value })
    }),
  }))
}
